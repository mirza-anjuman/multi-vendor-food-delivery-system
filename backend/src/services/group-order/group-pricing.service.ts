/**
 * Group Pricing Service — exact integer-paisa math & largest-remainder (Hamilton) allocation.
 *
 * Guarantees:
 * - Zero floating-point drift on proportional splitting
 * - Sum of all participant shares === exact order grand total (to the single paisa)
 * - Zero-item participants owe 0 paisa (status: waived)
 * - Reuses server-authoritative deliveryService, Coupon, and Campaign logic
 */
import { Types } from "mongoose";
import { GROUP_ORDER } from "../../config/constants";
import Campaign from "../../models/Campaign";
import Coupon, { CouponType } from "../../models/Coupon";
import CustomerProfile from "../../models/CustomerProfile";
import {
  IFrozenCampaignBreakdown,
  IGroupCartItem,
  IGroupDeliveryAddress,
  IGroupFrozenPricing,
  IGroupParticipant,
  GroupPaymentMode,
} from "../../models/GroupCart";
import MenuItem from "../../models/MenuItem";
import { ValidationError } from "../../utils/errors";
import { deliveryService } from "../delivery/delivery.service";

// ── Exact Paisa Primitives ────────────────────────────────────────

export function toPaisa(taka: number): number {
  if (!Number.isFinite(taka) || taka < 0) {
    throw new ValidationError(`Invalid monetary amount: ${taka}`);
  }
  return Math.round(taka * 100);
}

export function fromPaisa(paisa: number): number {
  if (!Number.isFinite(paisa)) {
    throw new ValidationError(`Invalid paisa amount: ${paisa}`);
  }
  return Math.round(paisa) / 100;
}

export interface AllocationEntry {
  id: string;
  weight: number;
}

/**
 * Exact integer proportional allocation using BigInt quotient + remainder
 * and largest-remainder (Hamilton) tie-breaking.
 *
 * Invariant: sum(returned values) === poolPaisa whenever poolPaisa >= 0 and sum(weights) > 0.
 */
export function allocateProportional(
  poolPaisa: number,
  entries: AllocationEntry[],
): Map<string, number> {
  if (!Number.isInteger(poolPaisa) || poolPaisa < 0) {
    throw new ValidationError(`Pool must be a non-negative integer in paisa (got ${poolPaisa})`);
  }

  const result = new Map<string, number>();
  for (const e of entries) {
    result.set(e.id, 0);
  }

  const active = entries.filter((e) => e.weight > 0);
  if (poolPaisa === 0 || active.length === 0) {
    return result;
  }

  const totalWeightBig = active.reduce((acc, e) => acc + BigInt(e.weight), 0n);
  const poolBig = BigInt(poolPaisa);

  const computed = active.map((e) => {
    const wBig = BigInt(e.weight);
    const numerator = poolBig * wBig;
    const base = Number(numerator / totalWeightBig);
    const remainder = numerator % totalWeightBig;
    return { id: e.id, weight: e.weight, base, remainder };
  });

  let allocatedSum = 0;
  for (const row of computed) {
    result.set(row.id, row.base);
    allocatedSum += row.base;
  }

  const leftover = poolPaisa - allocatedSum;
  if (leftover > 0) {
    // Deterministic tie-breaking: largest remainder, then largest weight, then id ascending
    computed.sort((a, b) => {
      if (b.remainder !== a.remainder) {
        return b.remainder > a.remainder ? 1 : -1;
      }
      if (b.weight !== a.weight) {
        return b.weight - a.weight;
      }
      return a.id.localeCompare(b.id);
    });

    for (let i = 0; i < leftover; i++) {
      const target = computed[i];
      result.set(target.id, (result.get(target.id) ?? 0) + 1);
    }
  }

  return result;
}

// ── Participant Share Breakdown ───────────────────────────────────

export interface ParticipantShareBreakdown {
  participantUserId: string;
  participantName: string;
  participantAvatar?: string;
  itemsSubtotalPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  deliveryFeePaisa: number;
  tipPaisa: number;
  totalPaisa: number;
  isWaived: boolean;
}

export interface ComputeSharesInput {
  participants: Array<{
    userId: string;
    name: string;
    avatar?: string;
    itemsSubtotalPaisa: number;
  }>;
  totalDiscountPaisa: number;
  taxPaisa: number;
  deliveryFeeChargedPaisa: number;
  tipPaisa: number;
}

export interface ComputeSharesOutput {
  combinedSubtotalPaisa: number;
  clampedDiscountPaisa: number;
  grandTotalPaisa: number;
  breakdowns: ParticipantShareBreakdown[];
}

export function computeParticipantBreakdowns(
  input: ComputeSharesInput,
): ComputeSharesOutput {
  const combinedSubtotalPaisa = input.participants.reduce(
    (sum, p) => sum + p.itemsSubtotalPaisa,
    0,
  );
  const clampedDiscountPaisa = Math.min(
    Math.max(0, input.totalDiscountPaisa),
    combinedSubtotalPaisa,
  );

  const weights: AllocationEntry[] = input.participants.map((p) => ({
    id: p.userId,
    weight: p.itemsSubtotalPaisa,
  }));

  const discountAlloc = allocateProportional(clampedDiscountPaisa, weights);
  const taxAlloc = allocateProportional(input.taxPaisa, weights);
  const deliveryAlloc = allocateProportional(input.deliveryFeeChargedPaisa, weights);
  const tipAlloc = allocateProportional(input.tipPaisa, weights);

  const breakdowns: ParticipantShareBreakdown[] = input.participants.map((p) => {
    if (p.itemsSubtotalPaisa === 0) {
      return {
        participantUserId: p.userId,
        participantName: p.name,
        participantAvatar: p.avatar,
        itemsSubtotalPaisa: 0,
        discountPaisa: 0,
        taxPaisa: 0,
        deliveryFeePaisa: 0,
        tipPaisa: 0,
        totalPaisa: 0,
        isWaived: true,
      };
    }

    const discountPaisa = discountAlloc.get(p.userId) ?? 0;
    const taxPaisa = taxAlloc.get(p.userId) ?? 0;
    const deliveryFeePaisa = deliveryAlloc.get(p.userId) ?? 0;
    const tipPaisa = tipAlloc.get(p.userId) ?? 0;
    const totalPaisa =
      p.itemsSubtotalPaisa - discountPaisa + taxPaisa + deliveryFeePaisa + tipPaisa;

    return {
      participantUserId: p.userId,
      participantName: p.name,
      participantAvatar: p.avatar,
      itemsSubtotalPaisa: p.itemsSubtotalPaisa,
      discountPaisa,
      taxPaisa,
      deliveryFeePaisa,
      tipPaisa,
      totalPaisa,
      isWaived: false,
    };
  });

  const grandTotalPaisa =
    combinedSubtotalPaisa -
    clampedDiscountPaisa +
    input.taxPaisa +
    input.deliveryFeeChargedPaisa +
    input.tipPaisa;

  const sharesSum = breakdowns.reduce((s, b) => s + b.totalPaisa, 0);
  if (combinedSubtotalPaisa > 0 && sharesSum !== grandTotalPaisa) {
    throw new Error(
      `Share allocation invariant violation: sum=${sharesSum} !== grandTotal=${grandTotalPaisa}`,
    );
  }

  return {
    combinedSubtotalPaisa,
    clampedDiscountPaisa,
    grandTotalPaisa,
    breakdowns,
  };
}

// ── Live Server Pricing, Coupon, Campaign & Delivery Evaluation ──

export interface EvaluatedGroupPricing {
  frozenPricing: IGroupFrozenPricing;
  breakdowns: ParticipantShareBreakdown[];
  refreshedItems: IGroupCartItem[];
  quoteSignature: string;
}

export async function evaluateGroupPricing(params: {
  restaurantId: Types.ObjectId;
  hostId: Types.ObjectId;
  participants: IGroupParticipant[];
  items: IGroupCartItem[];
  deliveryAddress: IGroupDeliveryAddress;
  couponCode?: string;
  tipAmount?: number;
  quoteSignature?: string;
  expectedChargedFee?: number;
  paymentMode?: GroupPaymentMode;
}): Promise<EvaluatedGroupPricing> {
  if (params.items.length === 0) {
    throw new ValidationError("Group cart has no items");
  }

  // 1. Re-verify every item's price & availability against MenuItem collection
  const menuItemIds = [...new Set(params.items.map((i) => i.menuItemId.toString()))];
  const menuItems = await MenuItem.find({
    _id: { $in: menuItemIds },
    restaurantId: params.restaurantId,
    deletedAt: null,
  }).lean();
  const menuItemMap = new Map(menuItems.map((m) => [m._id.toString(), m]));

  const refreshedItems: IGroupCartItem[] = [];
  const subtotalByParticipant = new Map<string, number>();

  for (const p of params.participants) {
    subtotalByParticipant.set(p.userId.toString(), 0);
  }

  let combinedSubtotalPaisa = 0;

  for (const item of params.items) {
    const dbItem = menuItemMap.get(item.menuItemId.toString());
    if (!dbItem) {
      throw new ValidationError(`"${item.name}" is no longer available on the menu`);
    }
    if (!dbItem.isAvailable || dbItem.stockStatus === "hidden") {
      throw new ValidationError(`"${dbItem.name}" is currently unavailable`);
    }
    if (dbItem.stockStatus === "out_of_stock") {
      throw new ValidationError(`"${dbItem.name}" is currently out of stock`);
    }

    const dbVariants = dbItem.variants || [];
    const refreshedVariants = (item.variants || []).map((v) => {
      const matched = dbVariants.find((dv: { _id?: Types.ObjectId; name: string; price: number }) =>
        v.optionId
          ? dv._id?.toString() === v.optionId.toString()
          : dv.name.toLowerCase() === v.name.toLowerCase(),
      );
      if (!matched) {
        throw new ValidationError(`Variant "${v.name}" is no longer available for "${dbItem.name}"`);
      }
      return {
        optionId: matched._id,
        name: matched.name,
        pricePaisa: toPaisa(matched.price),
      };
    });

    const dbAddons = dbItem.addons || [];
    const refreshedAddons = (item.addons || []).map((a) => {
      const matched = dbAddons.find((da: { _id?: Types.ObjectId; name: string; price: number }) =>
        a.optionId
          ? da._id?.toString() === a.optionId.toString()
          : da.name.toLowerCase() === a.name.toLowerCase(),
      );
      if (!matched) {
        throw new ValidationError(`Add-on "${a.name}" is no longer available for "${dbItem.name}"`);
      }
      return {
        optionId: matched._id,
        name: matched.name,
        pricePaisa: toPaisa(matched.price),
      };
    });

    const unitPricePaisa = toPaisa(dbItem.price);
    const optionsPaisa =
      refreshedVariants.reduce((s, v) => s + v.pricePaisa, 0) +
      refreshedAddons.reduce((s, a) => s + a.pricePaisa, 0);
    const lineTotalPaisa = (unitPricePaisa + optionsPaisa) * item.quantity;

    combinedSubtotalPaisa += lineTotalPaisa;
    const uid = item.addedByUserId.toString();
    subtotalByParticipant.set(uid, (subtotalByParticipant.get(uid) ?? 0) + lineTotalPaisa);

    refreshedItems.push({
      _id: item._id,
      addedByUserId: item.addedByUserId,
      addedByName: item.addedByName,
      addedByAvatar: item.addedByAvatar,
      menuItemId: item.menuItemId,
      name: dbItem.name,
      image: dbItem.image || item.image,
      unitPricePaisa,
      quantity: item.quantity,
      variants: refreshedVariants,
      addons: refreshedAddons,
      lineTotalPaisa,
      specialInstructions: item.specialInstructions,
      addedAt: item.addedAt,
    });
  }

  const subtotalTaka = fromPaisa(combinedSubtotalPaisa);

  // 2. Coupon validation (same rules as order.controller.ts, counted once for the group)
  let couponDiscountPaisa = 0;
  let appliedCouponId: Types.ObjectId | undefined;
  const normalizedCoupon = params.couponCode?.trim().toUpperCase();

  if (normalizedCoupon) {
    const now = new Date();
    const coupon = await Coupon.findOne({
      code: normalizedCoupon,
      isActive: true,
      validFrom: { $lte: now },
      validTo: { $gte: now },
    });

    if (!coupon) {
      throw new ValidationError("Invalid or expired coupon code");
    }
    if (coupon.usageLimit > 0 && coupon.usedCount >= coupon.usageLimit) {
      throw new ValidationError("Coupon usage limit reached");
    }
    if (
      coupon.perUserLimit > 0 &&
      coupon.usedBy.filter((e) => e.userId.toString() === params.hostId.toString()).length >=
        coupon.perUserLimit
    ) {
      throw new ValidationError("You have already used this coupon");
    }
    if (subtotalTaka < coupon.minOrderAmount) {
      throw new ValidationError(
        `Minimum order amount for coupon ${normalizedCoupon} is ৳${coupon.minOrderAmount}`,
      );
    }
    if (
      coupon.applicableRestaurants.length > 0 &&
      !coupon.applicableRestaurants.some(
        (id) => id.toString() === params.restaurantId.toString(),
      )
    ) {
      throw new ValidationError("Coupon is not valid for this restaurant");
    }

    const rawDiscountTaka =
      coupon.type === CouponType.PERCENTAGE
        ? Math.min((subtotalTaka * coupon.value) / 100, coupon.maxDiscount ?? Infinity)
        : Math.min(coupon.value, subtotalTaka);

    couponDiscountPaisa = Math.min(toPaisa(rawDiscountTaka), combinedSubtotalPaisa);
    appliedCouponId = coupon._id as Types.ObjectId;
  }

  // 3. Auto-apply platform campaigns (exact same eligibility rules as campaign.controller.ts)
  let campaignDiscountPaisa = 0;
  const appliedCampaigns: IFrozenCampaignBreakdown[] = [];
  try {
    const hostProfile = await CustomerProfile.findOne({ userId: params.hostId }).lean();
    const isFirstOrder = !hostProfile || hostProfile.totalOrders === 0;
    const hostTier = hostProfile?.tier || "bronze";
    const now = new Date();

    const campaigns = await Campaign.find({
      isActive: true,
      "schedule.start": { $lte: now },
      "schedule.end": { $gte: now },
    }).lean();

    for (const c of campaigns) {
      if (c.type === "free_delivery") continue; // delivery waivers handled by DeliveryCampaign
      if (c.budget.total > 0 && c.budget.used >= c.budget.total) continue;
      if (
        c.rules.applicableRestaurants.length > 0 &&
        !c.rules.applicableRestaurants.some(
          (id) => id.toString() === params.restaurantId.toString(),
        )
      ) {
        continue;
      }
      if (c.rules.userTiers.length > 0 && !c.rules.userTiers.includes(hostTier)) continue;
      if (c.rules.firstOrderOnly && !isFirstOrder) continue;
      if (subtotalTaka < c.rules.minOrderAmount) continue;
      if (c.rules.maxPerUser > 0) {
        const hostUsed = c.redemptions.filter(
          (r) => r.userId.toString() === params.hostId.toString(),
        ).length;
        if (hostUsed >= c.rules.maxPerUser) continue;
      }
      if (c.rules.maxRedemptions > 0 && c.redemptions.length >= c.rules.maxRedemptions) {
        continue;
      }

      const discTaka =
        c.rules.discountType === "percentage"
          ? Math.min((subtotalTaka * c.rules.discountValue) / 100, c.rules.maxDiscount ?? Infinity)
          : Math.min(c.rules.discountValue, subtotalTaka);

      const discPaisa = toPaisa(discTaka);
      if (discPaisa > 0) {
        campaignDiscountPaisa += discPaisa;
        appliedCampaigns.push({
          campaignId: c._id as Types.ObjectId,
          discountPaisa: discPaisa,
        });
      }
    }
  } catch {
    // Non-blocking, matching order.controller.ts
  }

  const totalDiscountPaisa = Math.min(
    couponDiscountPaisa + campaignDiscountPaisa,
    combinedSubtotalPaisa,
  );
  const itemsSubtotalAfterDiscountTaka = fromPaisa(
    Math.max(0, combinedSubtotalPaisa - totalDiscountPaisa),
  );

  // 4. Server-authoritative delivery quote & DeliveryCampaign waiver
  const destination = {
    latitude: Number(params.deliveryAddress.coordinates.latitude),
    longitude: Number(params.deliveryAddress.coordinates.longitude),
  };

  const quoteResult =
    params.quoteSignature !== undefined || params.expectedChargedFee !== undefined
      ? await deliveryService.verifyQuoteIntegrity({
          destination,
          subOrders: [
            {
              restaurantId: params.restaurantId.toString(),
              itemsSubtotal: itemsSubtotalAfterDiscountTaka,
            },
          ],
          quoteSignature: params.quoteSignature,
          expectedChargedFee: params.expectedChargedFee,
        })
      : await deliveryService.quoteDelivery({
          destination,
          subOrders: [
            {
              restaurantId: params.restaurantId.toString(),
              itemsSubtotal: itemsSubtotalAfterDiscountTaka,
            },
          ],
        });

  const quote = quoteResult.quotes[0];
  if (!quote || !quote.deliverable) {
    throw new ValidationError(
      quote?.reason === "OUT_OF_RANGE"
        ? `Restaurant is outside delivery range (${quote.distanceKm.toFixed(1)} km).`
        : `Restaurant cannot deliver to this address (${quote?.reason || "unavailable"})`,
    );
  }

  const deliveryFeeOriginalPaisa = toPaisa(quote.feeOriginal);
  const deliveryFeeDiscountPaisa = toPaisa(quote.feeDiscount);
  const deliveryFeeChargedPaisa = toPaisa(quote.feeCharged);

  // 5. Tax (5% of subtotal, matching order.controller.ts) and optional tip
  const taxPaisa = Math.round(combinedSubtotalPaisa * GROUP_ORDER.TAX_RATE);
  const tipPaisa = toPaisa(params.tipAmount ?? 0);

  // 6. Compute exact proportional participant breakdowns
  const { grandTotalPaisa, breakdowns } = computeParticipantBreakdowns({
    participants: params.participants.map((p) => ({
      userId: p.userId.toString(),
      name: p.name,
      avatar: p.avatar,
      itemsSubtotalPaisa: subtotalByParticipant.get(p.userId.toString()) ?? 0,
    })),
    totalDiscountPaisa,
    taxPaisa,
    deliveryFeeChargedPaisa,
    tipPaisa,
  });

  const frozenPricing: IGroupFrozenPricing = {
    subtotalPaisa: combinedSubtotalPaisa,
    couponDiscountPaisa,
    campaignDiscountPaisa,
    totalDiscountPaisa,
    taxPaisa,
    deliveryFeeOriginalPaisa,
    deliveryFeeDiscountPaisa,
    deliveryFeeChargedPaisa,
    tipPaisa,
    grandTotalPaisa,
    deliveryDistanceKm: quote.distanceKm,
    deliveryDurationMin: quote.durationMin,
    deliveryRouteProvider: quote.provider,
    deliveryIsEstimate: quote.isEstimate,
    deliveryCampaignSnapshot: quote.campaign
      ? {
          campaignId: quote.campaign.campaignId
            ? new Types.ObjectId(quote.campaign.campaignId)
            : undefined,
          name: quote.campaign.name,
          label: quote.campaign.label,
          waivedAmount: quote.campaign.waivedAmount,
        }
      : undefined,
    appliedCouponId,
    appliedCampaigns,
  };

  return {
    frozenPricing,
    breakdowns,
    refreshedItems,
    quoteSignature: quoteResult.quoteId,
  };
}
