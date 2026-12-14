/**
 * Group Cart Service — state machine, concurrency control, split-bill payment
 * orchestration, availability re-check, idempotent order creation, and
 * bidirectional crash recovery / compensating refunds.
 */
import crypto from "crypto";
import { Types } from "mongoose";
import {
  GROUP_ORDER,
  getGroupMinDeadlineSeconds,
  getGroupPaymentWindowSeconds,
} from "../../config/constants";
import Campaign from "../../models/Campaign";
import Cart from "../../models/Cart";
import Coupon from "../../models/Coupon";
import CustomerProfile from "../../models/CustomerProfile";
import GroupCart, {
  GroupCartDocument,
  GroupCartStatus,
  GroupPaymentMode,
  IGroupCartItem,
  IGroupDeliveryAddress,
} from "../../models/GroupCart";
import GroupPaymentShare, {
  GroupPaymentShareDocument,
  GroupShareStatus,
} from "../../models/GroupPaymentShare";
import MenuItem from "../../models/MenuItem";
import { NotificationType } from "../../models/Notification";
import Order, { OrderDocument, OrderStatus, PaymentStatus } from "../../models/Order";
import PaymentSession, { PaymentMethodName } from "../../models/PaymentSession";
import PaymentTransaction from "../../models/PaymentTransaction";
import Restaurant from "../../models/Restaurant";
import User from "../../models/User";
import VendorProfile from "../../models/VendorProfile";
import { getIO } from "../../socket";
import { createAuditLog } from "../../utils/audit.util";
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/errors";
import { domainEvents } from "../domain-events/domain-events";
import { isRestaurantOpenNow } from "../explore.service";
import { createNotification } from "../notification.service";
import {
  CardDetailsInput,
  WalletDetailsInput,
  paymentProvider,
} from "../payment/payment.provider";
import {
  computeParticipantBreakdowns,
  evaluateGroupPricing,
  fromPaisa,
  toPaisa,
} from "./group-pricing.service";

// ── Types & Helpers ──────────────────────────────────────────────

export interface ActorUser {
  _id: Types.ObjectId;
  firstName: string;
  lastName: string;
  email: string;
  phoneNumber?: string;
  profileImage?: string;
  role: string;
}

const fullNameOf = (u: Pick<ActorUser, "firstName" | "lastName">): string =>
  `${u.firstName || ""} ${u.lastName || ""}`.trim() || "Member";

/** Generate a 6-char unambiguous uppercase invite code (32-char alphabet, uniform). */
export function generateInviteCode(): string {
  const bytes = crypto.randomBytes(GROUP_ORDER.INVITE_CODE_LENGTH);
  let code = "";
  for (let i = 0; i < GROUP_ORDER.INVITE_CODE_LENGTH; i++) {
    code += GROUP_ORDER.INVITE_ALPHABET[bytes[i] & 31];
  }
  return code;
}

const generateGroupOrderNumber = (): string =>
  `ORD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

function emitGroupUpdate(
  inviteCode: string,
  payload: {
    version: number;
    status: GroupCartStatus;
    eventType: string;
    actorId?: string;
    reason?: string;
    orderId?: string;
  },
): void {
  try {
    getIO()
      .to(`groupCart:${inviteCode.toUpperCase()}`)
      .emit("groupCart:updated", {
        inviteCode: inviteCode.toUpperCase(),
        ...payload,
        timestamp: new Date().toISOString(),
      });
  } catch {
    // Non-blocking: Socket.IO may not be initialized in unit/service tests
  }
}

function validateDeadline(deadlineAt?: Date | null): Date | undefined {
  if (!deadlineAt) return undefined;
  const now = Date.now();
  const minSec = getGroupMinDeadlineSeconds();
  const diffSec = (deadlineAt.getTime() - now) / 1000;
  if (diffSec < minSec - 1) {
    const label =
      minSec >= 60 ? `${Math.round(minSec / 60)} minute(s)` : `${minSec} second(s)`;
    throw new ValidationError(`Deadline must be at least ${label} from now`);
  }
  if (diffSec > GROUP_ORDER.MAX_DEADLINE_SECONDS + 5) {
    throw new ValidationError("Deadline cannot be more than 24 hours from now");
  }
  return deadlineAt;
}

async function assertRestaurantOpen(restaurantId: Types.ObjectId) {
  const restaurant = await Restaurant.findById(restaurantId);
  if (!restaurant || restaurant.deletedAt) {
    throw new NotFoundError("Restaurant not found");
  }
  if (!restaurant.isActive || restaurant.approvalStatus !== "approved") {
    throw new ValidationError("Restaurant is not currently accepting orders");
  }
  if (!isRestaurantOpenNow(restaurant)) {
    throw new ValidationError(
      restaurant.isTemporarilyClosed
        ? `${restaurant.name} is temporarily closed`
        : `${restaurant.name} is currently closed`,
    );
  }
  return restaurant;
}

export async function findGroupByInviteCode(
  inviteCode: string,
): Promise<GroupCartDocument | null> {
  const normalized = inviteCode.trim().toUpperCase();
  if (!normalized) return null;

  // Prefer active group with this code first; fall back to latest historical group
  const active = await GroupCart.findOne({
    inviteCode: normalized,
    status: {
      $in: [
        GroupCartStatus.OPEN,
        GroupCartStatus.LOCKED,
        GroupCartStatus.AWAITING_PAYMENT,
      ],
    },
  });
  if (active) return active;

  return GroupCart.findOne({ inviteCode: normalized }).sort({ createdAt: -1 });
}

function isParticipant(group: GroupCartDocument, userId: Types.ObjectId): boolean {
  const uid = userId.toString();
  return group.participants.some((p) => p.userId.toString() === uid);
}

function isHost(group: GroupCartDocument, userId: Types.ObjectId): boolean {
  return group.hostId.toString() === userId.toString();
}

function computeParticipantSubtotals(items: IGroupCartItem[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of items) {
    const uid = item.addedByUserId.toString();
    map.set(uid, (map.get(uid) ?? 0) + item.lineTotalPaisa);
  }
  return map;
}

// ── Idempotent Offer Consumption & Release ────────────────────────

export async function consumeOffersForGroupOrder(
  group: GroupCartDocument,
  orderId: Types.ObjectId,
): Promise<void> {
  const now = new Date();

  // 1. Coupon: count strictly once per groupCartId
  if (group.frozenPricing?.appliedCouponId && !group.couponConsumed) {
    await Coupon.updateOne(
      {
        _id: group.frozenPricing.appliedCouponId,
        "usedBy.groupCartId": { $ne: group._id },
      },
      {
        $inc: { usedCount: 1 },
        $push: {
          usedBy: {
            userId: group.hostId,
            usedAt: now,
            orderId,
            groupCartId: group._id,
          },
        },
      },
    );
    await GroupCart.updateOne({ _id: group._id }, { $set: { couponConsumed: true } });
  }

  // 2. Auto-applied Campaigns: count strictly once per orderId
  if (
    group.frozenPricing?.appliedCampaigns &&
    group.frozenPricing.appliedCampaigns.length > 0 &&
    !group.campaignsConsumed
  ) {
    for (const c of group.frozenPricing.appliedCampaigns) {
      const discTaka = fromPaisa(c.discountPaisa);
      await Campaign.updateOne(
        {
          _id: c.campaignId,
          "redemptions.orderId": { $ne: orderId },
        },
        {
          $inc: { "budget.used": discTaka },
          $push: {
            redemptions: {
              userId: group.hostId,
              orderId,
              discountAmount: discTaka,
              redeemedAt: now,
            },
          },
        },
      );
    }
    await GroupCart.updateOne({ _id: group._id }, { $set: { campaignsConsumed: true } });
  }
}

export async function releaseOffersForGroupOrder(
  groupCartId: Types.ObjectId,
  orderId?: Types.ObjectId,
): Promise<void> {
  const group = await GroupCart.findById(groupCartId);
  if (!group) return;

  // 1. Release Coupon idempotently
  if (group.frozenPricing?.appliedCouponId && !group.couponReleased) {
    const updatedCoupon = await Coupon.findOneAndUpdate(
      {
        _id: group.frozenPricing.appliedCouponId,
        "usedBy.groupCartId": group._id,
      },
      {
        $inc: { usedCount: -1 },
        $pull: { usedBy: { groupCartId: group._id } },
      },
      { new: true },
    );
    if (updatedCoupon && updatedCoupon.usedCount < 0) {
      await Coupon.updateOne({ _id: updatedCoupon._id }, { $set: { usedCount: 0 } });
    }
    await GroupCart.updateOne({ _id: group._id }, { $set: { couponReleased: true } });
  }

  // 2. Release Campaigns idempotently
  const targetOrderId = orderId || group.orderId;
  if (
    targetOrderId &&
    group.frozenPricing?.appliedCampaigns &&
    group.frozenPricing.appliedCampaigns.length > 0 &&
    !group.campaignsReleased
  ) {
    for (const c of group.frozenPricing.appliedCampaigns) {
      const discTaka = fromPaisa(c.discountPaisa);
      const updatedCamp = await Campaign.findOneAndUpdate(
        {
          _id: c.campaignId,
          "redemptions.orderId": targetOrderId,
        },
        {
          $inc: { "budget.used": -discTaka },
          $pull: { redemptions: { orderId: targetOrderId } },
        },
        { new: true },
      );
      if (updatedCamp && updatedCamp.budget.used < 0) {
        await Campaign.updateOne(
          { _id: updatedCamp._id },
          { $set: { "budget.used": 0 } },
        );
      }
    }
    await GroupCart.updateOne({ _id: group._id }, { $set: { campaignsReleased: true } });
  }
}

// ── Idempotent Refund Engine ──────────────────────────────────────

/**
 * Refund a PaymentTransaction idempotently.
 * Safe to retry unlimited times: if already fully refunded, returns true immediately.
 */
export async function refundTransactionIdempotent(
  transactionId: string,
  reason: string,
  amountTaka?: number,
): Promise<boolean> {
  const txn = await PaymentTransaction.findOne({ transactionId });
  if (!txn) return false;

  const remainingPaisa = toPaisa(txn.amount) - toPaisa(txn.refundedAmount ?? 0);
  if (txn.status === "refunded" || remainingPaisa <= 0) {
    if (txn.status !== "refunded") {
      txn.status = "refunded";
      await txn.save();
    }
    return true;
  }

  const targetRefundPaisa =
    amountTaka !== undefined
      ? Math.min(toPaisa(amountTaka), remainingPaisa)
      : remainingPaisa;

  if (targetRefundPaisa <= 0) return true;

  await paymentProvider.refund(transactionId, fromPaisa(targetRefundPaisa), reason);

  // Sync PaymentSession status if full refund completed
  const refreshedTxn = await PaymentTransaction.findOne({ transactionId });
  if (refreshedTxn && refreshedTxn.status === "refunded" && refreshedTxn.sessionId) {
    await PaymentSession.updateOne(
      { sessionId: refreshedTxn.sessionId },
      { $set: { status: "refunded" } },
    );
  }
  return true;
}

/**
 * Refunds every paid share AND any late/orphaned successful PaymentTransaction
 * belonging to a cancelled or expired GroupCart.
 *
 * Retries safely: if a single refund throws transiently, records lastRefundError
 * and leaves share in PAID state so the background sweeper retries until recorded.
 */
export async function refundAllPaidSharesForGroup(
  groupCartId: Types.ObjectId,
  reason: string,
): Promise<{ refundedCount: number; failedCount: number }> {
  let refundedCount = 0;
  let failedCount = 0;

  // 1. Refund all shares currently marked PAID (or PROCESSING with a transactionId)
  const paidShares = await GroupPaymentShare.find({
    groupCartId,
    status: { $in: [GroupShareStatus.PAID, GroupShareStatus.PROCESSING] },
    transactionId: { $exists: true, $ne: null },
  });

  const handledTxnIds = new Set<string>();

  for (const share of paidShares) {
    if (!share.transactionId) continue;
    handledTxnIds.add(share.transactionId);

    try {
      await refundTransactionIdempotent(share.transactionId, reason);
      await GroupPaymentShare.updateOne(
        { _id: share._id },
        {
          $set: {
            status: GroupShareStatus.REFUNDED,
            refundedAt: new Date(),
            refundReason: reason,
            lastRefundError: undefined,
            activeSessionId: undefined,
            activeSessionLockUntil: undefined,
            activePayerUserId: undefined,
          },
        },
      );
      refundedCount++;
    } catch (err) {
      failedCount++;
      await GroupPaymentShare.updateOne(
        { _id: share._id },
        {
          $inc: { refundAttempts: 1 },
          $set: {
            lastRefundError:
              err instanceof Error ? err.message.slice(0, 450) : "Refund failed",
          },
        },
      );
    }
  }

  // 2. Also sweep any successful PaymentTransaction for this groupCartId
  //    (catches crashes between PaymentTransaction.create and GroupPaymentShare update,
  //     or late payments that succeeded after cancel/expiry)
  const unrefundedTxns = await PaymentTransaction.find({
    groupCartId,
    purpose: "group_order_payment",
    status: "success",
  });

  for (const txn of unrefundedTxns) {
    if (handledTxnIds.has(txn.transactionId)) continue;
    try {
      await refundTransactionIdempotent(txn.transactionId, reason);
      if (txn.groupShareId) {
        await GroupPaymentShare.updateOne(
          {
            _id: txn.groupShareId,
            status: { $ne: GroupShareStatus.REFUNDED },
          },
          {
            $set: {
              status: GroupShareStatus.REFUNDED,
              transactionId: txn.transactionId,
              paidByUserId: txn.payerId,
              refundedAt: new Date(),
              refundReason: reason,
              lastRefundError: undefined,
              activeSessionId: undefined,
              activeSessionLockUntil: undefined,
              activePayerUserId: undefined,
            },
          },
        );
      }
      refundedCount++;
    } catch (err) {
      failedCount++;
      if (txn.groupShareId) {
        await GroupPaymentShare.updateOne(
          { _id: txn.groupShareId },
          {
            $inc: { refundAttempts: 1 },
            $set: {
              lastRefundError:
                err instanceof Error ? err.message.slice(0, 450) : "Refund failed",
            },
          },
        );
      }
    }
  }

  // 3. Clear any lingering PROCESSING locks on unpaid shares of a dead group
  await GroupPaymentShare.updateMany(
    {
      groupCartId,
      status: GroupShareStatus.PROCESSING,
      transactionId: null,
    },
    {
      $set: {
        status: GroupShareStatus.UNPAID,
        activeSessionId: undefined,
        activeSessionLockUntil: undefined,
        activePayerUserId: undefined,
      },
    },
  );

  return { refundedCount, failedCount };
}

/**
 * Refunds a placed group order (when cancelled post-placement by host, vendor, or admin)
 * and releases coupon/campaign usage. Supports full or proportional partial refunds.
 */
export async function refundPlacedGroupOrder(
  order: OrderDocument,
  reason: string,
  partialAmountTaka?: number,
): Promise<{ refundedTotalTaka: number; failedCount: number }> {
  if (!order.groupCartId) {
    return { refundedTotalTaka: 0, failedCount: 0 };
  }

  const paidShares = await GroupPaymentShare.find({
    groupCartId: order.groupCartId,
    status: GroupShareStatus.PAID,
    transactionId: { $exists: true, $ne: null },
  });

  if (paidShares.length === 0) {
    // COD host_pays or already refunded — still release offers if full cancellation
    if (partialAmountTaka === undefined || partialAmountTaka >= order.total) {
      await releaseOffersForGroupOrder(order.groupCartId, order._id);
    }
    return { refundedTotalTaka: 0, failedCount: 0 };
  }

  const isFullRefund =
    partialAmountTaka === undefined || toPaisa(partialAmountTaka) >= toPaisa(order.total);

  let refundedTotalPaisa = 0;
  let failedCount = 0;

  if (isFullRefund) {
    for (const share of paidShares) {
      if (!share.transactionId) continue;
      try {
        await refundTransactionIdempotent(share.transactionId, reason);
        await GroupPaymentShare.updateOne(
          { _id: share._id },
          {
            $set: {
              status: GroupShareStatus.REFUNDED,
              refundedAt: new Date(),
              refundReason: reason,
              lastRefundError: undefined,
            },
          },
        );
        refundedTotalPaisa += share.totalPaisa;
      } catch (err) {
        failedCount++;
        await GroupPaymentShare.updateOne(
          { _id: share._id },
          {
            $inc: { refundAttempts: 1 },
            $set: {
              lastRefundError:
                err instanceof Error ? err.message.slice(0, 450) : "Refund failed",
            },
          },
        );
      }
    }
    await releaseOffersForGroupOrder(order.groupCartId, order._id);
  } else {
    // Proportional partial refund across paid shares using exact largest-remainder paisa math
    const { allocateProportional } = await import("./group-pricing.service");
    const targetPaisa = toPaisa(partialAmountTaka!);
    const alloc = allocateProportional(
      targetPaisa,
      paidShares.map((s) => ({ id: s._id.toString(), weight: s.totalPaisa })),
    );

    for (const share of paidShares) {
      const amtPaisa = alloc.get(share._id.toString()) ?? 0;
      if (amtPaisa <= 0 || !share.transactionId) continue;
      try {
        await refundTransactionIdempotent(
          share.transactionId,
          reason,
          fromPaisa(amtPaisa),
        );
        refundedTotalPaisa += amtPaisa;
      } catch {
        failedCount++;
      }
    }
  }

  return { refundedTotalTaka: fromPaisa(refundedTotalPaisa), failedCount };
}

// ── Availability Re-check Before Kitchen Release ──────────────────

async function verifyAvailabilityForRelease(
  group: GroupCartDocument,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const restaurant = await Restaurant.findById(group.restaurantId);
  if (!restaurant || restaurant.deletedAt || !restaurant.isActive || restaurant.approvalStatus !== "approved") {
    return {
      ok: false,
      reason: `${group.restaurantName} is no longer accepting orders.`,
    };
  }
  if (!isRestaurantOpenNow(restaurant)) {
    return {
      ok: false,
      reason: restaurant.isTemporarilyClosed
        ? `${restaurant.name} temporarily closed before the order could be placed.`
        : `${restaurant.name} closed before the order could be placed.`,
    };
  }

  const menuItemIds = [...new Set(group.items.map((i) => i.menuItemId.toString()))];
  const dbItems = await MenuItem.find({
    _id: { $in: menuItemIds },
    restaurantId: group.restaurantId,
    deletedAt: null,
  }).lean();
  const dbMap = new Map(dbItems.map((m) => [m._id.toString(), m]));

  for (const item of group.items) {
    const dbItem = dbMap.get(item.menuItemId.toString());
    if (!dbItem || !dbItem.isAvailable || dbItem.stockStatus === "hidden") {
      return {
        ok: false,
        reason: `"${item.name}" is no longer available.`,
      };
    }
    if (dbItem.stockStatus === "out_of_stock") {
      return {
        ok: false,
        reason: `"${dbItem.name}" went out of stock before payment completed.`,
      };
    }
  }

  return { ok: true };
}

// ── Bidirectional Crash-Safe Order Release (Finalizer) ────────────

export interface FinalizeResult {
  placed: boolean;
  cancelled?: boolean;
  reason?: string;
  order?: OrderDocument;
  groupCart: GroupCartDocument;
}

/**
 * Releases a GroupCart to the kitchen (creates exactly one Order) once all shares are paid
 * (or immediately for Host Pays All COD).
 *
 * Crash-safe & idempotent in BOTH directions:
 * - If an Order already exists for `groupCartId` (crash after Order.create), reconciles GroupCart -> PLACED.
 * - If all shares are paid & availability passes, creates the Order and marks GroupCart -> PLACED.
 * - If availability/open check fails, cancels GroupCart, refunds every paid share, and notifies everyone.
 */
export async function tryFinalizeGroupOrder(
  groupCartId: Types.ObjectId,
  options?: { isCodHostPays?: boolean },
): Promise<FinalizeResult> {
  const initialGroup = await GroupCart.findById(groupCartId);
  if (!initialGroup) {
    throw new NotFoundError("Group order not found");
  }

  // 1. Check if Order ALREADY exists (crash after Order.create, before GroupCart flip to PLACED)
  const existingOrder = await Order.findOne({ groupCartId: initialGroup._id });
  if (existingOrder) {
    const reconciled = await GroupCart.findOneAndUpdate(
      { _id: initialGroup._id },
      {
        $set: {
          status: GroupCartStatus.PLACED,
          orderId: existingOrder._id,
          placedAt: initialGroup.placedAt || existingOrder.createdAt,
          finalizingLockAt: undefined,
        },
        ...(initialGroup.status !== GroupCartStatus.PLACED ? { $inc: { version: 1 } } : {}),
      },
      { new: true },
    );
    await PaymentTransaction.updateMany(
      { groupCartId: initialGroup._id, status: "success", orderId: null },
      { $set: { orderId: existingOrder._id } },
    );
    await consumeOffersForGroupOrder(reconciled || initialGroup, existingOrder._id);
    if (initialGroup.status !== GroupCartStatus.PLACED) {
      emitGroupUpdate(initialGroup.inviteCode, {
        version: (reconciled || initialGroup).version,
        status: GroupCartStatus.PLACED,
        eventType: "placed",
        orderId: existingOrder._id.toString(),
      });
    }
    return {
      placed: true,
      order: existingOrder,
      groupCart: reconciled || initialGroup,
    };
  }

  if (initialGroup.status !== GroupCartStatus.AWAITING_PAYMENT) {
    return { placed: false, groupCart: initialGroup };
  }

  // 2. Acquire atomic single-finalizer lease on GroupCart
  const now = new Date();
  const staleThreshold = new Date(now.getTime() - GROUP_ORDER.FINALIZING_LOCK_STALE_MS);

  const lockedGroup = await GroupCart.findOneAndUpdate(
    {
      _id: initialGroup._id,
      status: GroupCartStatus.AWAITING_PAYMENT,
      orderId: null,
      $or: [
        { finalizingLockAt: null },
        { finalizingLockAt: { $lt: staleThreshold } },
      ],
    },
    { $set: { finalizingLockAt: now } },
    { new: true },
  );

  if (!lockedGroup) {
    // Another worker is actively finalizing or status changed concurrently
    const fresh = (await GroupCart.findById(initialGroup._id))!;
    const maybeOrder = fresh.orderId ? await Order.findById(fresh.orderId) : null;
    return {
      placed: fresh.status === GroupCartStatus.PLACED,
      order: maybeOrder || undefined,
      groupCart: fresh,
    };
  }

  // 3. Unless COD Host Pays All, verify EVERY non-zero share is PAID
  const isCodHostPays = Boolean(options?.isCodHostPays);
  let shares: GroupPaymentShareDocument[] = [];
  if (!isCodHostPays) {
    shares = await GroupPaymentShare.find({ groupCartId: lockedGroup._id });
    const unpaidNonZero = shares.filter(
      (s) => s.totalPaisa > 0 && s.status !== GroupShareStatus.PAID,
    );
    if (shares.length === 0 || unpaidNonZero.length > 0) {
      await GroupCart.updateOne(
        { _id: lockedGroup._id },
        { $unset: { finalizingLockAt: "" } },
      );
      return { placed: false, groupCart: lockedGroup };
    }
  }

  // 4. Final availability & restaurant-open check right before releasing to kitchen
  const availability = await verifyAvailabilityForRelease(lockedGroup);
  if (!availability.ok) {
    const cancelledGroup = await GroupCart.findOneAndUpdate(
      { _id: lockedGroup._id, status: GroupCartStatus.AWAITING_PAYMENT },
      {
        $set: {
          status: GroupCartStatus.CANCELLED,
          cancelReason: availability.reason,
          cancelledAt: new Date(),
          finalizingLockAt: undefined,
        },
        $inc: { version: 1 },
      },
      { new: true },
    );

    await refundAllPaidSharesForGroup(lockedGroup._id, availability.reason);

    const notifyGroup = cancelledGroup || lockedGroup;
    await notifyAllParticipants(
      notifyGroup,
      "Group Order Cancelled & Refunded",
      `Your group order for ${notifyGroup.restaurantName} could not be placed: ${availability.reason} Any completed payments have been refunded.`,
    );

    emitGroupUpdate(notifyGroup.inviteCode, {
      version: notifyGroup.version,
      status: GroupCartStatus.CANCELLED,
      eventType: "cancelled_unavailable",
      reason: availability.reason,
    });

    return {
      placed: false,
      cancelled: true,
      reason: availability.reason,
      groupCart: notifyGroup,
    };
  }

  // 5. Create the single canonical Order (protected by unique sparse index on `groupCartId`)
  const pricing = lockedGroup.frozenPricing!;
  const addr = lockedGroup.deliveryAddress!;

  const orderItems = lockedGroup.items.map((it) => ({
    menuItemId: it.menuItemId,
    name: it.name,
    price: fromPaisa(it.unitPricePaisa),
    quantity: it.quantity,
    variants: (it.variants || []).map((v) => ({
      variantId: v.optionId,
      name: v.name,
      price: fromPaisa(v.pricePaisa),
    })),
    addons: (it.addons || []).map((a) => ({
      addonId: a.optionId,
      name: a.name,
      price: fromPaisa(a.pricePaisa),
    })),
    specialInstructions: it.specialInstructions,
    itemTotal: fromPaisa(it.lineTotalPaisa),
    addedBy: {
      userId: it.addedByUserId,
      name: it.addedByName,
      avatar: it.addedByAvatar,
    },
  }));

  const participantIds = lockedGroup.participants.map((p) => p.userId);
  const groupParticipants = lockedGroup.participants.map((p) => ({
    userId: p.userId,
    name: p.name,
    avatar: p.avatar,
  }));

  const paidTxns = shares.map((s) => s.transactionId).filter(Boolean) as string[];
  const orderPaymentMethod = isCodHostPays
    ? "cash_on_delivery"
    : lockedGroup.paymentMode === "split_bill"
      ? "split_bill"
      : shares[0]?.paymentMethod || "card";

  let order: OrderDocument;
  try {
    order = await Order.create({
      orderNumber: generateGroupOrderNumber(),
      customerId: lockedGroup.hostId,
      restaurantId: lockedGroup.restaurantId,
      groupCartId: lockedGroup._id,
      groupInviteCode: lockedGroup.inviteCode,
      groupPaymentMode: lockedGroup.paymentMode,
      participantIds,
      groupParticipants,
      items: orderItems,
      deliveryAddress: {
        street: addr.street,
        apartment: addr.apartment,
        area: addr.area,
        district: addr.district,
        coordinates: {
          latitude: addr.coordinates.latitude,
          longitude: addr.coordinates.longitude,
        },
      },
      status: OrderStatus.PENDING,
      statusHistory: [
        {
          status: OrderStatus.PENDING,
          timestamp: new Date(),
          actorId: lockedGroup.hostId,
          actorRole: "customer",
          note: `Group order (${lockedGroup.inviteCode}) placed (${lockedGroup.paymentMode === "split_bill" ? "Split Bill" : "Host Pays All"})`,
        },
      ],
      paymentMethod: orderPaymentMethod,
      paymentStatus: isCodHostPays ? PaymentStatus.PENDING : PaymentStatus.PAID,
      transactionId: paidTxns[0],
      subtotal: fromPaisa(pricing.subtotalPaisa),
      tax: fromPaisa(pricing.taxPaisa),
      deliveryFee: fromPaisa(pricing.deliveryFeeChargedPaisa),
      deliveryFeeOriginal: fromPaisa(pricing.deliveryFeeOriginalPaisa),
      deliveryFeeDiscount: fromPaisa(pricing.deliveryFeeDiscountPaisa),
      deliveryFeeCharged: fromPaisa(pricing.deliveryFeeChargedPaisa),
      deliveryCampaignSnapshot: pricing.deliveryCampaignSnapshot,
      deliveryDistanceKm: pricing.deliveryDistanceKm,
      deliveryDurationMin: pricing.deliveryDurationMin,
      deliveryRouteProvider: pricing.deliveryRouteProvider,
      deliveryIsEstimate: pricing.deliveryIsEstimate,
      deliveryCoordinates: {
        latitude: addr.coordinates.latitude,
        longitude: addr.coordinates.longitude,
      },
      discount: fromPaisa(pricing.totalDiscountPaisa),
      tipAmount: fromPaisa(pricing.tipPaisa),
      total: fromPaisa(pricing.grandTotalPaisa),
      couponCode: lockedGroup.couponCode,
      specialInstructions: lockedGroup.specialInstructions,
    });
  } catch (err: unknown) {
    // Handle duplicate key race on unique sparse groupCartId index
    if ((err as { code?: number })?.code === 11000) {
      const dupOrder = await Order.findOne({ groupCartId: lockedGroup._id });
      if (!dupOrder) throw err;
      order = dupOrder;
    } else {
      await GroupCart.updateOne(
        { _id: lockedGroup._id },
        { $unset: { finalizingLockAt: "" } },
      );
      throw err;
    }
  }

  // 6. Flip GroupCart -> PLACED
  const placedGroup = (await GroupCart.findOneAndUpdate(
    { _id: lockedGroup._id },
    {
      $set: {
        status: GroupCartStatus.PLACED,
        orderId: order._id,
        placedAt: new Date(),
        finalizingLockAt: undefined,
      },
      $inc: { version: 1 },
    },
    { new: true },
  ))!;

  // 7. Back-link PaymentTransaction.orderId
  await PaymentTransaction.updateMany(
    { groupCartId: lockedGroup._id, status: "success" },
    { $set: { orderId: order._id } },
  );

  // 8. Consume coupon & campaigns strictly once
  await consumeOffersForGroupOrder(placedGroup, order._id);

  // 9. Update host customer stats (non-blocking, matching order.controller.ts)
  try {
    const hostProfile = await CustomerProfile.findOne({ userId: lockedGroup.hostId });
    if (hostProfile) {
      hostProfile.totalOrders += 1;
      hostProfile.totalSpent += order.total;
      hostProfile.averageOrderValue = hostProfile.totalSpent / hostProfile.totalOrders;
      await hostProfile.save();
    }
  } catch {
    // Non-blocking
  }

  // 10. Notify vendor kitchen via Socket.IO + domainEvents + all participants
  try {
    const vendorProfile = await VendorProfile.findOne({
      restaurantIds: order.restaurantId,
    }).select("userId");

    const hostUser = await User.findById(lockedGroup.hostId).select(
      "firstName lastName email phoneNumber",
    );

    if (vendorProfile) {
      try {
        getIO()
          .to(`vendor:${vendorProfile.userId.toString()}`)
          .emit("newOrder", {
            _id: order._id.toString(),
            orderNumber: order.orderNumber,
            customerName: hostUser ? fullNameOf(hostUser as ActorUser) : "Group Order",
            total: order.total,
            items: order.items.map((i) => ({ name: i.name, quantity: i.quantity })),
            status: order.status,
            groupCartId: placedGroup._id.toString(),
            createdAt: order.createdAt,
          });
      } catch {
        // Non-blocking
      }
    }

    if (hostUser) {
      domainEvents
        .onOrderPlaced({
          orders: [order],
          customer: {
            _id: hostUser._id,
            firstName: hostUser.firstName,
            lastName: hostUser.lastName,
            email: hostUser.email,
            phoneNumber: hostUser.phoneNumber,
          },
        })
        .catch(() => {});
    }
  } catch {
    // Non-blocking
  }

  await notifyAllParticipants(
    placedGroup,
    "Group Order Placed!",
    `Group order #${order.orderNumber} for ${placedGroup.restaurantName} has been sent to the kitchen.`,
    { orderId: order._id.toString() },
  );

  emitGroupUpdate(placedGroup.inviteCode, {
    version: placedGroup.version,
    status: GroupCartStatus.PLACED,
    eventType: "placed",
    orderId: order._id.toString(),
  });

  return { placed: true, order, groupCart: placedGroup };
}

async function notifyAllParticipants(
  group: GroupCartDocument,
  title: string,
  message: string,
  extraData?: Record<string, unknown>,
): Promise<void> {
  await Promise.all(
    group.participants.map((p) =>
      createNotification({
        userId: p.userId,
        type: NotificationType.ORDER_UPDATE,
        title,
        message,
        data: {
          groupCartId: group._id.toString(),
          groupInviteCode: group.inviteCode,
          ...(extraData || {}),
        },
      }).catch(() => {}),
    ),
  );
}

// ── Bidirectional Crash Recovery & Timeout Enforcement ────────────

/**
 * Enforces deadlines, payment windows, bidirectional order release recovery,
 * and idempotent refund retries on a single GroupCart.
 */
export async function recoverGroupCart(
  groupCartId: Types.ObjectId,
): Promise<GroupCartDocument | null> {
  const group = await GroupCart.findById(groupCartId);
  if (!group) return null;

  const now = new Date();

  // Case 1: OPEN past deadlineAt
  if (group.status === GroupCartStatus.OPEN && group.deadlineAt && group.deadlineAt <= now) {
    if (group.items.length > 0) {
      const locked = await GroupCart.findOneAndUpdate(
        {
          _id: group._id,
          status: GroupCartStatus.OPEN,
          deadlineAt: { $lte: now },
          "items.0": { $exists: true },
        },
        {
          $set: {
            status: GroupCartStatus.LOCKED,
            lockedAt: now,
            lockedBy: "deadline",
          },
          $inc: { version: 1 },
        },
        { new: true },
      );
      if (locked) {
        emitGroupUpdate(locked.inviteCode, {
          version: locked.version,
          status: GroupCartStatus.LOCKED,
          eventType: "deadline_locked",
        });
        return locked;
      }
    } else {
      const expired = await GroupCart.findOneAndUpdate(
        {
          _id: group._id,
          status: GroupCartStatus.OPEN,
          deadlineAt: { $lte: now },
          "items.0": { $exists: false },
        },
        {
          $set: { status: GroupCartStatus.EXPIRED, expiredAt: now },
          $inc: { version: 1 },
        },
        { new: true },
      );
      if (expired) {
        emitGroupUpdate(expired.inviteCode, {
          version: expired.version,
          status: GroupCartStatus.EXPIRED,
          eventType: "expired",
        });
        return expired;
      }
    }
    return GroupCart.findById(group._id);
  }

  // Case 2: AWAITING_PAYMENT — bidirectional recovery!
  if (group.status === GroupCartStatus.AWAITING_PAYMENT) {
    // 2a. Release stale processing locks on unpaid shares
    await GroupPaymentShare.updateMany(
      {
        groupCartId: group._id,
        status: GroupShareStatus.PROCESSING,
        activeSessionLockUntil: { $lt: now },
        transactionId: null,
      },
      {
        $set: {
          status: GroupShareStatus.UNPAID,
          activeSessionId: undefined,
          activeSessionLockUntil: undefined,
          activePayerUserId: undefined,
        },
      },
    );

    // 2b. If an Order already exists OR all non-zero shares are PAID -> finalize (create/reconcile Order)!
    const existingOrder = await Order.findOne({ groupCartId: group._id });
    const shares = await GroupPaymentShare.find({ groupCartId: group._id });
    const nonZeroShares = shares.filter((s) => s.totalPaisa > 0);
    const allSharesPaid =
      nonZeroShares.length > 0 &&
      nonZeroShares.every((s) => s.status === GroupShareStatus.PAID);

    if (existingOrder || allSharesPaid) {
      const res = await tryFinalizeGroupOrder(group._id);
      return res.groupCart;
    }

    // 2c. Otherwise if payment window elapsed with unpaid shares -> EXPIRE & refund paid shares
    // Guard against active finalizingLockAt so expiry cannot race an in-flight Order creation.
    if (group.paymentDeadlineAt && group.paymentDeadlineAt <= now) {
      const staleThreshold = new Date(
        now.getTime() - GROUP_ORDER.FINALIZING_LOCK_STALE_MS,
      );
      const expired = await GroupCart.findOneAndUpdate(
        {
          _id: group._id,
          status: GroupCartStatus.AWAITING_PAYMENT,
          paymentDeadlineAt: { $lte: now },
          orderId: null,
          $or: [
            { finalizingLockAt: null },
            { finalizingLockAt: { $lt: staleThreshold } },
          ],
        },
        {
          $set: {
            status: GroupCartStatus.EXPIRED,
            expiredAt: now,
            finalizingLockAt: undefined,
          },
          $inc: { version: 1 },
        },
        { new: true },
      );
      if (expired) {
        await refundAllPaidSharesForGroup(expired._id, "Payment window expired");
        await notifyAllParticipants(
          expired,
          "Group Order Expired",
          `The payment window for your group order at ${expired.restaurantName} ended. Any completed payments have been refunded.`,
        );
        emitGroupUpdate(expired.inviteCode, {
          version: expired.version,
          status: GroupCartStatus.EXPIRED,
          eventType: "payment_expired",
        });
        return expired;
      }
      return GroupCart.findById(group._id);
    }
  }

  // Case 3: PLACED — ensure transaction links & offers consumed once after any mid-release crash
  if (group.status === GroupCartStatus.PLACED && group.orderId) {
    await PaymentTransaction.updateMany(
      { groupCartId: group._id, status: "success", orderId: null },
      { $set: { orderId: group.orderId } },
    );
    await consumeOffersForGroupOrder(group, group.orderId);
  }

  // Case 4: CANCELLED or EXPIRED — retry any unrefunded paid shares or late transactions
  if (
    group.status === GroupCartStatus.CANCELLED ||
    group.status === GroupCartStatus.EXPIRED
  ) {
    const reason =
      group.cancelReason ||
      (group.status === GroupCartStatus.EXPIRED
        ? "Payment window expired"
        : "Group order cancelled");
    await refundAllPaidSharesForGroup(group._id, reason);
  }

  return GroupCart.findById(group._id);
}

/**
 * Background sweeper: recovers deadlines, payment windows, stuck finalizations,
 * and retried refunds across all GroupCarts. Safe across server restarts.
 */
export async function runGroupOrderSweep(): Promise<{
  processedGroups: number;
}> {
  const now = new Date();
  const groupIds = new Set<string>();

  // 1. OPEN groups past deadlineAt
  const expiredOpen = await GroupCart.find({
    status: GroupCartStatus.OPEN,
    deadlineAt: { $lte: now },
  })
    .select("_id")
    .lean();
  for (const g of expiredOpen) groupIds.add(g._id.toString());

  // 2. All AWAITING_PAYMENT groups (checks both expired windows AND fully-paid crashed finalizations)
  const awaitingGroups = await GroupCart.find({
    status: GroupCartStatus.AWAITING_PAYMENT,
  })
    .select("_id")
    .lean();
  for (const g of awaitingGroups) groupIds.add(g._id.toString());

  // 3. CANCELLED/EXPIRED groups that still have unrefunded PAID shares or unrefunded successful transactions
  const unrefundedShares = await GroupPaymentShare.find({
    status: { $in: [GroupShareStatus.PAID, GroupShareStatus.PROCESSING] },
    transactionId: { $exists: true, $ne: null },
  })
    .select("groupCartId")
    .lean();
  const candidateGroupIds = [
    ...new Set(unrefundedShares.map((s) => s.groupCartId.toString())),
  ];

  const unrefundedTxns = await PaymentTransaction.find({
    purpose: "group_order_payment",
    status: "success",
    groupCartId: { $exists: true, $ne: null },
  })
    .select("groupCartId")
    .lean();
  for (const t of unrefundedTxns) {
    if (t.groupCartId) candidateGroupIds.push(t.groupCartId.toString());
  }

  if (candidateGroupIds.length > 0) {
    const terminalWithPendingRefund = await GroupCart.find({
      _id: { $in: [...new Set(candidateGroupIds)] },
      status: { $in: [GroupCartStatus.CANCELLED, GroupCartStatus.EXPIRED] },
    })
      .select("_id")
      .lean();
    for (const g of terminalWithPendingRefund) groupIds.add(g._id.toString());
  }

  // 4. PLACED groups whose coupon/campaign consumption or orderId linking wasn't finished before a crash
  const unreconciledPlaced = await GroupCart.find({
    status: GroupCartStatus.PLACED,
    $or: [
      { "frozenPricing.appliedCouponId": { $exists: true }, couponConsumed: false },
      { "frozenPricing.appliedCampaigns.0": { $exists: true }, campaignsConsumed: false },
    ],
  })
    .select("_id")
    .lean();
  for (const g of unreconciledPlaced) groupIds.add(g._id.toString());

  for (const idStr of groupIds) {
    try {
      await recoverGroupCart(new Types.ObjectId(idStr));
    } catch {
      // Continue sweeping remaining groups; failed items retry next cycle
    }
  }

  // 5. Post-placement cancelled group orders with any remaining unrefunded paid shares or unreleased offers
  const cancelledPlacedOrders = await Order.find({
    groupCartId: { $exists: true, $ne: null },
    status: OrderStatus.CANCELLED,
  })
    .select("_id groupCartId total cancelReason")
    .lean();
  for (const ord of cancelledPlacedOrders) {
    if (!ord.groupCartId) continue;
    const paidCount = await GroupPaymentShare.countDocuments({
      groupCartId: ord.groupCartId,
      status: GroupShareStatus.PAID,
    });
    const grp = await GroupCart.findById(ord.groupCartId)
      .select("couponConsumed couponReleased campaignsConsumed campaignsReleased")
      .lean();
    const needsOfferRelease =
      (grp?.couponConsumed && !grp?.couponReleased) ||
      (grp?.campaignsConsumed && !grp?.campaignsReleased);
    if (paidCount > 0 || needsOfferRelease) {
      try {
        const orderDoc = await Order.findById(ord._id);
        if (orderDoc) {
          await refundPlacedGroupOrder(
            orderDoc,
            orderDoc.cancelReason || "Cancelled order recovery refund",
          );
          groupIds.add(ord.groupCartId.toString());
        }
      } catch {
        // Retry next sweep
      }
    }
  }

  return { processedGroups: groupIds.size };
}

// ── Public / Customer Group Cart Mutations ────────────────────────

export async function createGroupCart(params: {
  host: ActorUser;
  restaurantId: string;
  deadlineAt?: string;
  perPersonCap?: number;
  maxParticipants?: number;
  copyFromPersonalCart?: boolean;
}): Promise<GroupCartDocument> {
  const restaurantObjectId = new Types.ObjectId(params.restaurantId);
  const restaurant = await assertRestaurantOpen(restaurantObjectId);

  const deadline = validateDeadline(
    params.deadlineAt ? new Date(params.deadlineAt) : undefined,
  );
  const perPersonCapPaisa =
    params.perPersonCap !== undefined ? toPaisa(params.perPersonCap) : undefined;
  const maxParticipants =
    params.maxParticipants ?? GROUP_ORDER.DEFAULT_MAX_PARTICIPANTS;

  const hostName = fullNameOf(params.host);
  const copiedItems: IGroupCartItem[] = [];

  // Copy items from host's personal Cart for this restaurant (leaves personal Cart untouched)
  if (params.copyFromPersonalCart) {
    const personalCart = await Cart.findOne({ userId: params.host._id }).lean();
    const matching = (personalCart?.items || []).filter(
      (i) => i.restaurantId.toString() === restaurantObjectId.toString(),
    );

    if (matching.length > 0) {
      const dbMenuItems = await MenuItem.find({
        _id: { $in: matching.map((m) => m.menuItemId) },
        restaurantId: restaurantObjectId,
        isAvailable: true,
        stockStatus: "available",
        deletedAt: null,
      }).lean();
      const dbMap = new Map(dbMenuItems.map((m) => [m._id.toString(), m]));

      let hostSubtotalPaisa = 0;

      for (const ci of matching) {
        const dbItem = dbMap.get(ci.menuItemId.toString());
        if (!dbItem) continue;

        const variants = (ci.variants || [])
          .map((v) => {
            const matched = (dbItem.variants || []).find(
              (dv: { _id?: Types.ObjectId; name: string; price: number }) =>
                v.variantId
                  ? dv._id?.toString() === v.variantId.toString()
                  : dv.name.toLowerCase() === v.name.toLowerCase(),
            );
            return matched
              ? { optionId: matched._id, name: matched.name, pricePaisa: toPaisa(matched.price) }
              : null;
          })
          .filter(Boolean) as Array<{ optionId?: Types.ObjectId; name: string; pricePaisa: number }>;

        const addons = (ci.addons || [])
          .map((a) => {
            const matched = (dbItem.addons || []).find(
              (da: { _id?: Types.ObjectId; name: string; price: number }) =>
                a.addonId
                  ? da._id?.toString() === a.addonId.toString()
                  : da.name.toLowerCase() === a.name.toLowerCase(),
            );
            return matched
              ? { optionId: matched._id, name: matched.name, pricePaisa: toPaisa(matched.price) }
              : null;
          })
          .filter(Boolean) as Array<{ optionId?: Types.ObjectId; name: string; pricePaisa: number }>;

        const unitPricePaisa = toPaisa(dbItem.price);
        const optionsPaisa =
          variants.reduce((s, v) => s + v.pricePaisa, 0) +
          addons.reduce((s, a) => s + a.pricePaisa, 0);
        const lineTotalPaisa = (unitPricePaisa + optionsPaisa) * ci.quantity;

        if (perPersonCapPaisa !== undefined && hostSubtotalPaisa + lineTotalPaisa > perPersonCapPaisa) {
          throw new ValidationError(
            `Copied cart items (৳${fromPaisa(hostSubtotalPaisa + lineTotalPaisa).toFixed(2)}) exceed your per-person cap of ৳${fromPaisa(perPersonCapPaisa).toFixed(2)}`,
          );
        }

        hostSubtotalPaisa += lineTotalPaisa;
        copiedItems.push({
          _id: new Types.ObjectId(),
          addedByUserId: params.host._id,
          addedByName: hostName,
          addedByAvatar: params.host.profileImage,
          menuItemId: dbItem._id as Types.ObjectId,
          name: dbItem.name,
          image: dbItem.image || ci.image,
          unitPricePaisa,
          quantity: ci.quantity,
          variants,
          addons,
          lineTotalPaisa,
          specialInstructions: ci.specialInstructions,
          addedAt: new Date(),
        });
      }
    }
  }

  const paymentWindowSeconds = getGroupPaymentWindowSeconds();

  // Retry invite code generation up to 10 times on active-code collision
  for (let attempt = 0; attempt < 10; attempt++) {
    const inviteCode = generateInviteCode();
    try {
      const group = await GroupCart.create({
        inviteCode,
        hostId: params.host._id,
        restaurantId: restaurant._id,
        restaurantName: restaurant.name,
        restaurantLogo: restaurant.images?.logo,
        status: GroupCartStatus.OPEN,
        version: 1,
        maxParticipants,
        perPersonCapPaisa,
        deadlineAt: deadline,
        paymentWindowSeconds,
        participants: [
          {
            userId: params.host._id,
            name: hostName,
            avatar: params.host.profileImage,
            isHost: true,
            isReady: false,
            joinedAt: new Date(),
          },
        ],
        items: copiedItems,
      });

      await createAuditLog({
        actorId: params.host._id,
        actorRole: params.host.role,
        action: "group_cart.created",
        resourceType: "GroupCart",
        resourceId: group._id,
        changes: [{ field: "status", newValue: GroupCartStatus.OPEN }],
        metadata: {
          inviteCode: group.inviteCode,
          restaurantId: restaurant._id.toString(),
          copiedItemsCount: copiedItems.length,
        },
      });

      return group;
    } catch (err: unknown) {
      if ((err as { code?: number })?.code === 11000 && attempt < 9) {
        continue;
      }
      throw err;
    }
  }

  throw new Error("Failed to generate a unique invite code");
}

export async function getPublicGroupPreview(inviteCode: string) {
  const found = await findGroupByInviteCode(inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const group = (await recoverGroupCart(found._id)) || found;
  const host = group.participants.find((p) => p.isHost);

  return {
    inviteCode: group.inviteCode,
    restaurantId: group.restaurantId.toString(),
    restaurantName: group.restaurantName,
    restaurantLogo: group.restaurantLogo,
    hostFirstName: host ? host.name.split(" ")[0] : "Host",
    status: group.status,
    participantCount: group.participants.length,
    maxParticipants: group.maxParticipants,
    deadlineAt: group.deadlineAt,
    perPersonCap:
      group.perPersonCapPaisa !== undefined
        ? fromPaisa(group.perPersonCapPaisa)
        : undefined,
    serverNow: new Date().toISOString(),
  };
}

export async function joinGroupCart(
  inviteCode: string,
  user: ActorUser,
): Promise<GroupCartDocument> {
  const found = await findGroupByInviteCode(inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const group = (await recoverGroupCart(found._id)) || found;

  // Idempotent if caller is already a participant (even if locked/awaiting/placed)
  if (isParticipant(group, user._id)) {
    return group;
  }

  if (group.status !== GroupCartStatus.OPEN) {
    throw new ConflictError(
      group.status === GroupCartStatus.EXPIRED
        ? "This group order has expired"
        : group.status === GroupCartStatus.CANCELLED
          ? "This group order was cancelled"
          : "This group order is already locked and no longer accepting new members",
    );
  }

  const now = new Date();
  if (group.deadlineAt && group.deadlineAt <= now) {
    await recoverGroupCart(group._id);
    throw new ConflictError("The deadline for joining this group order has passed");
  }

  const memberName = fullNameOf(user);

  // Atomic conditional join enforcing status=OPEN, deadline, and maxParticipants
  const updated = await GroupCart.findOneAndUpdate(
    {
      _id: group._id,
      status: GroupCartStatus.OPEN,
      "participants.userId": { $ne: user._id },
      $or: [{ deadlineAt: null }, { deadlineAt: { $gt: now } }],
      $expr: { $lt: [{ $size: "$participants" }, "$maxParticipants"] },
    },
    {
      $push: {
        participants: {
          userId: user._id,
          name: memberName,
          avatar: user.profileImage,
          isHost: false,
          isReady: false,
          joinedAt: now,
        },
      },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updated) {
    const fresh = await GroupCart.findById(group._id);
    if (fresh && isParticipant(fresh, user._id)) return fresh;
    if (fresh && fresh.participants.length >= fresh.maxParticipants) {
      throw new ConflictError(
        `This group order is full (maximum ${fresh.maxParticipants} participants)`,
      );
    }
    throw new ConflictError("Could not join group order because its state changed");
  }

  emitGroupUpdate(updated.inviteCode, {
    version: updated.version,
    status: updated.status,
    eventType: "participant_joined",
    actorId: user._id.toString(),
  });

  return updated;
}

export async function leaveGroupCart(
  inviteCode: string,
  user: ActorUser,
): Promise<GroupCartDocument> {
  const found = await findGroupByInviteCode(inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const group = (await recoverGroupCart(found._id)) || found;
  if (!isParticipant(group, user._id)) {
    throw new AuthorizationError("You are not a participant of this group order");
  }
  if (isHost(group, user._id)) {
    throw new ValidationError("The host cannot leave; cancel the group order instead");
  }
  if (group.status !== GroupCartStatus.OPEN) {
    throw new ConflictError("Cannot leave after the group cart is locked");
  }

  const updated = await GroupCart.findOneAndUpdate(
    { _id: group._id, status: GroupCartStatus.OPEN },
    {
      $pull: {
        participants: { userId: user._id },
        items: { addedByUserId: user._id },
      },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updated) throw new ConflictError("Group cart is no longer open");

  emitGroupUpdate(updated.inviteCode, {
    version: updated.version,
    status: updated.status,
    eventType: "participant_left",
    actorId: user._id.toString(),
  });

  return updated;
}

export async function removeParticipantByHost(
  inviteCode: string,
  host: ActorUser,
  targetUserId: string,
): Promise<GroupCartDocument> {
  const found = await findGroupByInviteCode(inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const group = (await recoverGroupCart(found._id)) || found;
  if (!isHost(group, host._id)) {
    throw new AuthorizationError("Only the host can remove participants");
  }
  if (group.status !== GroupCartStatus.OPEN) {
    throw new ConflictError("Participants can only be removed before the cart is locked");
  }
  if (targetUserId === host._id.toString()) {
    throw new ValidationError("Host cannot remove themselves");
  }

  const targetObjId = new Types.ObjectId(targetUserId);
  if (!isParticipant(group, targetObjId)) {
    throw new NotFoundError("Participant not found in this group order");
  }

  const updated = await GroupCart.findOneAndUpdate(
    { _id: group._id, status: GroupCartStatus.OPEN, hostId: host._id },
    {
      $pull: {
        participants: { userId: targetObjId },
        items: { addedByUserId: targetObjId },
      },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updated) throw new ConflictError("Group cart is no longer open");

  try {
    getIO().to(`user:${targetUserId}`).emit("groupCart:removed", {
      inviteCode: updated.inviteCode,
      reason: "Removed by host",
    });
  } catch {
    // Non-blocking
  }

  emitGroupUpdate(updated.inviteCode, {
    version: updated.version,
    status: updated.status,
    eventType: "participant_removed",
    actorId: host._id.toString(),
  });

  return updated;
}

export async function addItemToGroupCart(params: {
  inviteCode: string;
  user: ActorUser;
  menuItemId: string;
  quantity: number;
  variants?: Array<{ optionId?: string; variantId?: string; name?: string }>;
  addons?: Array<{ optionId?: string; addonId?: string; name?: string }>;
  specialInstructions?: string;
}): Promise<GroupCartDocument> {
  const found = await findGroupByInviteCode(params.inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  // Validate menu item & resolve server-authoritative prices once
  const dbItem = await MenuItem.findOne({
    _id: new Types.ObjectId(params.menuItemId),
    restaurantId: found.restaurantId,
    deletedAt: null,
  }).lean();

  if (!dbItem) {
    throw new ValidationError("Menu item does not belong to this restaurant");
  }
  if (!dbItem.isAvailable || dbItem.stockStatus === "hidden") {
    throw new ValidationError(`${dbItem.name} is currently unavailable`);
  }
  if (dbItem.stockStatus === "out_of_stock") {
    throw new ValidationError(`${dbItem.name} is currently out of stock`);
  }

  const dbVariants = dbItem.variants || [];
  const resolvedVariants = (params.variants || []).map((v) => {
    const idCandidate = v.optionId || v.variantId;
    const matched = dbVariants.find((dv: { _id?: Types.ObjectId; name: string; price: number }) =>
      idCandidate
        ? dv._id?.toString() === idCandidate
        : v.name && dv.name.toLowerCase() === v.name.toLowerCase(),
    );
    if (!matched) {
      throw new ValidationError(`Invalid variant selection for "${dbItem.name}"`);
    }
    return {
      optionId: matched._id,
      name: matched.name,
      pricePaisa: toPaisa(matched.price),
    };
  });

  const dbAddons = dbItem.addons || [];
  const resolvedAddons = (params.addons || []).map((a) => {
    const idCandidate = a.optionId || a.addonId;
    const matched = dbAddons.find((da: { _id?: Types.ObjectId; name: string; price: number }) =>
      idCandidate
        ? da._id?.toString() === idCandidate
        : a.name && da.name.toLowerCase() === a.name.toLowerCase(),
    );
    if (!matched) {
      throw new ValidationError(`Invalid add-on selection for "${dbItem.name}"`);
    }
    return {
      optionId: matched._id,
      name: matched.name,
      pricePaisa: toPaisa(matched.price),
    };
  });

  const unitPricePaisa = toPaisa(dbItem.price);
  const optionsPaisa =
    resolvedVariants.reduce((s, v) => s + v.pricePaisa, 0) +
    resolvedAddons.reduce((s, a) => s + a.pricePaisa, 0);
  const lineTotalPaisa = (unitPricePaisa + optionsPaisa) * params.quantity;

  const userName = fullNameOf(params.user);
  const uid = params.user._id.toString();

  // Optimistic version-guarded CAS loop to guarantee exact cap enforcement under simultaneous adds
  for (let attempt = 0; attempt < 8; attempt++) {
    const fresh = (await recoverGroupCart(found._id)) || (await GroupCart.findById(found._id));
    if (!fresh) throw new NotFoundError("Group order not found");
    if (!isParticipant(fresh, params.user._id)) {
      throw new AuthorizationError("Join the group order before adding items");
    }
    if (fresh.status !== GroupCartStatus.OPEN) {
      throw new ConflictError("Group cart is locked and cannot be edited");
    }

    const now = new Date();
    if (fresh.deadlineAt && fresh.deadlineAt <= now) {
      await recoverGroupCart(fresh._id);
      throw new ConflictError("The ordering deadline has passed");
    }

    const currentUserSubtotal = fresh.items
      .filter((i) => i.addedByUserId.toString() === uid)
      .reduce((s, i) => s + i.lineTotalPaisa, 0);

    if (
      fresh.perPersonCapPaisa !== undefined &&
      currentUserSubtotal + lineTotalPaisa > fresh.perPersonCapPaisa
    ) {
      const remaining = Math.max(0, fresh.perPersonCapPaisa - currentUserSubtotal);
      throw new ValidationError(
        `Per-person cap of ৳${fromPaisa(fresh.perPersonCapPaisa).toFixed(2)} exceeded (৳${fromPaisa(remaining).toFixed(2)} remaining)`,
      );
    }

    const newItem: IGroupCartItem = {
      _id: new Types.ObjectId(),
      addedByUserId: params.user._id,
      addedByName: userName,
      addedByAvatar: params.user.profileImage,
      menuItemId: dbItem._id as Types.ObjectId,
      name: dbItem.name,
      image: dbItem.image,
      unitPricePaisa,
      quantity: params.quantity,
      variants: resolvedVariants,
      addons: resolvedAddons,
      lineTotalPaisa,
      specialInstructions: params.specialInstructions?.trim() || undefined,
      addedAt: now,
    };

    const plainFresh = fresh.toObject();
    const nextItems = [...plainFresh.items, newItem];
    const nextParticipants = plainFresh.participants.map((p) =>
      p.userId.toString() === uid ? { ...p, isReady: false } : p,
    );

    const updated = await GroupCart.findOneAndUpdate(
      {
        _id: fresh._id,
        version: fresh.version,
        status: GroupCartStatus.OPEN,
        $or: [{ deadlineAt: null }, { deadlineAt: { $gt: now } }],
      },
      {
        $set: {
          items: nextItems,
          participants: nextParticipants,
        },
        $inc: { version: 1 },
      },
      { new: true },
    );

    if (updated) {
      emitGroupUpdate(updated.inviteCode, {
        version: updated.version,
        status: updated.status,
        eventType: "item_added",
        actorId: uid,
      });
      return updated;
    }
  }

  throw new ConflictError("Concurrent update conflict while adding item; please retry");
}

export async function updateGroupItem(params: {
  inviteCode: string;
  user: ActorUser;
  itemId: string;
  quantity?: number;
  specialInstructions?: string | null;
}): Promise<GroupCartDocument> {
  const found = await findGroupByInviteCode(params.inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const uid = params.user._id.toString();

  for (let attempt = 0; attempt < 8; attempt++) {
    const fresh = (await recoverGroupCart(found._id)) || (await GroupCart.findById(found._id));
    if (!fresh) throw new NotFoundError("Group order not found");
    if (!isParticipant(fresh, params.user._id)) {
      throw new AuthorizationError("You are not a participant of this group order");
    }
    if (fresh.status !== GroupCartStatus.OPEN) {
      throw new ConflictError("Group cart is locked and cannot be edited");
    }

    const now = new Date();
    if (fresh.deadlineAt && fresh.deadlineAt <= now) {
      await recoverGroupCart(fresh._id);
      throw new ConflictError("The ordering deadline has passed");
    }

    const idx = fresh.items.findIndex((i) => i._id.toString() === params.itemId);
    if (idx === -1) throw new NotFoundError("Item not found in group cart");

    const target = fresh.items[idx];
    if (target.addedByUserId.toString() !== uid) {
      throw new AuthorizationError("You can only edit your own items");
    }

    const nextQty = params.quantity ?? target.quantity;
    const perUnitPaisa =
      target.unitPricePaisa +
      (target.variants || []).reduce((s, v) => s + v.pricePaisa, 0) +
      (target.addons || []).reduce((s, a) => s + a.pricePaisa, 0);
    const nextLineTotalPaisa = perUnitPaisa * nextQty;

    const otherUserItemsSubtotal = fresh.items
      .filter((i, iIdx) => iIdx !== idx && i.addedByUserId.toString() === uid)
      .reduce((s, i) => s + i.lineTotalPaisa, 0);

    if (
      fresh.perPersonCapPaisa !== undefined &&
      otherUserItemsSubtotal + nextLineTotalPaisa > fresh.perPersonCapPaisa
    ) {
      throw new ValidationError(
        `Updating quantity would exceed the per-person cap of ৳${fromPaisa(fresh.perPersonCapPaisa).toFixed(2)}`,
      );
    }

    const plainFresh = fresh.toObject();
    const nextItems = plainFresh.items.map((i, iIdx) =>
      iIdx === idx
        ? {
            ...i,
            quantity: nextQty,
            lineTotalPaisa: nextLineTotalPaisa,
            specialInstructions:
              params.specialInstructions === null
                ? undefined
                : params.specialInstructions !== undefined
                  ? params.specialInstructions.trim() || undefined
                  : i.specialInstructions,
          }
        : i,
    );

    const nextParticipants = plainFresh.participants.map((p) =>
      p.userId.toString() === uid ? { ...p, isReady: false } : p,
    );

    const updated = await GroupCart.findOneAndUpdate(
      {
        _id: fresh._id,
        version: fresh.version,
        status: GroupCartStatus.OPEN,
        $or: [{ deadlineAt: null }, { deadlineAt: { $gt: now } }],
      },
      {
        $set: { items: nextItems, participants: nextParticipants },
        $inc: { version: 1 },
      },
      { new: true },
    );

    if (updated) {
      emitGroupUpdate(updated.inviteCode, {
        version: updated.version,
        status: updated.status,
        eventType: "item_updated",
        actorId: uid,
      });
      return updated;
    }
  }

  throw new ConflictError("Concurrent update conflict while updating item; please retry");
}

export async function removeGroupItem(params: {
  inviteCode: string;
  user: ActorUser;
  itemId: string;
}): Promise<GroupCartDocument> {
  const found = await findGroupByInviteCode(params.inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const uid = params.user._id.toString();

  for (let attempt = 0; attempt < 8; attempt++) {
    const fresh = (await recoverGroupCart(found._id)) || (await GroupCart.findById(found._id));
    if (!fresh) throw new NotFoundError("Group order not found");
    if (!isParticipant(fresh, params.user._id)) {
      throw new AuthorizationError("You are not a participant of this group order");
    }
    if (fresh.status !== GroupCartStatus.OPEN) {
      throw new ConflictError("Group cart is locked and cannot be edited");
    }

    const target = fresh.items.find((i) => i._id.toString() === params.itemId);
    if (!target) throw new NotFoundError("Item not found in group cart");

    const ownerUid = target.addedByUserId.toString();
    if (ownerUid !== uid && !isHost(fresh, params.user._id)) {
      throw new AuthorizationError("You can only remove your own items");
    }

    const plainFresh = fresh.toObject();
    const nextItems = plainFresh.items.filter((i) => i._id.toString() !== params.itemId);
    const nextParticipants = plainFresh.participants.map((p) =>
      p.userId.toString() === ownerUid ? { ...p, isReady: false } : p,
    );

    const updated = await GroupCart.findOneAndUpdate(
      { _id: fresh._id, version: fresh.version, status: GroupCartStatus.OPEN },
      { $set: { items: nextItems, participants: nextParticipants }, $inc: { version: 1 } },
      { new: true },
    );

    if (updated) {
      emitGroupUpdate(updated.inviteCode, {
        version: updated.version,
        status: updated.status,
        eventType: "item_removed",
        actorId: uid,
      });
      return updated;
    }
  }

  throw new ConflictError("Concurrent update conflict while removing item; please retry");
}

export async function setParticipantReady(
  inviteCode: string,
  user: ActorUser,
  isReady: boolean,
): Promise<GroupCartDocument> {
  const found = await findGroupByInviteCode(inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const fresh = (await recoverGroupCart(found._id)) || found;
  if (!isParticipant(fresh, user._id)) {
    throw new AuthorizationError("You are not a participant of this group order");
  }
  if (fresh.status !== GroupCartStatus.OPEN) {
    throw new ConflictError("Group cart is locked");
  }

  const updated = await GroupCart.findOneAndUpdate(
    {
      _id: fresh._id,
      status: GroupCartStatus.OPEN,
      "participants.userId": user._id,
    },
    {
      $set: { "participants.$.isReady": isReady },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updated) throw new ConflictError("Group cart state changed");

  emitGroupUpdate(updated.inviteCode, {
    version: updated.version,
    status: updated.status,
    eventType: "ready_changed",
    actorId: user._id.toString(),
  });

  return updated;
}

export async function updateGroupSettings(params: {
  inviteCode: string;
  host: ActorUser;
  deadlineAt?: string | null;
  perPersonCap?: number | null;
  maxParticipants?: number;
}): Promise<GroupCartDocument> {
  const found = await findGroupByInviteCode(params.inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const fresh = (await recoverGroupCart(found._id)) || found;
  if (!isHost(fresh, params.host._id)) {
    throw new AuthorizationError("Only the host can update group settings");
  }
  if (fresh.status !== GroupCartStatus.OPEN) {
    throw new ConflictError("Settings can only be updated while the group cart is open");
  }

  const setOps: Record<string, unknown> = {};
  const unsetOps: Record<string, string> = {};

  if (params.deadlineAt === null) {
    unsetOps.deadlineAt = "";
  } else if (params.deadlineAt !== undefined) {
    setOps.deadlineAt = validateDeadline(new Date(params.deadlineAt));
  }

  if (params.perPersonCap === null) {
    unsetOps.perPersonCapPaisa = "";
  } else if (params.perPersonCap !== undefined) {
    const newCapPaisa = toPaisa(params.perPersonCap);
    // Reject cap lower than highest current participant subtotal
    const subtotals = computeParticipantSubtotals(fresh.items);
    let highestPaisa = 0;
    for (const s of subtotals.values()) {
      if (s > highestPaisa) highestPaisa = s;
    }
    if (newCapPaisa < highestPaisa) {
      throw new ValidationError(
        `Per-person cap cannot be lower than the highest current participant subtotal (৳${fromPaisa(highestPaisa).toFixed(2)})`,
      );
    }
    setOps.perPersonCapPaisa = newCapPaisa;
  }

  if (params.maxParticipants !== undefined) {
    if (params.maxParticipants < fresh.participants.length) {
      throw new ValidationError(
        `Maximum participants cannot be less than current participant count (${fresh.participants.length})`,
      );
    }
    setOps.maxParticipants = params.maxParticipants;
  }

  const updateDoc: Record<string, unknown> = { $inc: { version: 1 } };
  if (Object.keys(setOps).length > 0) updateDoc.$set = setOps;
  if (Object.keys(unsetOps).length > 0) updateDoc.$unset = unsetOps;

  const updated = await GroupCart.findOneAndUpdate(
    { _id: fresh._id, status: GroupCartStatus.OPEN, hostId: params.host._id },
    updateDoc,
    { new: true },
  );
  if (!updated) throw new ConflictError("Group cart state changed");

  emitGroupUpdate(updated.inviteCode, {
    version: updated.version,
    status: updated.status,
    eventType: "settings_updated",
    actorId: params.host._id.toString(),
  });

  return updated;
}

export async function lockGroupCart(
  inviteCode: string,
  host: ActorUser,
): Promise<GroupCartDocument> {
  const found = await findGroupByInviteCode(inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const fresh = (await recoverGroupCart(found._id)) || found;
  if (!isHost(fresh, host._id)) {
    throw new AuthorizationError("Only the host can lock the group cart");
  }
  if (fresh.status === GroupCartStatus.LOCKED) return fresh;
  if (fresh.status !== GroupCartStatus.OPEN) {
    throw new ConflictError(`Cannot lock group cart from status ${fresh.status}`);
  }
  if (fresh.items.length === 0) {
    throw new ValidationError("Add at least one item before locking the group cart");
  }

  const updated = await GroupCart.findOneAndUpdate(
    {
      _id: fresh._id,
      hostId: host._id,
      status: GroupCartStatus.OPEN,
      "items.0": { $exists: true },
    },
    {
      $set: { status: GroupCartStatus.LOCKED, lockedAt: new Date(), lockedBy: "host" },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updated) throw new ConflictError("Group cart state changed");

  emitGroupUpdate(updated.inviteCode, {
    version: updated.version,
    status: updated.status,
    eventType: "locked",
    actorId: host._id.toString(),
  });

  return updated;
}

export async function unlockGroupCart(
  inviteCode: string,
  host: ActorUser,
  newDeadlineAt?: string | null,
): Promise<GroupCartDocument> {
  const found = await findGroupByInviteCode(inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const fresh = (await recoverGroupCart(found._id)) || found;
  if (!isHost(fresh, host._id)) {
    throw new AuthorizationError("Only the host can unlock the group cart");
  }
  if (fresh.status !== GroupCartStatus.LOCKED) {
    throw new ConflictError(
      fresh.status === GroupCartStatus.AWAITING_PAYMENT
        ? "Cannot unlock once payment has started"
        : `Cannot unlock group cart from status ${fresh.status}`,
    );
  }
  if (fresh.paymentStartedAt) {
    throw new ConflictError("Cannot unlock once payment has started");
  }

  const setOps: Record<string, unknown> = { status: GroupCartStatus.OPEN };
  const unsetOps: Record<string, string> = { lockedAt: "", lockedBy: "" };

  const now = new Date();
  if (newDeadlineAt === null) {
    unsetOps.deadlineAt = "";
  } else if (newDeadlineAt !== undefined) {
    setOps.deadlineAt = validateDeadline(new Date(newDeadlineAt));
  } else if (fresh.deadlineAt && fresh.deadlineAt <= now) {
    // Old deadline already passed — clear so scheduler does not immediately re-lock
    unsetOps.deadlineAt = "";
  }

  const updated = await GroupCart.findOneAndUpdate(
    {
      _id: fresh._id,
      hostId: host._id,
      status: GroupCartStatus.LOCKED,
      paymentStartedAt: null,
    },
    {
      $set: setOps,
      $unset: unsetOps,
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updated) {
    throw new ConflictError("Cannot unlock: payment has already started or state changed");
  }

  emitGroupUpdate(updated.inviteCode, {
    version: updated.version,
    status: updated.status,
    eventType: "unlocked",
    actorId: host._id.toString(),
  });

  return updated;
}

// ── Checkout Quote & Checkout Start ──────────────────────────────

export async function quoteGroupCheckout(params: {
  inviteCode: string;
  host: ActorUser;
  deliveryAddress: IGroupDeliveryAddress;
  couponCode?: string;
  tipAmount?: number;
}) {
  const found = await findGroupByInviteCode(params.inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const fresh = (await recoverGroupCart(found._id)) || found;
  if (!isHost(fresh, params.host._id)) {
    throw new AuthorizationError("Only the host can quote group checkout");
  }
  if (fresh.status !== GroupCartStatus.LOCKED && fresh.status !== GroupCartStatus.OPEN) {
    throw new ConflictError(`Cannot quote checkout in status ${fresh.status}`);
  }

  await assertRestaurantOpen(fresh.restaurantId);

  const evaluated = await evaluateGroupPricing({
    restaurantId: fresh.restaurantId,
    hostId: fresh.hostId,
    participants: fresh.participants,
    items: fresh.items,
    deliveryAddress: params.deliveryAddress,
    couponCode: params.couponCode,
    tipAmount: params.tipAmount,
  });

  return {
    pricing: serializePricing(evaluated.frozenPricing),
    breakdowns: evaluated.breakdowns.map(serializeBreakdown),
    quoteSignature: evaluated.quoteSignature,
  };
}

export async function startGroupCheckout(params: {
  inviteCode: string;
  host: ActorUser;
  deliveryAddress: IGroupDeliveryAddress;
  paymentMode: GroupPaymentMode;
  hostPaymentMethod?: PaymentMethodName;
  couponCode?: string;
  tipAmount?: number;
  specialInstructions?: string;
  quoteSignature?: string;
  expectedChargedFee?: number;
}) {
  const found = await findGroupByInviteCode(params.inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const fresh = (await recoverGroupCart(found._id)) || found;
  if (!isHost(fresh, params.host._id)) {
    throw new AuthorizationError("Only the host can start checkout");
  }
  if (fresh.status !== GroupCartStatus.LOCKED) {
    throw new ConflictError("Lock the group cart before starting checkout");
  }
  if (fresh.items.length === 0) {
    throw new ValidationError("Group cart has no items");
  }

  if (
    params.paymentMode === "split_bill" &&
    params.hostPaymentMethod === "cash_on_delivery"
  ) {
    throw new ValidationError(
      "Cash on delivery is not available for Split Bill. Choose an online payment method.",
    );
  }

  await assertRestaurantOpen(fresh.restaurantId);

  const evaluated = await evaluateGroupPricing({
    restaurantId: fresh.restaurantId,
    hostId: fresh.hostId,
    participants: fresh.participants,
    items: fresh.items,
    deliveryAddress: params.deliveryAddress,
    couponCode: params.couponCode,
    tipAmount: params.tipAmount,
    quoteSignature: params.quoteSignature,
    expectedChargedFee: params.expectedChargedFee,
    paymentMode: params.paymentMode,
  });

  const now = new Date();
  const paymentWindowSeconds = getGroupPaymentWindowSeconds();
  const paymentDeadlineAt = new Date(now.getTime() + paymentWindowSeconds * 1000);
  const isCodHostPays =
    params.paymentMode === "host_pays" && params.hostPaymentMethod === "cash_on_delivery";

  // Atomically claim transition LOCKED -> AWAITING_PAYMENT first so no concurrent start can double-create shares
  const updatedGroup = await GroupCart.findOneAndUpdate(
    {
      _id: fresh._id,
      hostId: params.host._id,
      status: GroupCartStatus.LOCKED,
    },
    {
      $set: {
        status: GroupCartStatus.AWAITING_PAYMENT,
        items: evaluated.refreshedItems,
        paymentMode: params.paymentMode,
        paymentWindowSeconds,
        paymentStartedAt: now,
        paymentDeadlineAt,
        couponCode: params.couponCode?.trim().toUpperCase() || undefined,
        specialInstructions: params.specialInstructions?.trim() || undefined,
        deliveryAddress: params.deliveryAddress,
        frozenPricing: evaluated.frozenPricing,
      },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updatedGroup) {
    throw new ConflictError("Checkout has already started or group cart state changed");
  }

  // Create frozen GroupPaymentShare records (0 shares for COD Host Pays All since no online shares are collected)
  let shares: GroupPaymentShareDocument[] = [];
  if (!isCodHostPays) {
    if (params.paymentMode === "split_bill") {
      const shareDocs = evaluated.breakdowns.map((b) => ({
        groupCartId: updatedGroup._id,
        participantUserId: new Types.ObjectId(b.participantUserId),
        participantName: b.participantName,
        participantAvatar: b.participantAvatar,
        itemsSubtotalPaisa: b.itemsSubtotalPaisa,
        discountPaisa: b.discountPaisa,
        taxPaisa: b.taxPaisa,
        deliveryFeePaisa: b.deliveryFeePaisa,
        tipPaisa: b.tipPaisa,
        totalPaisa: b.totalPaisa,
        status: b.isWaived ? GroupShareStatus.WAIVED : GroupShareStatus.UNPAID,
      }));
      shares = await GroupPaymentShare.insertMany(shareDocs);
    } else {
      // Host Pays All (Online): 1 share for host covering the full grand total
      const hostParticipant = updatedGroup.participants.find((p) => p.isHost);
      const hostShare = await GroupPaymentShare.create({
        groupCartId: updatedGroup._id,
        participantUserId: updatedGroup.hostId,
        participantName: hostParticipant?.name || fullNameOf(params.host),
        participantAvatar: hostParticipant?.avatar || params.host.profileImage,
        itemsSubtotalPaisa: evaluated.frozenPricing.subtotalPaisa,
        discountPaisa: evaluated.frozenPricing.totalDiscountPaisa,
        taxPaisa: evaluated.frozenPricing.taxPaisa,
        deliveryFeePaisa: evaluated.frozenPricing.deliveryFeeChargedPaisa,
        tipPaisa: evaluated.frozenPricing.tipPaisa,
        totalPaisa: evaluated.frozenPricing.grandTotalPaisa,
        status:
          evaluated.frozenPricing.grandTotalPaisa === 0
            ? GroupShareStatus.WAIVED
            : GroupShareStatus.UNPAID,
      });
      shares = [hostShare];
    }
  }

  // Host Pays All (COD) or 0-total order: finalize immediately
  if (isCodHostPays || evaluated.frozenPricing.grandTotalPaisa === 0) {
    const finalized = await tryFinalizeGroupOrder(updatedGroup._id, {
      isCodHostPays,
    });
    return {
      groupCart: finalized.groupCart,
      shares,
      order: finalized.order || null,
      cancelled: finalized.cancelled,
      reason: finalized.reason,
    };
  }

  await notifyAllParticipants(
    updatedGroup,
    params.paymentMode === "split_bill"
      ? "Time to Pay Your Share"
      : "Group Order Ready for Payment",
    params.paymentMode === "split_bill"
      ? `The group cart for ${updatedGroup.restaurantName} is locked. Pay your share within ${Math.ceil(paymentWindowSeconds / 60)} minutes.`
      : `Host started checkout for your group order at ${updatedGroup.restaurantName}.`,
  );

  emitGroupUpdate(updatedGroup.inviteCode, {
    version: updatedGroup.version,
    status: updatedGroup.status,
    eventType: "checkout_started",
    actorId: params.host._id.toString(),
  });

  return {
    groupCart: updatedGroup,
    shares,
    order: null,
  };
}

// ── Share Payment Initiation & Completion ─────────────────────────

export async function initiateGroupSharePayment(params: {
  inviteCode?: string;
  groupCartId?: string;
  shareId: string;
  payer: ActorUser;
  method?: PaymentMethodName;
  savedPaymentMethodId?: string;
  idempotencyKey?: string;
  cardDetails?: CardDetailsInput;
  walletDetails?: WalletDetailsInput;
}) {
  const found = params.inviteCode
    ? await findGroupByInviteCode(params.inviteCode)
    : params.groupCartId
      ? await GroupCart.findById(params.groupCartId)
      : null;

  if (!found) throw new NotFoundError("Group order not found");

  const group = (await recoverGroupCart(found._id)) || found;
  if (group.status !== GroupCartStatus.AWAITING_PAYMENT) {
    throw new ConflictError(
      group.status === GroupCartStatus.PLACED
        ? "This group order has already been placed"
        : group.status === GroupCartStatus.EXPIRED
          ? "The payment window has expired"
          : group.status === GroupCartStatus.CANCELLED
            ? "This group order has been cancelled"
            : `Cannot pay share while group status is ${group.status}`,
    );
  }

  const now = new Date();
  if (group.paymentDeadlineAt && group.paymentDeadlineAt <= now) {
    await recoverGroupCart(group._id);
    throw new ConflictError("The payment window has expired");
  }

  const share = await GroupPaymentShare.findOne({
    _id: new Types.ObjectId(params.shareId),
    groupCartId: group._id,
  });
  if (!share) throw new NotFoundError("Payment share not found");

  // Authorization: share owner OR host (host may cover any unpaid share)
  const callerIsHost = isHost(group, params.payer._id);
  const callerIsOwner =
    share.participantUserId.toString() === params.payer._id.toString();
  if (!callerIsOwner && !callerIsHost) {
    throw new AuthorizationError("You can only pay your own share");
  }

  if (share.status === GroupShareStatus.WAIVED || share.totalPaisa === 0) {
    throw new ValidationError("This participant owes ৳0 and does not need to pay");
  }
  if (share.status === GroupShareStatus.PAID) {
    throw new ConflictError("This share has already been paid");
  }

  // Enforce online mock payment methods only for Split Bill (and online Host Pays)
  let resolvedMethod: PaymentMethodName | undefined = params.method;
  if (params.savedPaymentMethodId) {
    const profile = await CustomerProfile.findOne({ userId: params.payer._id }).lean();
    const savedPm = profile?.paymentMethods.find(
      (pm) => pm._id?.toString() === params.savedPaymentMethodId,
    );
    if (!savedPm) throw new ValidationError("Saved payment method not found");
    resolvedMethod = (
      savedPm.type === "card" ? "card" : savedPm.provider.toLowerCase()
    ) as PaymentMethodName;
  }

  if (!resolvedMethod) {
    throw new ValidationError("Payment method is required");
  }

  if (
    !(GROUP_ORDER.SPLIT_BILL_ONLINE_METHODS as readonly string[]).includes(resolvedMethod)
  ) {
    throw new ValidationError(
      group.paymentMode === "split_bill"
        ? "Split Bill requires an online payment method (Card, bKash, Nagad, Rocket, or Upay). Cash on delivery is not allowed."
        : "Unsupported online payment method",
    );
  }

  // Idempotent return if same user retries with same idempotencyKey
  if (params.idempotencyKey) {
    const existingSession = await PaymentSession.findOne({
      idempotencyKey: params.idempotencyKey,
      userId: params.payer._id,
      groupShareId: share._id,
      status: { $in: ["pending", "otp_required", "processing", "success"] },
    });
    if (existingSession) {
      return {
        sessionId: existingSession.sessionId,
        status: existingSession.status,
        amount: existingSession.amount,
        currency: existingSession.currency,
        method: existingSession.method,
        requiresOtp: existingSession.status === "otp_required",
        otpExpiresAt: existingSession.otpExpiresAt,
        transactionId: existingSession.transactionId,
        maskedDetails: existingSession.paymentDetails as Record<string, string>,
        shareId: share._id.toString(),
        groupCartId: group._id.toString(),
      };
    }
  }

  // Atomic claim on the share: prevents two people (or double-click) paying the same share simultaneously
  const lockUntil = new Date(now.getTime() + GROUP_ORDER.SHARE_PAYMENT_LOCK_MS);
  const claimed = await GroupPaymentShare.findOneAndUpdate(
    {
      _id: share._id,
      groupCartId: group._id,
      $or: [
        { status: GroupShareStatus.UNPAID },
        {
          status: GroupShareStatus.PROCESSING,
          activeSessionLockUntil: { $lt: now },
        },
      ],
    },
    {
      $set: {
        status: GroupShareStatus.PROCESSING,
        activePayerUserId: params.payer._id,
        activeSessionLockUntil: lockUntil,
      },
    },
    { new: true },
  );

  if (!claimed) {
    const freshShare = await GroupPaymentShare.findById(share._id);
    if (freshShare?.status === GroupShareStatus.PAID) {
      throw new ConflictError("This share has already been paid");
    }
    throw new ConflictError(
      "A payment for this share is already in progress. Please wait or try again shortly.",
    );
  }

  try {
    const sessionRes = await paymentProvider.createSession({
      userId: params.payer._id,
      userRole: params.payer.role,
      groupCartId: group._id,
      groupShareId: share._id,
      purpose: "group_order_payment",
      amount: fromPaisa(share.totalPaisa),
      method: resolvedMethod,
      idempotencyKey: params.idempotencyKey,
      cardDetails: params.cardDetails,
      walletDetails: params.walletDetails,
      savedPaymentMethodId: params.savedPaymentMethodId,
    });

    await GroupPaymentShare.updateOne(
      { _id: share._id },
      { $set: { activeSessionId: sessionRes.sessionId } },
    );

    return {
      ...sessionRes,
      shareId: share._id.toString(),
      groupCartId: group._id.toString(),
    };
  } catch (err) {
    // Release claim back to UNPAID on validation error (e.g. bad card number)
    await GroupPaymentShare.updateOne(
      { _id: share._id, status: GroupShareStatus.PROCESSING, activePayerUserId: params.payer._id },
      {
        $set: {
          status: GroupShareStatus.UNPAID,
          activeSessionId: undefined,
          activeSessionLockUntil: undefined,
          activePayerUserId: undefined,
        },
      },
    );
    throw err;
  }
}

/**
 * Called immediately after LocalPaymentProvider.processPayment succeeds for a
 * `purpose === 'group_order_payment'` PaymentSession.
 *
 * Guarantees:
 * - Late payment after CANCELLED/EXPIRED (or past paymentDeadlineAt) -> automatically refunded!
 * - Duplicate payment racing another payer on the same share -> duplicate automatically refunded!
 * - Race with concurrent cancel/expiry right after share marked PAID -> automatically refunded!
 * - When last unpaid share succeeds -> releases single canonical Order to kitchen!
 */
export async function handleGroupSharePaymentSucceeded(params: {
  groupCartId: Types.ObjectId;
  groupShareId: Types.ObjectId;
  payerUserId: Types.ObjectId;
  paymentMethod: string;
  transactionId: string;
  amount: number;
}): Promise<{
  groupCart: GroupCartDocument | null;
  share: GroupPaymentShareDocument | null;
  order: OrderDocument | null;
  refundedAutomatically: boolean;
  refundReason?: string;
}> {
  const group = await GroupCart.findById(params.groupCartId);
  if (!group) {
    await refundTransactionIdempotent(params.transactionId, "Group order not found");
    return {
      groupCart: null,
      share: null,
      order: null,
      refundedAutomatically: true,
      refundReason: "Group order not found",
    };
  }

  const now = new Date();
  const isAlreadyTerminalClosed =
    group.status === GroupCartStatus.CANCELLED ||
    group.status === GroupCartStatus.EXPIRED;
  const isPastDeadline =
    group.status === GroupCartStatus.AWAITING_PAYMENT &&
    Boolean(group.paymentDeadlineAt && group.paymentDeadlineAt <= now);

  // 1. Late payment / OTP succeeded AFTER cancel or expiry -> refund automatically
  if (isAlreadyTerminalClosed || isPastDeadline) {
    const reason =
      group.cancelReason ||
      (group.status === GroupCartStatus.CANCELLED
        ? "Group order was cancelled before payment completed"
        : "Payment window expired before payment completed");

    await refundTransactionIdempotent(params.transactionId, reason);

    await GroupPaymentShare.updateOne(
      {
        _id: params.groupShareId,
        status: { $in: [GroupShareStatus.UNPAID, GroupShareStatus.PROCESSING] },
      },
      {
        $set: {
          status: GroupShareStatus.REFUNDED,
          transactionId: params.transactionId,
          paidByUserId: params.payerUserId,
          refundedAt: new Date(),
          refundReason: reason,
          activeSessionId: undefined,
          activeSessionLockUntil: undefined,
          activePayerUserId: undefined,
        },
      },
    );

    if (isPastDeadline) {
      await recoverGroupCart(group._id);
    }

    const freshGroup = await GroupCart.findById(group._id);
    const freshShare = await GroupPaymentShare.findById(params.groupShareId);
    return {
      groupCart: freshGroup,
      share: freshShare,
      order: null,
      refundedAutomatically: true,
      refundReason: reason,
    };
  }

  const payerUser = await User.findById(params.payerUserId).select("firstName lastName");
  const payerName = payerUser ? fullNameOf(payerUser as ActorUser) : "Member";

  // 2. Atomically transition share UNPAID|PROCESSING -> PAID
  const paidShare = await GroupPaymentShare.findOneAndUpdate(
    {
      _id: params.groupShareId,
      groupCartId: group._id,
      status: { $in: [GroupShareStatus.UNPAID, GroupShareStatus.PROCESSING] },
    },
    {
      $set: {
        status: GroupShareStatus.PAID,
        paidByUserId: params.payerUserId,
        paidByName: payerName,
        paymentMethod: params.paymentMethod,
        transactionId: params.transactionId,
        paidAt: now,
        activeSessionId: undefined,
        activeSessionLockUntil: undefined,
        activePayerUserId: undefined,
      },
    },
    { new: true },
  );

  if (!paidShare) {
    // Share was already paid (duplicate race or idempotent retry)
    const existingShare = await GroupPaymentShare.findById(params.groupShareId);
    if (existingShare && existingShare.transactionId === params.transactionId) {
      // Idempotent retry of same transaction
      const finalized = await tryFinalizeGroupOrder(group._id);
      return {
        groupCart: finalized.groupCart,
        share: existingShare,
        order: finalized.order || null,
        refundedAutomatically: Boolean(finalized.cancelled),
        refundReason: finalized.reason,
      };
    }

    // Different transaction paid the share first -> refund THIS duplicate transaction immediately
    const dupReason = "Share was already paid by another transaction";
    await refundTransactionIdempotent(params.transactionId, dupReason);
    return {
      groupCart: await GroupCart.findById(group._id),
      share: existingShare,
      order: null,
      refundedAutomatically: true,
      refundReason: dupReason,
    };
  }

  // 3. Re-read GroupCart AFTER share became PAID (catches microsecond race with cancel/expire)
  const freshGroup = await GroupCart.findById(group._id);
  if (
    !freshGroup ||
    freshGroup.status === GroupCartStatus.CANCELLED ||
    freshGroup.status === GroupCartStatus.EXPIRED
  ) {
    const reason =
      freshGroup?.cancelReason || "Group order expired or cancelled during payment";
    await refundAllPaidSharesForGroup(group._id, reason);
    return {
      groupCart: await GroupCart.findById(group._id),
      share: await GroupPaymentShare.findById(paidShare._id),
      order: null,
      refundedAutomatically: true,
      refundReason: reason,
    };
  }

  // Increment version & broadcast share_paid
  const bumped = (await GroupCart.findOneAndUpdate(
    { _id: freshGroup._id },
    { $inc: { version: 1 } },
    { new: true },
  ))!;

  emitGroupUpdate(bumped.inviteCode, {
    version: bumped.version,
    status: bumped.status,
    eventType: "share_paid",
    actorId: params.payerUserId.toString(),
  });

  // 4. Check whether all non-zero shares are now paid -> trigger order release
  const remainingUnpaid = await GroupPaymentShare.countDocuments({
    groupCartId: group._id,
    totalPaisa: { $gt: 0 },
    status: { $ne: GroupShareStatus.PAID },
  });

  if (remainingUnpaid === 0) {
    const finalized = await tryFinalizeGroupOrder(group._id);
    return {
      groupCart: finalized.groupCart,
      share: await GroupPaymentShare.findById(paidShare._id),
      order: finalized.order || null,
      refundedAutomatically: Boolean(finalized.cancelled),
      refundReason: finalized.reason,
    };
  }

  return {
    groupCart: bumped,
    share: paidShare,
    order: null,
    refundedAutomatically: false,
  };
}

/**
 * Releases a processing share lock if OTP verification fails permanently (e.g. max attempts/expired).
 */
export async function releaseShareLockForFailedSession(sessionId: string): Promise<void> {
  await GroupPaymentShare.updateOne(
    { activeSessionId: sessionId, status: GroupShareStatus.PROCESSING },
    {
      $set: {
        status: GroupShareStatus.UNPAID,
        activeSessionId: undefined,
        activeSessionLockUntil: undefined,
        activePayerUserId: undefined,
      },
    },
  );
}

// ── Host Cancel Before Placement ──────────────────────────────────

export async function cancelGroupCart(
  inviteCode: string,
  host: ActorUser,
  reason?: string,
): Promise<{ groupCart: GroupCartDocument; refundedCount: number }> {
  const found = await findGroupByInviteCode(inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const fresh = (await recoverGroupCart(found._id)) || found;
  if (!isHost(fresh, host._id)) {
    throw new AuthorizationError("Only the host can cancel this group order");
  }
  if (fresh.status === GroupCartStatus.PLACED) {
    throw new ConflictError(
      "Group order has already been placed. Cancel the placed order from Order Details instead.",
    );
  }
  if (
    fresh.status === GroupCartStatus.CANCELLED ||
    fresh.status === GroupCartStatus.EXPIRED
  ) {
    const res = await refundAllPaidSharesForGroup(
      fresh._id,
      fresh.cancelReason || "Group order cancelled",
    );
    return { groupCart: fresh, refundedCount: res.refundedCount };
  }

  const cancelReason = reason?.trim() || "Cancelled by host";
  const staleThreshold = new Date(
    Date.now() - GROUP_ORDER.FINALIZING_LOCK_STALE_MS,
  );
  const cancelled = await GroupCart.findOneAndUpdate(
    {
      _id: fresh._id,
      hostId: host._id,
      status: {
        $in: [
          GroupCartStatus.OPEN,
          GroupCartStatus.LOCKED,
          GroupCartStatus.AWAITING_PAYMENT,
        ],
      },
      orderId: null,
      $or: [
        { finalizingLockAt: null },
        { finalizingLockAt: { $lt: staleThreshold } },
      ],
    },
    {
      $set: {
        status: GroupCartStatus.CANCELLED,
        cancelReason,
        cancelledBy: host._id,
        cancelledAt: new Date(),
        finalizingLockAt: undefined,
      },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!cancelled) {
    const latest = await GroupCart.findById(fresh._id);
    if (latest?.status === GroupCartStatus.PLACED) {
      throw new ConflictError("Group order was placed just before cancellation");
    }
    throw new ConflictError("Group cart state changed");
  }

  const refundResult = await refundAllPaidSharesForGroup(cancelled._id, cancelReason);

  await createAuditLog({
    actorId: host._id,
    actorRole: host.role,
    action: "group_cart.cancelled",
    resourceType: "GroupCart",
    resourceId: cancelled._id,
    changes: [{ field: "status", oldValue: fresh.status, newValue: GroupCartStatus.CANCELLED }],
    metadata: { reason: cancelReason, refundedCount: refundResult.refundedCount },
  });

  await notifyAllParticipants(
    cancelled,
    "Group Order Cancelled",
    `The group order for ${cancelled.restaurantName} was cancelled (${cancelReason}). Any paid shares have been refunded.`,
  );

  emitGroupUpdate(cancelled.inviteCode, {
    version: cancelled.version,
    status: GroupCartStatus.CANCELLED,
    eventType: "cancelled",
    actorId: host._id.toString(),
    reason: cancelReason,
  });

  return { groupCart: cancelled, refundedCount: refundResult.refundedCount };
}

// ── Serializers (with Privacy Redaction) ──────────────────────────

function serializePricing(p: NonNullable<GroupCartDocument["frozenPricing"]>) {
  return {
    subtotalPaisa: p.subtotalPaisa,
    subtotal: fromPaisa(p.subtotalPaisa),
    couponDiscountPaisa: p.couponDiscountPaisa,
    couponDiscount: fromPaisa(p.couponDiscountPaisa),
    campaignDiscountPaisa: p.campaignDiscountPaisa,
    campaignDiscount: fromPaisa(p.campaignDiscountPaisa),
    totalDiscountPaisa: p.totalDiscountPaisa,
    totalDiscount: fromPaisa(p.totalDiscountPaisa),
    taxPaisa: p.taxPaisa,
    tax: fromPaisa(p.taxPaisa),
    deliveryFeeOriginalPaisa: p.deliveryFeeOriginalPaisa,
    deliveryFeeOriginal: fromPaisa(p.deliveryFeeOriginalPaisa),
    deliveryFeeDiscountPaisa: p.deliveryFeeDiscountPaisa,
    deliveryFeeDiscount: fromPaisa(p.deliveryFeeDiscountPaisa),
    deliveryFeeChargedPaisa: p.deliveryFeeChargedPaisa,
    deliveryFeeCharged: fromPaisa(p.deliveryFeeChargedPaisa),
    tipPaisa: p.tipPaisa,
    tip: fromPaisa(p.tipPaisa),
    grandTotalPaisa: p.grandTotalPaisa,
    grandTotal: fromPaisa(p.grandTotalPaisa),
    deliveryDistanceKm: p.deliveryDistanceKm,
    deliveryDurationMin: p.deliveryDurationMin,
    deliveryRouteProvider: p.deliveryRouteProvider,
    deliveryIsEstimate: p.deliveryIsEstimate,
    deliveryCampaignSnapshot: p.deliveryCampaignSnapshot,
  };
}

function serializeBreakdown(b: {
  participantUserId: string;
  participantName: string;
  participantAvatar?: string;
  itemsSubtotalPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  deliveryFeePaisa: number;
  tipPaisa: number;
  totalPaisa: number;
  isWaived?: boolean;
}) {
  return {
    participantUserId: b.participantUserId,
    participantName: b.participantName,
    participantAvatar: b.participantAvatar,
    itemsSubtotalPaisa: b.itemsSubtotalPaisa,
    itemsSubtotal: fromPaisa(b.itemsSubtotalPaisa),
    discountPaisa: b.discountPaisa,
    discount: fromPaisa(b.discountPaisa),
    taxPaisa: b.taxPaisa,
    tax: fromPaisa(b.taxPaisa),
    deliveryFeePaisa: b.deliveryFeePaisa,
    deliveryFee: fromPaisa(b.deliveryFeePaisa),
    tipPaisa: b.tipPaisa,
    tip: fromPaisa(b.tipPaisa),
    totalPaisa: b.totalPaisa,
    total: fromPaisa(b.totalPaisa),
    isWaived: Boolean(b.isWaived),
  };
}

export async function getGroupCartViewForUser(
  inviteCode: string,
  user: ActorUser,
) {
  const found = await findGroupByInviteCode(inviteCode);
  if (!found) throw new NotFoundError("Group order not found");

  const group = (await recoverGroupCart(found._id)) || found;
  if (!isParticipant(group, user._id)) {
    throw new AuthorizationError("You are not a participant of this group order");
  }

  const viewerId = user._id.toString();
  const viewerIsHost = isHost(group, user._id);
  const shares = await GroupPaymentShare.find({ groupCartId: group._id }).sort({
    createdAt: 1,
  });

  // Compute live per-participant subtotals
  const subtotalsMap = computeParticipantSubtotals(group.items);
  const mySubtotalPaisa = subtotalsMap.get(viewerId) ?? 0;

  // Itemized per-person breakdown (for Host Pays All receipt AND live preview)
  let participantBreakdowns: ReturnType<typeof serializeBreakdown>[] = [];
  if (group.frozenPricing) {
    const computed = computeParticipantBreakdowns({
      participants: group.participants.map((p) => ({
        userId: p.userId.toString(),
        name: p.name,
        avatar: p.avatar,
        itemsSubtotalPaisa: subtotalsMap.get(p.userId.toString()) ?? 0,
      })),
      totalDiscountPaisa: group.frozenPricing.totalDiscountPaisa,
      taxPaisa: group.frozenPricing.taxPaisa,
      deliveryFeeChargedPaisa: group.frozenPricing.deliveryFeeChargedPaisa,
      tipPaisa: group.frozenPricing.tipPaisa,
    });
    participantBreakdowns = computed.breakdowns.map(serializeBreakdown);
  }

  // Privacy redaction: non-host participants NEVER receive full street/apartment/coordinates
  const deliveryAddress = group.deliveryAddress
    ? viewerIsHost
      ? group.deliveryAddress
      : {
          area: group.deliveryAddress.area,
          district: group.deliveryAddress.district,
        }
    : undefined;

  // Privacy redaction on shares: hide paymentMethod & transactionId of other participants
  const serializedShares = shares.map((s) => {
    const isMyShareOrPaidByMe =
      s.participantUserId.toString() === viewerId ||
      s.paidByUserId?.toString() === viewerId;

    return {
      _id: s._id.toString(),
      participantUserId: s.participantUserId.toString(),
      participantName: s.participantName,
      participantAvatar: s.participantAvatar,
      itemsSubtotalPaisa: s.itemsSubtotalPaisa,
      itemsSubtotal: fromPaisa(s.itemsSubtotalPaisa),
      discountPaisa: s.discountPaisa,
      discount: fromPaisa(s.discountPaisa),
      taxPaisa: s.taxPaisa,
      tax: fromPaisa(s.taxPaisa),
      deliveryFeePaisa: s.deliveryFeePaisa,
      deliveryFee: fromPaisa(s.deliveryFeePaisa),
      tipPaisa: s.tipPaisa,
      tip: fromPaisa(s.tipPaisa),
      totalPaisa: s.totalPaisa,
      total: fromPaisa(s.totalPaisa),
      status: s.status,
      paidByUserId: s.paidByUserId?.toString(),
      paidByName: s.paidByName,
      paidAt: s.paidAt,
      refundedAt: s.refundedAt,
      refundReason: s.refundReason,
      // Only expose payment method / txn ID to the owner or payer of that share
      paymentMethod: isMyShareOrPaidByMe ? s.paymentMethod : undefined,
      transactionId: isMyShareOrPaidByMe ? s.transactionId : undefined,
      canPay:
        group.status === GroupCartStatus.AWAITING_PAYMENT &&
        s.totalPaisa > 0 &&
        (s.status === GroupShareStatus.UNPAID ||
          (s.status === GroupShareStatus.PROCESSING &&
            Boolean(s.activeSessionLockUntil && s.activeSessionLockUntil < new Date()))) &&
        (s.participantUserId.toString() === viewerId || viewerIsHost),
    };
  });

  const me = group.participants.find((p) => p.userId.toString() === viewerId);

  return {
    serverNow: new Date().toISOString(),
    groupCart: {
      _id: group._id.toString(),
      inviteCode: group.inviteCode,
      hostId: group.hostId.toString(),
      restaurantId: group.restaurantId.toString(),
      restaurantName: group.restaurantName,
      restaurantLogo: group.restaurantLogo,
      status: group.status,
      version: group.version,
      maxParticipants: group.maxParticipants,
      perPersonCapPaisa: group.perPersonCapPaisa,
      perPersonCap:
        group.perPersonCapPaisa !== undefined
          ? fromPaisa(group.perPersonCapPaisa)
          : undefined,
      deadlineAt: group.deadlineAt,
      lockedAt: group.lockedAt,
      lockedBy: group.lockedBy,
      paymentMode: group.paymentMode,
      paymentWindowSeconds: group.paymentWindowSeconds,
      paymentStartedAt: group.paymentStartedAt,
      paymentDeadlineAt: group.paymentDeadlineAt,
      couponCode: group.couponCode,
      specialInstructions: group.specialInstructions,
      deliveryAddress,
      frozenPricing: group.frozenPricing ? serializePricing(group.frozenPricing) : undefined,
      orderId: group.orderId?.toString(),
      cancelReason: group.cancelReason,
      cancelledAt: group.cancelledAt,
      expiredAt: group.expiredAt,
      placedAt: group.placedAt,
      createdAt: group.createdAt,
      participants: group.participants.map((p) => ({
        userId: p.userId.toString(),
        name: p.name,
        avatar: p.avatar,
        isHost: p.isHost,
        isReady: p.isReady,
        joinedAt: p.joinedAt,
        itemsSubtotalPaisa: subtotalsMap.get(p.userId.toString()) ?? 0,
        itemsSubtotal: fromPaisa(subtotalsMap.get(p.userId.toString()) ?? 0),
      })),
      items: group.items.map((i) => ({
        _id: i._id.toString(),
        addedByUserId: i.addedByUserId.toString(),
        addedByName: i.addedByName,
        addedByAvatar: i.addedByAvatar,
        menuItemId: i.menuItemId.toString(),
        name: i.name,
        image: i.image,
        unitPricePaisa: i.unitPricePaisa,
        unitPrice: fromPaisa(i.unitPricePaisa),
        quantity: i.quantity,
        variants: (i.variants || []).map((v) => ({
          optionId: v.optionId?.toString(),
          name: v.name,
          pricePaisa: v.pricePaisa,
          price: fromPaisa(v.pricePaisa),
        })),
        addons: (i.addons || []).map((a) => ({
          optionId: a.optionId?.toString(),
          name: a.name,
          pricePaisa: a.pricePaisa,
          price: fromPaisa(a.pricePaisa),
        })),
        lineTotalPaisa: i.lineTotalPaisa,
        lineTotal: fromPaisa(i.lineTotalPaisa),
        specialInstructions: i.specialInstructions,
        addedAt: i.addedAt,
      })),
    },
    shares: serializedShares,
    participantBreakdowns,
    mySummary: {
      userId: viewerId,
      isHost: viewerIsHost,
      isReady: Boolean(me?.isReady),
      itemsSubtotalPaisa: mySubtotalPaisa,
      itemsSubtotal: fromPaisa(mySubtotalPaisa),
      capRemainingPaisa:
        group.perPersonCapPaisa !== undefined
          ? Math.max(0, group.perPersonCapPaisa - mySubtotalPaisa)
          : undefined,
      capRemaining:
        group.perPersonCapPaisa !== undefined
          ? fromPaisa(Math.max(0, group.perPersonCapPaisa - mySubtotalPaisa))
          : undefined,
      myShare:
        serializedShares.find((s) => s.participantUserId === viewerId) || null,
    },
  };
}

export async function listMyGroupCarts(user: ActorUser) {
  const groups = await GroupCart.find({
    "participants.userId": user._id,
  })
    .sort({ createdAt: -1 })
    .limit(30);

  // Lazily enforce any overdue deadlines/windows on active groups in list
  const refreshed = await Promise.all(
    groups.map(async (g) => {
      if (
        g.status === GroupCartStatus.OPEN ||
        g.status === GroupCartStatus.AWAITING_PAYMENT
      ) {
        return (await recoverGroupCart(g._id)) || g;
      }
      return g;
    }),
  );

  return refreshed.map((g) => {
    const subtotalPaisa = g.items.reduce((s, i) => s + i.lineTotalPaisa, 0);
    return {
      _id: g._id.toString(),
      inviteCode: g.inviteCode,
      restaurantId: g.restaurantId.toString(),
      restaurantName: g.restaurantName,
      restaurantLogo: g.restaurantLogo,
      status: g.status,
      isHost: g.hostId.toString() === user._id.toString(),
      participantCount: g.participants.length,
      maxParticipants: g.maxParticipants,
      itemCount: g.items.reduce((s, i) => s + i.quantity, 0),
      subtotal: fromPaisa(subtotalPaisa),
      grandTotal: g.frozenPricing ? fromPaisa(g.frozenPricing.grandTotalPaisa) : undefined,
      paymentMode: g.paymentMode,
      deadlineAt: g.deadlineAt,
      paymentDeadlineAt: g.paymentDeadlineAt,
      orderId: g.orderId?.toString(),
      createdAt: g.createdAt,
    };
  });
}
