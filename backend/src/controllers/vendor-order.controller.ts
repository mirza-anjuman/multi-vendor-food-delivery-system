/**
 * Vendor order controller – view and manage orders for vendor's restaurants.
 */
import { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import { NotificationType } from "../models/Notification";
import { createNotification } from "../services/notification.service";
import { domainEvents } from "../services/domain-events/domain-events";
import Order, { OrderStatus, PaymentStatus } from "../models/Order";
import { processPendingRefundForOrder } from "../services/payment/order-refund.service";
import VendorProfile from "../models/VendorProfile";
import { getIO } from "../socket";
import type { AuthRequest } from "../types";
import {
    AuthenticationError,
    AuthorizationError,
    NotFoundError,
    ValidationError,
} from "../utils/errors";
import { successResponse } from "../utils/response.util";
import type { UpdateOrderStatusInput } from "../validations/vendor.validation";

// ────────────────────────────────────────────────────────────────
// Valid status transitions for vendors
// ────────────────────────────────────────────────────────────────

const VENDOR_STATUS_TRANSITIONS: Record<string, string[]> = {
  [OrderStatus.PENDING]: [OrderStatus.CONFIRMED, OrderStatus.CANCELLED],
  [OrderStatus.CONFIRMED]: [OrderStatus.PREPARING, OrderStatus.CANCELLED],
  [OrderStatus.PREPARING]: [OrderStatus.READY, OrderStatus.CANCELLED],
  [OrderStatus.READY]: [OrderStatus.CANCELLED],
};

const STATUS_LABELS: Record<string, string> = {
  [OrderStatus.CONFIRMED]: "Confirmed",
  [OrderStatus.PREPARING]: "Being Prepared",
  [OrderStatus.READY]: "Ready for Pickup",
  [OrderStatus.PICKED_UP]: "Picked Up",
  [OrderStatus.DELIVERED]: "Delivered",
  [OrderStatus.CANCELLED]: "Cancelled by Restaurant",
};

// ────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────

/** Get the vendor profile and their restaurant IDs. */
const getVendorRestaurantIds = async (req: Request) => {
  const authReq = req as AuthRequest;
  if (!authReq.user) throw new AuthenticationError();
  const user = authReq.user;

  const profile = await VendorProfile.findOne({ userId: user._id });
  if (!profile) throw new NotFoundError("Vendor profile not found");

  return { authReq, user, profile, restaurantIds: profile.restaurantIds };
};

// ────────────────────────────────────────────────────────────────
// Controllers
// ────────────────────────────────────────────────────────────────

/**
 * GET /api/vendor/orders
 * List orders for the vendor's restaurants with advanced filtering.
 */
export const getVendorOrders = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { restaurantIds } = await getVendorRestaurantIds(req);

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(
      50,
      Math.max(1, parseInt(req.query.limit as string) || 10),
    );
    const status = req.query.status as string | undefined;
    const dateFrom = req.query.dateFrom as string | undefined;
    const dateTo = req.query.dateTo as string | undefined;
    const search = req.query.search as string | undefined;
    const restaurantId = req.query.restaurantId as string | undefined;
    const sortBy = (req.query.sortBy as string) || "-createdAt";

    // Build filter and enforce restaurant ownership
    let matchRestaurants = restaurantIds;
    if (restaurantId) {
      if (!mongoose.Types.ObjectId.isValid(restaurantId)) {
        throw new ValidationError("Invalid restaurant ID format");
      }
      const isOwned = restaurantIds.some(
        (id) => id.toString() === restaurantId,
      );
      if (!isOwned) {
        throw new AuthorizationError(
          "You do not have permission to view orders for this restaurant",
        );
      }
      matchRestaurants = [new mongoose.Types.ObjectId(restaurantId)];
    }

    const filter: Record<string, unknown> = {
      restaurantId: { $in: matchRestaurants },
    };

    if (status && Object.values(OrderStatus).includes(status as OrderStatus)) {
      filter.status = status;
    } else if (status && status.includes(",")) {
      const statuses = status.split(",").filter((s) => Object.values(OrderStatus).includes(s as OrderStatus));
      if (statuses.length > 0) {
        filter.status = { $in: statuses };
      }
    }

    if (dateFrom || dateTo) {
      const dateFilter: Record<string, Date> = {};
      if (dateFrom) dateFilter.$gte = new Date(dateFrom);
      if (dateTo) {
        const end = new Date(dateTo);
        end.setHours(23, 59, 59, 999);
        dateFilter.$lte = end;
      }
      filter.createdAt = dateFilter;
    }

    if (search) {
      filter.orderNumber = { $regex: search, $options: "i" };
    }

    // Parse sort
    const sortMap: Record<string, Record<string, 1 | -1>> = {
      "-createdAt": { createdAt: -1 },
      createdAt: { createdAt: 1 },
      "-total": { total: -1 },
      total: { total: 1 },
    };
    const sortObj = sortMap[sortBy] || { createdAt: -1 };

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .populate("customerId", "firstName lastName phoneNumber")
        .populate("restaurantId", "name images.logo")
        .sort(sortObj)
        .skip((page - 1) * limit)
        .limit(limit),
      Order.countDocuments(filter),
    ]);

    successResponse(res, {
      orders,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/vendor/orders/:orderId
 * Get order details (must belong to vendor's restaurant).
 */
export const getVendorOrderById = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { restaurantIds } = await getVendorRestaurantIds(req);
    const { orderId } = req.params;

    const order = await Order.findOne({
      _id: orderId,
      restaurantId: { $in: restaurantIds },
    })
      .populate("customerId", "firstName lastName phoneNumber email")
      .populate("restaurantId", "name images.logo contactInfo");

    if (!order) throw new NotFoundError("Order not found");

    successResponse(res, { order });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/vendor/orders/:orderId/status
 * Update order status (vendor can confirm, prepare, mark ready, or cancel).
 */
export const updateVendorOrderStatus = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { user, restaurantIds } = await getVendorRestaurantIds(req);
    const { orderId } = req.params;
    const { status: newStatus, note } = req.body as UpdateOrderStatusInput;

    let order: Awaited<ReturnType<typeof Order.findOne>>;
    let previousStatus: OrderStatus;

    if (newStatus === OrderStatus.CANCELLED) {
      const cancelReason = note || "Cancelled by restaurant";
      const existing = await Order.findOne({
        _id: orderId,
        restaurantId: { $in: restaurantIds },
      }).select("status paymentStatus isScheduled scheduledReleaseStatus");
      if (!existing) throw new NotFoundError("Order not found");

      const allowedTransitions = VENDOR_STATUS_TRANSITIONS[existing.status];
      if (!allowedTransitions || !allowedTransitions.includes(newStatus)) {
        throw new ValidationError(
          `Cannot transition from "${existing.status}" to "${newStatus}"`,
        );
      }

      previousStatus = existing.status;
      const needsRefund = existing.paymentStatus === PaymentStatus.PAID;
      order = await Order.findOneAndUpdate(
        {
          _id: orderId,
          restaurantId: { $in: restaurantIds },
          status: existing.status,
        },
        {
          $set: {
            status: OrderStatus.CANCELLED,
            cancelReason,
            ...(existing.isScheduled && existing.scheduledReleaseStatus === "awaiting_release"
              ? { scheduledReleaseStatus: "cancelled_before_release" }
              : {}),
            ...(needsRefund
              ? { refundPending: true, refundPendingReason: cancelReason }
              : {}),
          },
          $push: {
            statusHistory: {
              status: OrderStatus.CANCELLED,
              timestamp: new Date(),
              actorId: user._id,
              actorRole: user.role,
              note,
            },
          },
        },
        { new: true },
      );

      if (!order) {
        throw new ValidationError("Order status changed concurrently; please refresh");
      }

      if (needsRefund) {
        const refundRes = await processPendingRefundForOrder(order._id, cancelReason);
        if (refundRes.refunded) {
          order.paymentStatus = PaymentStatus.REFUNDED;
        }
        if (refundRes.refunded && refundRes.refundedAmount > 0) {
          domainEvents
            .onOrderRefundIssued(order, refundRes.refundedAmount, cancelReason)
            .catch(() => {});
        }
      }
    } else {
      order = await Order.findOne({
        _id: orderId,
        restaurantId: { $in: restaurantIds },
      });

      if (!order) throw new NotFoundError("Order not found");

      // Prevent starting preparation on a scheduled order before its kitchen release time
      if (
        order.isScheduled &&
        order.scheduledReleaseStatus === "awaiting_release" &&
        (newStatus === OrderStatus.PREPARING || newStatus === OrderStatus.READY)
      ) {
        throw new ValidationError(
          "Scheduled order cannot be moved to preparing before its scheduled kitchen release time",
        );
      }

      // Validate status transition
      const allowedTransitions = VENDOR_STATUS_TRANSITIONS[order.status];
      if (!allowedTransitions || !allowedTransitions.includes(newStatus)) {
        throw new ValidationError(
          `Cannot transition from "${order.status}" to "${newStatus}"`,
        );
      }

      previousStatus = order.status; // capture before mutation

      // Apply status change
      order.status = newStatus as OrderStatus;
      order.statusHistory.push({
        status: newStatus as OrderStatus,
        timestamp: new Date(),
        actorId: user._id,
        actorRole: user.role,
        note,
      });

      if (newStatus === OrderStatus.CONFIRMED && !order.vendorAcceptedAt) {
        order.vendorAcceptedAt = new Date();
      }

      await order.save();
    }

    // Notify the customer (and all group participants if group order) via DB notification
    const statusLabel = STATUS_LABELS[newStatus] || newStatus;
    const recipientIds = order.participantIds?.length
      ? order.participantIds
      : [order.customerId];
    await Promise.all(
      recipientIds.map((uid) =>
        createNotification({
          userId: uid,
          type: NotificationType.ORDER_UPDATE,
          title: `Order ${statusLabel}`,
          message: `Your order ${order.orderNumber} is now ${statusLabel.toLowerCase()}.`,
          data: { orderId: order._id, status: newStatus },
        }).catch(() => {}),
      ),
    );

    // Emit real-time orderStatusUpdate event to the customer, all group participants, and order room
    try {
      const payload = {
        _id: order._id.toString(),
        orderNumber: order.orderNumber,
        newStatus,
        previousStatus,
        updatedAt: order.updatedAt,
      };
      const io = getIO();
      for (const uid of recipientIds) {
        io.to(`user:${uid.toString()}`).emit("orderStatusUpdate", payload);
      }
      io.to(`order:${order._id.toString()}`).emit("orderStatusUpdate", payload);
    } catch {
      // Non-blocking – socket emission failure must not affect the HTTP response
    }

    // Trigger transactional email milestones
    if (newStatus === OrderStatus.CANCELLED) {
      domainEvents
        .onOrderCancelled(order, "vendor", note || "Cancelled by restaurant")
        .catch(() => {
          // Non-blocking
        });
    }

    successResponse(res, { order }, `Order status updated to ${newStatus}`);
  } catch (error) {
    next(error);
  }
};
