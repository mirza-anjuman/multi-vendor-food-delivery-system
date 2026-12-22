/**
 * Order controller – create, list, detail, cancel, and reorder.
 */
import crypto from "crypto";
import { NextFunction, Request, Response } from "express";
import { Types } from "mongoose";
import Coupon, { CouponType } from "../models/Coupon";
import CustomerProfile from "../models/CustomerProfile";
import DriverProfile from "../models/DriverProfile";
import User from "../models/User";
import { LoyaltyTransactionType } from "../models/LoyaltyTransaction";
import MenuItem from "../models/MenuItem";
import Restaurant from "../models/Restaurant";
import DriverRating from "../models/DriverRating";
import Review from "../models/Review";
import { deliveryService } from "../services/delivery/delivery.service";
import { applyCampaigns } from "./campaign.controller";
import { processReferralReward } from "./referral.controller";
import { NotificationType } from "../models/Notification";
import { createNotification } from "../services/notification.service";
import { domainEvents } from "../services/domain-events/domain-events";
import Order, { OrderStatus, PaymentStatus } from "../models/Order";
import GroupCart from "../models/GroupCart";
import GroupPaymentShare from "../models/GroupPaymentShare";
import { computeParticipantBreakdowns, fromPaisa, toPaisa } from "../services/group-order/group-pricing.service";
import {
  processPendingRefundForOrder,
  refundCancelledOrder,
} from "../services/payment/order-refund.service";
import { validateScheduledOrderPlan } from "../services/order/scheduled-order.service";
import { getCustomerNutritionSummary } from "../services/nutrition/nutrition.service";
import VendorProfile from "../models/VendorProfile";
import { getIO } from "../socket";
import type { AuthRequest } from "../types";
import {
    AuthenticationError,
    NotFoundError,
    ValidationError,
} from "../utils/errors";
import { successResponse } from "../utils/response.util";

/** Generate a unique order number: ORD-XXXXXXXX */
const generateOrderNumber = (): string => {
  const hex = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `ORD-${hex}`;
};

const ACTIVE_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.CONFIRMED,
  OrderStatus.PREPARING,
  OrderStatus.READY,
  OrderStatus.PICKED_UP,
];

type RequestedItemOption = {
  optionId?: string;
  name?: string;
};

type TrustedItemOption = {
  optionId?: Types.ObjectId;
  name: string;
  price: number;
};

const parseStatusFilter = (statusQuery?: string): OrderStatus[] | undefined => {
  if (!statusQuery) return undefined;

  if (statusQuery === "active") {
    return ACTIVE_ORDER_STATUSES;
  }

  const parsed = statusQuery
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  if (parsed.length === 0) return undefined;

  const invalid = parsed.filter(
    (value) => !Object.values(OrderStatus).includes(value as OrderStatus),
  );
  if (invalid.length > 0) {
    throw new ValidationError(`Invalid order status filter: ${invalid.join(", ")}`);
  }

  return parsed as OrderStatus[];
};

const resolveRequestedOptions = (
  requested: RequestedItemOption[],
  available: Array<{ _id?: Types.ObjectId; name: string; price: number }>,
  optionType: "variant" | "addon",
  itemName: string,
): TrustedItemOption[] => {
  return requested.map((option) => {
    const byId =
      option.optionId &&
      available.find((candidate) => candidate._id?.toString() === option.optionId);

    const byName =
      option.name &&
      available.find(
        (candidate) =>
          candidate.name.trim().toLowerCase() === option.name?.trim().toLowerCase(),
      );

    const matched = byId ?? byName;
    if (!matched) {
      const identifier = option.name || option.optionId || "unknown";
      throw new ValidationError(
        `Invalid ${optionType} \"${identifier}\" for menu item \"${itemName}\"`,
      );
    }

    return { optionId: matched._id, name: matched.name, price: matched.price };
  });
};

const resolveLegacyOptionsByName = (
  requested: Array<{ name: string; price: number }> | undefined,
  available: Array<{ _id?: Types.ObjectId; name: string; price: number }>,
): { trusted: TrustedItemOption[]; missing: string[] } => {
  if (!requested || requested.length === 0) {
    return { trusted: [], missing: [] };
  }

  const trusted: TrustedItemOption[] = [];
  const missing: string[] = [];

  for (const option of requested) {
    const match = available.find(
      (candidate) =>
        candidate.name.trim().toLowerCase() === option.name.trim().toLowerCase(),
    );
    if (!match) {
      missing.push(option.name);
      continue;
    }
    trusted.push({ optionId: match._id, name: match.name, price: match.price });
  }

  return { trusted, missing };
};

/**
 * POST /api/orders
 * Place a new order.
 */
export const createOrder = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    if (!authReq.user) throw new AuthenticationError();
    const user = authReq.user;

    const {
      restaurantId,
      items,
      deliveryAddress,
      paymentMethod,
      couponCode,
      specialInstructions,
      tipAmount = 0,
      scheduledFor,
      deliveryProof,
    } = req.body;

    const restaurantObjectId = new Types.ObjectId(restaurantId);

    // Verify menu items and compute totals
    let subtotal = 0;
    const orderItems: Array<{
      menuItemId: Types.ObjectId;
      name: string;
      price: number;
      quantity: number;
      variants: TrustedItemOption[];
      addons: TrustedItemOption[];
      specialInstructions?: string;
      itemTotal: number;
    }> = [];

    for (const item of items) {
      const menuItem = await MenuItem.findOne({
        _id: item.menuItemId,
        restaurantId: restaurantObjectId,
      });
      if (!menuItem) {
        throw new ValidationError(
          `Menu item ${item.menuItemId} is not available for this restaurant`,
        );
      }
      if (!menuItem.isAvailable || menuItem.stockStatus === "hidden") {
        throw new ValidationError(`${menuItem.name} is currently unavailable`);
      }
      if (menuItem.stockStatus === "out_of_stock") {
        throw new ValidationError(`${menuItem.name} is currently out of stock`);
      }

      const quantity = item.quantity;

      const variants = resolveRequestedOptions(
        item.variants || [],
        menuItem.variants,
        "variant",
        menuItem.name,
      );
      const addons = resolveRequestedOptions(
        item.addons || [],
        menuItem.addons,
        "addon",
        menuItem.name,
      );

      const itemPrice =
        menuItem.price +
        variants.reduce((sum, option) => sum + option.price, 0) +
        addons.reduce((sum, option) => sum + option.price, 0);

      const itemTotal = itemPrice * quantity;
      subtotal += itemTotal;

      orderItems.push({
        menuItemId: menuItem._id,
        name: menuItem.name,
        price: menuItem.price,
        quantity,
        variants,
        addons,
        specialInstructions: item.specialInstructions,
        itemTotal,
      });
    }

    // Coupon validation
    let discount = 0;
    let appliedCoupon: Awaited<ReturnType<typeof Coupon.findOne>> = null;

    if (couponCode) {
      const coupon = await Coupon.findOne({
        code: couponCode.toUpperCase(),
        isActive: true,
        validFrom: { $lte: new Date() },
        validTo: { $gte: new Date() },
      });

      if (!coupon) {
        throw new ValidationError("Invalid or expired coupon code");
      }

      if (coupon.usageLimit > 0 && coupon.usedCount >= coupon.usageLimit) {
        throw new ValidationError("Coupon usage limit reached");
      }
      if (
        coupon.perUserLimit > 0 &&
        coupon.usedBy.filter(
          (entry) => entry.userId.toString() === user._id.toString(),
        ).length >= coupon.perUserLimit
      ) {
        throw new ValidationError("You have already used this coupon");
      }
      if (subtotal < coupon.minOrderAmount) {
        throw new ValidationError(
          `Minimum order amount for this coupon is ${coupon.minOrderAmount}`,
        );
      }
      if (
        coupon.applicableRestaurants.length > 0 &&
        !coupon.applicableRestaurants.some((id) => id.toString() === restaurantId)
      ) {
        throw new ValidationError("Coupon is not valid for this restaurant");
      }

      discount =
        coupon.type === CouponType.PERCENTAGE
          ? Math.min((subtotal * coupon.value) / 100, coupon.maxDiscount ?? Infinity)
          : Math.min(coupon.value, subtotal);
      appliedCoupon = coupon;
    }

    // Auto-apply active campaigns
    let campaignDiscount = 0;
    try {
      const profile = await CustomerProfile.findOne({ userId: authReq.user._id });
      const campaignResult = await applyCampaigns(
        authReq.user._id.toString(),
        restaurantId,
        subtotal,
        !profile || profile.totalOrders === 0,
        profile?.tier || "bronze",
      );
      campaignDiscount = campaignResult.discount;
    } catch {
      // Non-blocking
    }
    discount += campaignDiscount;

    const lat =
      deliveryAddress?.coordinates?.latitude ??
      deliveryAddress?.coordinates?.lat ??
      deliveryAddress?.lat;
    const lng =
      deliveryAddress?.coordinates?.longitude ??
      deliveryAddress?.coordinates?.lng ??
      deliveryAddress?.lng;

    if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new ValidationError(
        "Delivery address requires valid coordinates to calculate delivery route and fee",
      );
    }

    const destination = { latitude: Number(lat), longitude: Number(lng) };
    const itemsSubtotalAfterDiscount = Math.max(0, subtotal - discount);

    const quoteResult = await deliveryService.verifyQuoteIntegrity({
      destination,
      subOrders: [
        {
          restaurantId: restaurantId.toString(),
          itemsSubtotal: itemsSubtotalAfterDiscount,
        },
      ],
      quoteSignature: req.body.quoteSignature,
      expectedChargedFee:
        typeof req.body.expectedChargedFee === "number"
          ? req.body.expectedChargedFee
          : undefined,
    });

    const quote = quoteResult.quotes[0];
    if (!quote || !quote.deliverable) {
      throw new ValidationError(
        quote?.reason === "OUT_OF_RANGE"
          ? `Restaurant is outside delivery range (${quote.distanceKm.toFixed(1)} km). Max allowed is 15 km.`
          : `Restaurant cannot deliver to this address (${quote?.reason || "unavailable"})`,
      );
    }

    const deliveryFeeOriginal = quote.feeOriginal;
    const deliveryFeeDiscount = quote.feeDiscount;
    const deliveryFeeCharged = quote.feeCharged;
    const deliveryFee = deliveryFeeCharged;

    const TAX_RATE = 0.05;
    const tax = Math.round(subtotal * TAX_RATE * 100) / 100;
    const total = Math.max(0, subtotal + tax + deliveryFeeCharged - discount + tipAmount);

    let scheduledSlot: { scheduledFor: Date; scheduledReleaseAt: Date } | null = null;
    if (scheduledFor) {
      const restDoc = await Restaurant.findById(restaurantObjectId)
        .select("name isActive approvalStatus isTemporarilyClosed averagePreparationTime operatingHours reservationSettings.closedDates")
        .lean();
      if (!restDoc) throw new NotFoundError("Restaurant not found");
      const plan = await validateScheduledOrderPlan({
        scheduledForInput: scheduledFor,
        restaurants: [
          {
            restaurant: restDoc,
            prepMinutes: restDoc.averagePreparationTime || 20,
            deliveryDurationMin: quote.durationMin || 25,
          },
        ],
      });
      const slot = plan.get(restaurantObjectId.toString());
      if (slot) {
        scheduledSlot = {
          scheduledFor: slot.scheduledFor,
          scheduledReleaseAt: slot.scheduledReleaseAt,
        };
      }
    }

    const order = await Order.create({
      orderNumber: generateOrderNumber(),
      customerId: authReq.user._id,
      restaurantId: restaurantObjectId,
      items: orderItems,
      deliveryAddress: {
        ...deliveryAddress,
        coordinates: {
          latitude: destination.latitude,
          longitude: destination.longitude,
        },
      },
      paymentMethod,
      paymentStatus: PaymentStatus.PENDING,
      subtotal,
      tax,
      deliveryFee,
      deliveryFeeOriginal,
      deliveryFeeDiscount,
      deliveryFeeCharged,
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
      deliveryDistanceKm: quote.distanceKm,
      deliveryDurationMin: quote.durationMin,
      deliveryRouteProvider: quote.provider,
      deliveryIsEstimate: quote.isEstimate,
      deliveryCoordinates: destination,
      discount,
      tipAmount,
      total,
      couponCode: couponCode?.toUpperCase(),
      specialInstructions,
      estimatedDeliveryTime: scheduledSlot
        ? scheduledSlot.scheduledFor
        : new Date(Date.now() + 45 * 60 * 1000),
      scheduledFor: scheduledSlot ? scheduledSlot.scheduledFor : undefined,
      isScheduled: Boolean(scheduledSlot),
      scheduledReleaseAt: scheduledSlot ? scheduledSlot.scheduledReleaseAt : undefined,
      scheduledReleaseStatus: scheduledSlot ? "awaiting_release" : undefined,
      statusHistory: [{ status: OrderStatus.PENDING, timestamp: new Date(), actorId: authReq.user._id, actorRole: authReq.user.role }],
    });

    if (appliedCoupon) {
      appliedCoupon.usedCount += 1;
      appliedCoupon.usedBy.push({ userId: authReq.user._id, usedAt: new Date() });
      await appliedCoupon.save();
    }

    // Update customer stats
    const profile = await CustomerProfile.findOne({
      userId: authReq.user._id,
    });
    if (profile) {
      profile.totalOrders += 1;
      profile.totalSpent += order.total;
      profile.averageOrderValue = profile.totalSpent / profile.totalOrders;
      await profile.save();

      // Log loyalty points earned as an immutable transaction
      const pointsEarned = Math.floor(order.total);
      if (pointsEarned > 0) {
        try {
          await CustomerProfile.addLoyaltyPoints(
            authReq.user._id,
            pointsEarned,
            LoyaltyTransactionType.ORDER_EARNED,
            `Points earned from order ${order.orderNumber}`,
            order._id,
          );
        } catch {
          // Non-blocking — loyalty failure must not break order placement
        }
      }

      // Process referral reward on first order
      if (profile.totalOrders === 1) {
        try {
          await processReferralReward(authReq.user._id.toString());
        } catch {
          // Non-blocking
        }
      }
    }

    // Create notification
    await createNotification({
      userId: authReq.user._id,
      type: NotificationType.ORDER_UPDATE,
      title: "Order Placed!",
      message: `Your order ${order.orderNumber} has been placed successfully.`,
      data: { orderId: order._id },
    });

    // Emit real-time newOrder event to the vendor (deferred until scheduledReleaseAt for scheduled orders)
    if (!order.isScheduled) {
      try {
        const vendorProfile = await VendorProfile.findOne({
          restaurantIds: restaurantObjectId,
        });
        if (vendorProfile) {
          getIO()
            .to(`vendor:${vendorProfile.userId.toString()}`)
            .emit("newOrder", {
              _id: order._id.toString(),
              orderNumber: order.orderNumber,
              customerName: `${authReq.user.firstName} ${authReq.user.lastName}`,
              total: order.total,
              items: order.items.map((i) => ({
                name: i.name,
                quantity: i.quantity,
              })),
              status: order.status,
              createdAt: order.createdAt,
            });

          await createNotification({
            userId: vendorProfile.userId,
            type: NotificationType.ORDER_UPDATE,
            title: "New Order Received",
            message: `Order ${order.orderNumber} · ${order.items.length} item(s) · ৳${order.total.toLocaleString("en-BD")}`,
            data: { orderId: order._id },
          });
        }
      } catch {
        // Non-blocking – socket emission failure must not affect the HTTP response
      }
    }

    // Trigger transactional email pipeline
    domainEvents
      .onOrderPlaced({
        orders: [order],
        customer: authReq.user,
      })
      .catch((err) => {
        // Non-blocking
      });

    successResponse(res, { order }, "Order placed successfully", 201);
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/orders/from-cart
 * Create orders from the authenticated user's server-side cart.
 * Supports multi-restaurant carts – one sub-order per restaurant with individual dynamic delivery fees.
 */
export const createOrderFromCart = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const currentUser = authReq.user;
    if (!currentUser) throw new AuthenticationError();

    const {
      deliveryAddress,
      paymentMethod,
      couponCode,
      specialInstructions,
      tipAmount = 0,
      scheduledFor,
    } = req.body;

    // Validate delivery coordinates
    const lat =
      deliveryAddress?.coordinates?.latitude ??
      deliveryAddress?.coordinates?.lat ??
      deliveryAddress?.lat;
    const lng =
      deliveryAddress?.coordinates?.longitude ??
      deliveryAddress?.coordinates?.lng ??
      deliveryAddress?.lng;

    if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new ValidationError(
        "Delivery address requires valid coordinates to calculate delivery route and fee",
      );
    }
    const destination = { latitude: Number(lat), longitude: Number(lng) };

    // Fetch server cart
    const Cart = (await import("../models/Cart")).default;
    const cart = await Cart.findOne({ userId: currentUser._id });
    if (!cart || cart.items.length === 0) {
      throw new ValidationError("Your cart is empty");
    }

    // Migrate legacy cart items (old single-restaurant schema)
    try {
      const { migrateLegacyCartItems: migrate } = await import("../controllers/cart.controller");
      if (typeof migrate === "function") {
        migrate(cart);
      }
    } catch {
      // Non-blocking – migration is best-effort
    }

    // Group cart items by restaurant
    const restaurantGroups = new Map<string, typeof cart.items>();
    for (const item of cart.items) {
      const restId = item.restaurantId?.toString() || "unknown";
      const group = restaurantGroups.get(restId) || [];
      group.push(item);
      restaurantGroups.set(restId, group);
    }

    if (restaurantGroups.size > 2) {
      throw new ValidationError("Orders can include items from up to 2 restaurants only");
    }

    const TAX_RATE = 0.05;
    let combinedSubtotal = 0;
    const groupData: Array<{
      restaurantId: Types.ObjectId;
      restaurantName: string;
      items: typeof cart.items;
      orderItems: Array<{
        menuItemId: Types.ObjectId;
        name: string;
        price: number;
        quantity: number;
        variants: TrustedItemOption[];
        addons: TrustedItemOption[];
        specialInstructions?: string;
        itemTotal: number;
      }>;
      subtotal: number;
      tax: number;
    }> = [];

    // Validate menu items once and compute subtotal per restaurant
    for (const [restIdStr, items] of restaurantGroups) {
      const restId = new Types.ObjectId(restIdStr);
      const restaurant = await Restaurant.findById(restId).select("name");
      const restaurantName = restaurant?.name || "Restaurant";

      let groupSubtotal = 0;
      const orderItems: Array<{
        menuItemId: Types.ObjectId;
        name: string;
        price: number;
        quantity: number;
        variants: TrustedItemOption[];
        addons: TrustedItemOption[];
        specialInstructions?: string;
        itemTotal: number;
      }> = [];

      for (const item of items) {
        const menuItem = await MenuItem.findOne({
          _id: item.menuItemId,
          restaurantId: restId,
        });
        if (!menuItem) {
          throw new ValidationError(
            `Menu item ${item.menuItemId} is not available for ${restaurantName}`,
          );
        }
        if (!menuItem.isAvailable || menuItem.stockStatus === "hidden") {
          throw new ValidationError(`${menuItem.name} is currently unavailable`);
        }
        if (menuItem.stockStatus === "out_of_stock") {
          throw new ValidationError(`${menuItem.name} is currently out of stock`);
        }

        const quantity = item.quantity;
        const variants = resolveRequestedOptions(
          item.variants || [],
          menuItem.variants,
          "variant",
          menuItem.name,
        );
        const addons = resolveRequestedOptions(
          item.addons || [],
          menuItem.addons,
          "addon",
          menuItem.name,
        );

        const itemPrice =
          menuItem.price +
          variants.reduce((sum, opt) => sum + opt.price, 0) +
          addons.reduce((sum, opt) => sum + opt.price, 0);

        const itemTotal = itemPrice * quantity;
        groupSubtotal += itemTotal;

        orderItems.push({
          menuItemId: menuItem._id,
          name: menuItem.name,
          price: menuItem.price,
          quantity,
          variants,
          addons,
          specialInstructions: item.specialInstructions,
          itemTotal,
        });
      }

      const groupTax = Math.round(groupSubtotal * TAX_RATE * 100) / 100;
      combinedSubtotal += groupSubtotal;
      groupData.push({
        restaurantId: restId,
        restaurantName,
        items,
        orderItems,
        subtotal: groupSubtotal,
        tax: groupTax,
      });
    }

    // Coupon validation across combined subtotal
    let totalDiscount = 0;
    let appliedCoupon: Awaited<ReturnType<typeof Coupon.findOne>> = null;

    if (couponCode) {
      const coupon = await Coupon.findOne({
        code: couponCode.toUpperCase(),
        isActive: true,
        validFrom: { $lte: new Date() },
        validTo: { $gte: new Date() },
      });

      if (!coupon) {
        throw new ValidationError("Invalid or expired coupon code");
      }

      if (coupon.usageLimit > 0 && coupon.usedCount >= coupon.usageLimit) {
        throw new ValidationError("Coupon usage limit reached");
      }
      if (
        coupon.perUserLimit > 0 &&
        coupon.usedBy.filter(
          (entry) => entry.userId.toString() === currentUser._id.toString(),
        ).length >= coupon.perUserLimit
      ) {
        throw new ValidationError("You have already used this coupon");
      }
      if (combinedSubtotal < coupon.minOrderAmount) {
        throw new ValidationError(
          `Minimum order amount for this coupon is ${coupon.minOrderAmount}`,
        );
      }

      totalDiscount =
        coupon.type === CouponType.PERCENTAGE
          ? Math.min((combinedSubtotal * coupon.value) / 100, coupon.maxDiscount ?? Infinity)
          : Math.min(coupon.value, combinedSubtotal);
      appliedCoupon = coupon;
    }

    // Auto-apply active item campaigns
    let campaignDiscount = 0;
    try {
      const profile = await CustomerProfile.findOne({ userId: currentUser._id });
      const campaignResult = await applyCampaigns(
        currentUser._id.toString(),
        "",
        combinedSubtotal,
        !profile || profile.totalOrders === 0,
        profile?.tier || "bronze",
      );
      campaignDiscount = campaignResult.discount;
    } catch {
      // Non-blocking
    }
    totalDiscount += campaignDiscount;

    // Distribute item discount proportionally across restaurant groups
    const groupDiscounts = groupData.map((g) =>
      combinedSubtotal > 0
        ? Math.round((g.subtotal / combinedSubtotal) * totalDiscount * 100) / 100
        : 0,
    );

    // Dynamic delivery fee calculation and quote verification
    const subOrdersQuoteInput = groupData.map((g, idx) => ({
      restaurantId: g.restaurantId.toString(),
      itemsSubtotal: Math.max(0, g.subtotal - groupDiscounts[idx]),
    }));

    const quoteResult = await deliveryService.verifyQuoteIntegrity({
      destination,
      subOrders: subOrdersQuoteInput,
      quoteSignature: req.body.quoteSignature,
      expectedChargedFee:
        typeof req.body.expectedChargedFee === "number"
          ? req.body.expectedChargedFee
          : undefined,
    });

    // Validate scheduled delivery across ALL restaurants in the cart before creating any sub-order
    let scheduledPlan: Awaited<ReturnType<typeof validateScheduledOrderPlan>> | null = null;
    if (scheduledFor) {
      const restDocs = await Restaurant.find({
        _id: { $in: groupData.map((g) => g.restaurantId) },
      })
        .select("name isActive approvalStatus isTemporarilyClosed averagePreparationTime operatingHours reservationSettings.closedDates")
        .lean();
      const restById = new Map(restDocs.map((r) => [r._id.toString(), r]));
      const scheduleInputs = groupData.map((g, idx) => {
        const restDoc = restById.get(g.restaurantId.toString());
        if (!restDoc) {
          throw new NotFoundError(`Restaurant "${g.restaurantName}" not found`);
        }
        const quote =
          quoteResult.quotes.find((q) => q.restaurantId === g.restaurantId.toString()) ||
          quoteResult.quotes[idx];
        return {
          restaurant: restDoc,
          prepMinutes: restDoc.averagePreparationTime || 20,
          deliveryDurationMin: quote?.durationMin || 25,
        };
      });
      scheduledPlan = await validateScheduledOrderPlan({
        scheduledForInput: scheduledFor,
        restaurants: scheduleInputs,
      });
    }

    // Generate a common group order ID so sub-orders are linked
    const groupOrderId = new Types.ObjectId();
    const createdOrders: Array<any> = [];

    for (let i = 0; i < groupData.length; i++) {
      const g = groupData[i];
      const discount = groupDiscounts[i];
      const quote =
        quoteResult.quotes.find((q) => q.restaurantId === g.restaurantId.toString()) ||
        quoteResult.quotes[i];

      if (!quote || !quote.deliverable) {
        throw new ValidationError(
          quote?.reason === "OUT_OF_RANGE"
            ? `Restaurant "${quote?.restaurantName || g.restaurantName}" is too far for delivery (${quote?.distanceKm.toFixed(1)} km). Max allowed is 15 km.`
            : `Restaurant "${g.restaurantName}" cannot deliver to this address`,
        );
      }

      // Attach tip only to the first sub-order to prevent duplicate billing
      const subOrderTip = i === 0 ? tipAmount : 0;
      const subOrderTotal = Math.max(
        0,
        g.subtotal + g.tax + quote.feeCharged - discount + subOrderTip,
      );
      const subSlot = scheduledPlan?.get(g.restaurantId.toString());

      const order = await Order.create({
        orderNumber: generateOrderNumber(),
        customerId: currentUser._id,
        restaurantId: g.restaurantId,
        groupOrderId,
        items: g.orderItems,
        deliveryAddress: {
          ...deliveryAddress,
          coordinates: {
            latitude: destination.latitude,
            longitude: destination.longitude,
          },
        },
        paymentMethod,
        paymentStatus: PaymentStatus.PENDING,
        subtotal: g.subtotal,
        tax: g.tax,
        deliveryFee: quote.feeCharged,
        deliveryFeeOriginal: quote.feeOriginal,
        deliveryFeeDiscount: quote.feeDiscount,
        deliveryFeeCharged: quote.feeCharged,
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
        deliveryDistanceKm: quote.distanceKm,
        deliveryDurationMin: quote.durationMin,
        deliveryRouteProvider: quote.provider,
        deliveryIsEstimate: quote.isEstimate,
        deliveryCoordinates: destination,
        discount,
        tipAmount: subOrderTip,
        total: subOrderTotal,
        couponCode: couponCode?.toUpperCase(),
        specialInstructions,
        estimatedDeliveryTime: subSlot
          ? subSlot.scheduledFor
          : new Date(Date.now() + 45 * 60 * 1000),
        scheduledFor: subSlot ? subSlot.scheduledFor : undefined,
        isScheduled: Boolean(subSlot),
        scheduledReleaseAt: subSlot ? subSlot.scheduledReleaseAt : undefined,
        scheduledReleaseStatus: subSlot ? "awaiting_release" : undefined,
        statusHistory: [
          {
            status: OrderStatus.PENDING,
            timestamp: new Date(),
            actorId: currentUser._id,
            actorRole: currentUser.role,
          },
        ],
      });

      createdOrders.push(order);
    }

    // Clear cart after all sub-orders created
    await Cart.deleteOne({ userId: currentUser._id });

    if (appliedCoupon) {
      appliedCoupon.usedCount += 1;
      appliedCoupon.usedBy.push({ userId: currentUser._id, usedAt: new Date() });
      await appliedCoupon.save();
    }

    // Update customer stats (once per group order)
    const profile = await CustomerProfile.findOne({
      userId: currentUser._id,
    });
    if (profile) {
      const groupTotal = createdOrders.reduce((s, o) => s + o.total, 0);
      profile.totalOrders += 1;
      profile.totalSpent += groupTotal;
      profile.averageOrderValue = profile.totalSpent / profile.totalOrders;
      await profile.save();

      const pointsEarned = Math.floor(groupTotal);
      if (pointsEarned > 0) {
        try {
          const LoyaltyTransactionTypeModule = await import("../models/LoyaltyTransaction");
          await CustomerProfile.addLoyaltyPoints(
            currentUser._id,
            pointsEarned,
            LoyaltyTransactionTypeModule.LoyaltyTransactionType.ORDER_EARNED,
            `Points earned from group order ${createdOrders[0].orderNumber}`,
            groupOrderId,
          );
        } catch {
          // Non-blocking
        }
      }

      if (profile.totalOrders === 1) {
        try {
          await processReferralReward(currentUser._id.toString());
        } catch {
          // Non-blocking
        }
      }
    }

    // Create notification
    const firstOrder = createdOrders[0];
    await createNotification({
      userId: currentUser._id,
      type: NotificationType.ORDER_UPDATE,
      title: "Order Placed!",
      message: `Your order${createdOrders.length > 1 ? "s" : ""} ${createdOrders.map((o) => o.orderNumber).join(", ")} ${createdOrders.length > 1 ? "have" : "has"} been placed successfully.`,
      data: { orderId: firstOrder._id, groupOrderId },
    });

    // Emit real-time newOrder events to each vendor (deferred until scheduledReleaseAt for scheduled orders)
    for (const order of createdOrders) {
      if (order.isScheduled) continue;
      try {
        const VendorProfile = (await import("../models/VendorProfile")).default;
        const vendorProfile = await VendorProfile.findOne({
          restaurantIds: order.restaurantId,
        });
        if (vendorProfile) {
          getIO()
            .to(`vendor:${vendorProfile.userId.toString()}`)
            .emit("newOrder", {
              _id: order._id.toString(),
              orderNumber: order.orderNumber,
              customerName: `${currentUser.firstName} ${currentUser.lastName}`,
              total: order.total,
              items: order.items.map((i: any) => ({
                name: i.name,
                quantity: i.quantity,
              })),
              status: order.status,
              createdAt: order.createdAt,
            });
        }
      } catch {
        // Non-blocking
      }
    }

    // Trigger transactional email pipeline (1 consolidated email for the customer, vendor alerts per sub-order)
    domainEvents
      .onOrderPlaced({
        orders: createdOrders,
        customer: currentUser,
        groupOrderId,
      })
      .catch((err) => {
        // Non-blocking
      });

    successResponse(
      res,
      { orders: createdOrders, groupOrderId },
      "Order placed successfully",
      201,
    );
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/orders
 * List orders for the authenticated customer.
 */
export const getOrders = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    if (!authReq.user) throw new AuthenticationError();

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(
      50,
      Math.max(1, parseInt(req.query.limit as string) || 10),
    );
    const statusQuery = req.query.status as string | undefined;
    const statuses = parseStatusFilter(statusQuery);

    const filter: Record<string, unknown> = {
      $or: [
        { customerId: authReq.user._id },
        { participantIds: authReq.user._id },
      ],
    };
    if (statuses && statuses.length > 0) {
      filter.status =
        statuses.length === 1 ? statuses[0] : { $in: statuses };
    }

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .populate("restaurantId", "name images.logo")
        .sort("-createdAt")
        .skip((page - 1) * limit)
        .limit(limit),
      Order.countDocuments(filter),
    ]);

    // Redact host's full street/apartment/coordinates & payment txn from list items for non-host participants
    const viewerId = authReq.user._id.toString();
    const safeOrders = orders.map((ord) => {
      const obj = ord.toObject();
      if (obj.groupCartId && obj.customerId.toString() !== viewerId) {
        return {
          ...obj,
          deliveryAddress: {
            area: obj.deliveryAddress.area,
            district: obj.deliveryAddress.district,
          },
          deliveryCoordinates: undefined,
          transactionId: undefined,
          isGroupHost: false,
        };
      }
      return {
        ...obj,
        ...(obj.groupCartId ? { isGroupHost: true } : {}),
      };
    });

    successResponse(res, {
      orders: safeOrders,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/orders/:orderId
 * Get order details.
 */
export const getOrderById = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    if (!authReq.user) throw new AuthenticationError();

    const { orderId } = req.params;

    const viewerId = authReq.user._id.toString();
    const [order, existingReview, existingDriverRating] = await Promise.all([
      Order.findOne({
        _id: orderId,
        $or: [
          { customerId: authReq.user._id },
          { participantIds: authReq.user._id },
        ],
      }).populate("restaurantId", "name images.logo contactInfo address location"),
      Review.findOne({ orderId, customerId: authReq.user._id }),
      DriverRating.findOne({ orderId, customerId: authReq.user._id }),
    ]);

    if (!order) throw new NotFoundError("Order not found");

    const isGroupOrder = Boolean(order.groupCartId);
    const isOrderHost = order.customerId.toString() === viewerId;

    // Surface the assigned rider (name/phone + vehicle/rating) for the live
    // tracking card (host only gets driver phone; non-host gets rider name/vehicle/rating)
    let driver = null;
    let driverProfile = null;
    if (order.driverId) {
      [driver, driverProfile] = await Promise.all([
        User.findById(order.driverId).select(
          isOrderHost ? "firstName lastName phoneNumber" : "firstName lastName",
        ),
        DriverProfile.findOne({ userId: order.driverId }).select(
          "vehicleType vehicleNumber rating currentLocation",
        ),
      ]);
    }

    let groupOrderView: Record<string, unknown> | undefined;
    let responseOrder: Record<string, unknown> = order.toObject() as unknown as Record<string, unknown>;

    if (isGroupOrder && order.groupCartId) {
      const [groupCart, shares] = await Promise.all([
        GroupCart.findById(order.groupCartId).lean(),
        GroupPaymentShare.find({ groupCartId: order.groupCartId }).sort({ createdAt: 1 }).lean(),
      ]);

      // Build itemized per-person receipt breakdowns (exact paisa)
      const subtotalsByUser = new Map<string, number>();
      for (const it of order.items) {
        const uid = it.addedBy?.userId?.toString() || order.customerId.toString();
        subtotalsByUser.set(uid, (subtotalsByUser.get(uid) ?? 0) + toPaisa(it.itemTotal));
      }
      const participantsList = (order.groupParticipants || []).map((p) => ({
        userId: p.userId.toString(),
        name: p.name,
        avatar: p.avatar,
        itemsSubtotalPaisa: subtotalsByUser.get(p.userId.toString()) ?? 0,
      }));
      const computed = computeParticipantBreakdowns({
        participants: participantsList,
        totalDiscountPaisa: toPaisa(order.discount || 0),
        taxPaisa: toPaisa(order.tax || 0),
        deliveryFeeChargedPaisa: toPaisa(order.deliveryFeeCharged ?? order.deliveryFee ?? 0),
        tipPaisa: toPaisa(order.tipAmount || 0),
      });

      const myShareDoc = shares.find(
        (s) => s.participantUserId.toString() === viewerId,
      );
      const myBreakdown = computed.breakdowns.find(
        (b) => b.participantUserId === viewerId,
      );

      if (isOrderHost) {
        groupOrderView = {
          isHost: true,
          inviteCode: order.groupInviteCode || groupCart?.inviteCode,
          paymentMode: order.groupPaymentMode || groupCart?.paymentMode,
          participantBreakdowns: computed.breakdowns.map((b) => ({
            ...b,
            itemsSubtotal: fromPaisa(b.itemsSubtotalPaisa),
            discount: fromPaisa(b.discountPaisa),
            tax: fromPaisa(b.taxPaisa),
            deliveryFee: fromPaisa(b.deliveryFeePaisa),
            tip: fromPaisa(b.tipPaisa),
            total: fromPaisa(b.totalPaisa),
          })),
          // Host sees share payment statuses; only own or host-paid shares include paymentMethod/transactionId
          shares: shares.map((s) => {
            const paidByHost =
              s.participantUserId.toString() === viewerId ||
              s.paidByUserId?.toString() === viewerId;
            return {
              _id: s._id.toString(),
              participantUserId: s.participantUserId.toString(),
              participantName: s.participantName,
              participantAvatar: s.participantAvatar,
              itemsSubtotal: fromPaisa(s.itemsSubtotalPaisa),
              discount: fromPaisa(s.discountPaisa),
              tax: fromPaisa(s.taxPaisa),
              deliveryFee: fromPaisa(s.deliveryFeePaisa),
              tip: fromPaisa(s.tipPaisa),
              total: fromPaisa(s.totalPaisa),
              status: s.status,
              paidByName: s.paidByName,
              paidAt: s.paidAt,
              refundedAt: s.refundedAt,
              paymentMethod: paidByHost ? s.paymentMethod : undefined,
              transactionId: paidByHost ? s.transactionId : undefined,
            };
          }),
        };
      } else {
        // Non-host participant: STRICT PRIVACY REDACTION
        // Strip host's full street, apartment, coordinates, and other participants' payment details
        responseOrder = {
          ...responseOrder,
          deliveryAddress: {
            area: order.deliveryAddress.area,
            district: order.deliveryAddress.district,
          },
          deliveryCoordinates: undefined,
          transactionId: undefined,
          paymentMethod: myShareDoc?.paymentMethod || (order.groupPaymentMode === "host_pays" ? "host_paid" : "split_bill"),
        };

        groupOrderView = {
          isHost: false,
          inviteCode: order.groupInviteCode || groupCart?.inviteCode,
          paymentMode: order.groupPaymentMode || groupCart?.paymentMode,
          myItems: order.items.filter(
            (i) => i.addedBy?.userId?.toString() === viewerId,
          ),
          myReceipt: myShareDoc
            ? {
                itemsSubtotal: fromPaisa(myShareDoc.itemsSubtotalPaisa),
                discount: fromPaisa(myShareDoc.discountPaisa),
                tax: fromPaisa(myShareDoc.taxPaisa),
                deliveryFee: fromPaisa(myShareDoc.deliveryFeePaisa),
                tip: fromPaisa(myShareDoc.tipPaisa),
                total: fromPaisa(myShareDoc.totalPaisa),
                status: myShareDoc.status,
                paidByName: myShareDoc.paidByName,
                paidAt: myShareDoc.paidAt,
                refundedAt: myShareDoc.refundedAt,
                paymentMethod: myShareDoc.paymentMethod,
                transactionId: myShareDoc.transactionId,
              }
            : myBreakdown
              ? {
                  itemsSubtotal: fromPaisa(myBreakdown.itemsSubtotalPaisa),
                  discount: fromPaisa(myBreakdown.discountPaisa),
                  tax: fromPaisa(myBreakdown.taxPaisa),
                  deliveryFee: fromPaisa(myBreakdown.deliveryFeePaisa),
                  tip: fromPaisa(myBreakdown.tipPaisa),
                  total: fromPaisa(myBreakdown.totalPaisa),
                  status: order.groupPaymentMode === "host_pays" ? "covered_by_host" : "waived",
                }
              : null,
        };
      }
    }

    successResponse(res, {
      order: responseOrder,
      review: isOrderHost ? existingReview : null,
      driverRating: isOrderHost ? existingDriverRating : null,
      driver,
      driverProfile,
      ...(groupOrderView ? { groupOrderView } : {}),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/orders/:orderId/cancel
 * Cancel an order (only when pending/confirmed).
 */
export const cancelOrder = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    if (!authReq.user) throw new AuthenticationError();

    const { orderId } = req.params;
    const { reason } = req.body;
    const cancelReason = reason || "Cancelled by customer";

    const cancellableStatuses = [OrderStatus.PENDING, OrderStatus.CONFIRMED];
    const existingPre = await Order.findOne({
      _id: orderId,
      customerId: authReq.user._id,
    }).select("status paymentStatus isScheduled scheduledReleaseStatus");
    if (!existingPre) throw new NotFoundError("Order not found");
    if (!cancellableStatuses.includes(existingPre.status)) {
      throw new ValidationError("Order cannot be cancelled at this stage");
    }

    const needsRefund = existingPre.paymentStatus === PaymentStatus.PAID;
    const cancelSet: Record<string, unknown> = {
      status: OrderStatus.CANCELLED,
      cancelReason,
      ...(existingPre.isScheduled && existingPre.scheduledReleaseStatus === "awaiting_release"
        ? { scheduledReleaseStatus: "cancelled_before_release" }
        : {}),
      ...(needsRefund
        ? { refundPending: true, refundPendingReason: cancelReason }
        : {}),
    };

    const order = await Order.findOneAndUpdate(
      {
        _id: orderId,
        customerId: authReq.user._id,
        status: { $in: cancellableStatuses },
      },
      {
        $set: cancelSet,
        $push: {
          statusHistory: {
            status: OrderStatus.CANCELLED,
            timestamp: new Date(),
            actorId: authReq.user._id,
            actorRole: authReq.user.role,
            note: reason,
          },
        },
      },
      { new: true },
    );

    if (!order) {
      throw new ValidationError("Order cannot be cancelled at this stage");
    }

    // Refund paid order (persists refundPending for worker retry on transient failure, never double-refunds)
    const refundRes = needsRefund
      ? await processPendingRefundForOrder(order._id, cancelReason)
      : await refundCancelledOrder(order, cancelReason);
    if (refundRes.refunded) {
      order.paymentStatus = PaymentStatus.REFUNDED;
    }

    const recipientIds = order.participantIds?.length
      ? order.participantIds
      : [authReq.user._id];
    const refundNote = refundRes.refunded
      ? order.groupCartId
        ? " Any paid shares have been refunded."
        : ` Your payment of ৳${refundRes.refundedAmount.toFixed(2)} has been refunded.`
      : "";
    await Promise.all(
      recipientIds.map((uid) =>
        createNotification({
          userId: uid,
          type: NotificationType.ORDER_UPDATE,
          title: "Order Cancelled",
          message: `Order ${order.orderNumber} has been cancelled.${refundNote}`,
          data: { orderId: order._id },
        }).catch(() => {}),
      ),
    );

    domainEvents
      .onOrderCancelled(order, "customer", cancelReason)
      .catch(() => {
        // Non-blocking
      });

    if (refundRes.refunded && refundRes.refundedAmount > 0) {
      domainEvents
        .onOrderRefundIssued(order, refundRes.refundedAmount, cancelReason)
        .catch(() => {
          // Non-blocking
        });
    }

    successResponse(res, { order, refund: refundRes }, "Order cancelled");
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/orders/:orderId/reorder
 * Reorder – copies items into a response for the frontend to put in cart.
 */
export const reorder = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    if (!authReq.user) throw new AuthenticationError();

    const { orderId } = req.params;

    const order = await Order.findOne({
      _id: orderId,
      customerId: authReq.user._id,
    });
    if (!order) throw new NotFoundError("Order not found");

    // Check each item is still available
    const cartItems: Array<{
      menuItemId: string;
      name: string;
      price: number;
      image?: string;
      quantity: number;
      variants: TrustedItemOption[];
      addons: TrustedItemOption[];
      isAvailable: boolean;
      unavailableReason?: string;
    }> = [];

    let hasUnavailableItems = false;

    for (const item of order.items) {
      const menuItem = await MenuItem.findOne({
        _id: item.menuItemId,
        restaurantId: order.restaurantId,
      });

      if (!menuItem) {
        hasUnavailableItems = true;
        cartItems.push({
          menuItemId: item.menuItemId.toString(),
          name: item.name,
          price: item.price,
          quantity: item.quantity,
          variants: item.variants || [],
          addons: item.addons || [],
          isAvailable: false,
          unavailableReason: "This menu item is no longer available",
        });
        continue;
      }

      const resolvedVariants = resolveLegacyOptionsByName(
        item.variants,
        menuItem.variants,
      );
      const resolvedAddons = resolveLegacyOptionsByName(item.addons, menuItem.addons);

      const missingOptions = [
        ...resolvedVariants.missing,
        ...resolvedAddons.missing,
      ];
      const isAvailable = menuItem.isAvailable && missingOptions.length === 0 && menuItem.stockStatus !== "hidden";

      if (!isAvailable) {
        hasUnavailableItems = true;
      }

      const trustedUnitPrice =
        menuItem.price +
        resolvedVariants.trusted.reduce((sum, option) => sum + option.price, 0) +
        resolvedAddons.trusted.reduce((sum, option) => sum + option.price, 0);

      const unavailableReason = menuItem.stockStatus === "out_of_stock"
        ? `${menuItem.name} is currently out of stock`
        : !menuItem.isAvailable || menuItem.stockStatus === "hidden"
          ? `${menuItem.name} is currently unavailable`
          : missingOptions.length > 0
            ? `Some previously selected options are no longer available: ${missingOptions.join(", ")}`
            : undefined;

      cartItems.push({
        menuItemId: item.menuItemId.toString(),
        name: menuItem.name,
        price: trustedUnitPrice,
        image: menuItem.image,
        quantity: item.quantity,
        variants:
          resolvedVariants.trusted.length > 0
            ? resolvedVariants.trusted
            : item.variants || [],
        addons:
          resolvedAddons.trusted.length > 0 ? resolvedAddons.trusted : item.addons || [],
        isAvailable,
        unavailableReason,
      });
    }

    successResponse(res, {
      restaurantId: order.restaurantId.toString(),
      items: cartItems,
      hasUnavailableItems,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/orders/nutrition-summary?days=30
 * Aggregated nutrition summary over the customer's recent delivered orders.
 */
export const getOrderNutritionSummary = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    if (!authReq.user) throw new AuthenticationError();

    const rawDays = parseInt(String(req.query.days || "30"), 10);
    const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(rawDays, 365)) : 30;

    const summary = await getCustomerNutritionSummary(authReq.user._id, days);
    successResponse(res, { summary });
  } catch (error) {
    next(error);
  }
};
