/**
 * Admin Orders Controller — full order management, refunds, status overrides.
 * Every mutation writes to AuditLog.
 */
import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import DriverProfile from '../models/DriverProfile';
import Order, { OrderStatus, PaymentStatus } from '../models/Order';
import GroupPaymentShare from '../models/GroupPaymentShare';
import { refundPlacedGroupOrder } from '../services/group-order/group-cart.service';
import {
  processPendingRefundForOrder,
  refundSingleTransactionOnce,
} from '../services/payment/order-refund.service';
import { fromPaisa } from '../services/group-order/group-pricing.service';
import User from '../models/User';
import { getIO } from '../socket';
import type { AuthRequest } from '../types';
import { createAuditLog } from '../utils/audit.util';
import { AuthenticationError, NotFoundError, ValidationError } from '../utils/errors';
import { successResponse } from '../utils/response.util';
import { reverseOrderEarnings } from '../utils/vendor-stats.util';
import { domainEvents } from '../services/domain-events/domain-events';

const buildPagination = (page: number, limit: number, total: number) => ({
  page,
  limit,
  total,
  pages: Math.ceil(total / limit),
});

const VALID_STATUSES = ['pending', 'confirmed', 'preparing', 'ready', 'picked_up', 'delivered', 'cancelled'];

/** GET /api/admin/orders */
export const listOrders = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, parseInt(req.query.limit as string) || 20);
    const skip = (page - 1) * limit;

    const filter: Record<string, unknown> = {};

    if (req.query.search) {
      filter.$or = [{ orderNumber: { $regex: req.query.search, $options: 'i' } }];
    }
    if (req.query.status) filter.status = req.query.status;
    if (req.query.paymentStatus) filter.paymentStatus = req.query.paymentStatus;
    if (req.query.restaurantId) filter.restaurantId = req.query.restaurantId;
    if (req.query.customerId) filter.customerId = req.query.customerId;
    if (req.query.driverId) filter.driverId = req.query.driverId;
    if (req.query.from) filter.createdAt = { $gte: new Date(req.query.from as string) };
    if (req.query.to) {
      filter.createdAt = {
        ...(filter.createdAt as object),
        $lte: new Date(req.query.to as string),
      };
    }
    if (req.query.minTotal) filter.total = { $gte: parseFloat(req.query.minTotal as string) };
    if (req.query.maxTotal) {
      filter.total = { ...(filter.total as object), $lte: parseFloat(req.query.maxTotal as string) };
    }
    if (req.query.hasCoupon === 'true') filter.couponCode = { $exists: true, $ne: null };
    if (req.query.hasRefund === 'true') filter['refundLineItems.0'] = { $exists: true };

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('customerId', 'firstName lastName email')
        .populate('restaurantId', 'name')
        .populate('driverId', 'firstName lastName')
        .select('-items'),
      Order.countDocuments(filter),
    ]);

    successResponse(res, { orders, pagination: buildPagination(page, limit, total) });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/admin/orders/active — every in-flight order with the coordinates and
 * last-known rider position needed to plot the live fleet map. Live movement
 * thereafter arrives over the `admin:room` socket channel.
 */
export const getActiveOrders = async (
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const ACTIVE = [
      OrderStatus.CONFIRMED,
      OrderStatus.PREPARING,
      OrderStatus.READY,
      OrderStatus.PICKED_UP,
    ];

    const orders = await Order.find({ status: { $in: ACTIVE } })
      .sort({ createdAt: -1 })
      .limit(300)
      .populate('customerId', 'firstName lastName')
      .populate('restaurantId', 'name address')
      .populate('driverId', 'firstName lastName phoneNumber')
      .select(
        'orderNumber status deliveryStage etaMinutes total driverId restaurantId customerId deliveryAddress createdAt',
      )
      .lean();

    // Attach each assigned rider's last known position in one extra query.
    const driverIds = orders
      .map((o) => o.driverId)
      .filter(Boolean)
      .map((d: any) => (d._id ? d._id : d).toString());

    const profiles = driverIds.length
      ? await DriverProfile.find({ userId: { $in: driverIds } })
          .select('userId currentLocation')
          .lean()
      : [];
    const locByDriver = new Map<string, { latitude: number; longitude: number }>();
    for (const p of profiles as any[]) {
      if (p.currentLocation) locByDriver.set(p.userId.toString(), p.currentLocation);
    }

    const enriched = orders.map((o: any) => {
      const driverUserId = o.driverId?._id?.toString?.() ?? o.driverId?.toString?.();
      return {
        ...o,
        driverLocation: driverUserId ? locByDriver.get(driverUserId) ?? null : null,
      };
    });

    successResponse(res, { orders: enriched, total: enriched.length });
  } catch (error) {
    next(error);
  }
};

/** GET /api/admin/orders/:id */
export const getOrderDetail = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const order = await Order.findById(req.params.id)
      .populate('customerId', 'firstName lastName email phoneNumber')
      .populate('restaurantId', 'name address contactInfo')
      .populate('driverId', 'firstName lastName phoneNumber');
    if (!order) throw new NotFoundError('Order not found');

    // Audit trail for this order + group payment share summary when applicable
    const [auditHistory, groupShares] = await Promise.all([
      (await import('../models/AuditLog')).default
        .find({ resourceType: 'Order', resourceId: order._id })
        .sort({ timestamp: -1 }),
      order.groupCartId
        ? GroupPaymentShare.find({ groupCartId: order.groupCartId }).sort({ createdAt: 1 }).lean()
        : Promise.resolve([]),
    ]);

    const groupSummary = order.groupCartId
      ? {
          groupCartId: order.groupCartId.toString(),
          inviteCode: order.groupInviteCode,
          paymentMode: order.groupPaymentMode,
          shares: groupShares.map((s) => ({
            _id: s._id.toString(),
            participantUserId: s.participantUserId.toString(),
            participantName: s.participantName,
            total: fromPaisa(s.totalPaisa),
            status: s.status,
            paidByName: s.paidByName,
            paymentMethod: s.paymentMethod,
            transactionId: s.transactionId,
            paidAt: s.paidAt,
            refundedAt: s.refundedAt,
          })),
        }
      : undefined;

    successResponse(res, { order, auditHistory, ...(groupSummary ? { groupSummary } : {}) });
  } catch (error) {
    next(error);
  }
};

/** PATCH /api/admin/orders/:id/status */
export const overrideOrderStatus = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    if (!authReq.user) throw new AuthenticationError();

    const { status, reason } = req.body as { status: string; reason: string };
    if (!VALID_STATUSES.includes(status)) throw new ValidationError('Invalid status');
    if (!reason) throw new ValidationError('Reason is required for manual status override');

    const order = await Order.findById(req.params.id);
    if (!order) throw new NotFoundError('Order not found');

    const oldStatus = order.status;
    order.status = status as typeof order.status;
    order.statusHistory.push({
      status: status as typeof order.status,
      timestamp: new Date(),
      note: `Admin override: ${reason}`,
    });
    await order.save();

    await createAuditLog({
      actorId: authReq.user._id,
      actorRole: authReq.user.role,
      action: 'order.status_overridden',
      resourceType: 'Order',
      resourceId: order._id,
      changes: [{ field: 'status', oldValue: oldStatus, newValue: status }],
      metadata: { reason },
    });

    try {
      const io = getIO();
      const payload = {
        _id: order._id.toString(),
        orderNumber: order.orderNumber,
        newStatus: status,
        previousStatus: oldStatus,
        updatedAt: order.updatedAt,
      };
      const targetUserIds = order.participantIds?.length
        ? order.participantIds
        : [order.customerId];
      for (const uid of targetUserIds) {
        io.to(`user:${uid.toString()}`).emit('orderStatusUpdate', payload);
      }
      io.to(`order:${order._id.toString()}`).emit('orderStatusUpdate', payload);
    } catch {
      /* non-blocking */
    }

    successResponse(res, { order }, 'Order status updated');
  } catch (error) {
    next(error);
  }
};

/** POST /api/admin/orders/:id/cancel */
export const cancelOrder = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    if (!authReq.user) throw new AuthenticationError();

    const { reason } = req.body as { reason: string };
    if (!reason) throw new ValidationError('Cancellation reason is required');

    const existing = await Order.findById(req.params.id).select(
      'status paymentStatus isScheduled scheduledReleaseStatus',
    );
    if (!existing) throw new NotFoundError('Order not found');

    if (existing.status === OrderStatus.CANCELLED) {
      throw new ValidationError('Order is already cancelled');
    }
    if (existing.status === OrderStatus.DELIVERED) {
      throw new ValidationError('Cannot cancel a delivered order');
    }

    const oldStatus = existing.status;
    const cancelReason = `Admin: ${reason}`;
    const needsRefund = existing.paymentStatus === PaymentStatus.PAID;
    const order = await Order.findOneAndUpdate(
      {
        _id: req.params.id,
        status: { $nin: [OrderStatus.CANCELLED, OrderStatus.DELIVERED] },
      },
      {
        $set: {
          status: OrderStatus.CANCELLED,
          cancelReason,
          ...(existing.isScheduled && existing.scheduledReleaseStatus === 'awaiting_release'
            ? { scheduledReleaseStatus: 'cancelled_before_release' }
            : {}),
          ...(needsRefund
            ? { refundPending: true, refundPendingReason: cancelReason }
            : {}),
        },
        $push: {
          statusHistory: {
            status: OrderStatus.CANCELLED,
            timestamp: new Date(),
            actorId: authReq.user._id,
            actorRole: authReq.user.role,
            note: `Cancelled by admin: ${reason}`,
          },
        },
      },
      { new: true },
    );

    if (!order) {
      throw new ValidationError('Order is already cancelled or delivered');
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

    await createAuditLog({
      actorId: authReq.user._id,
      actorRole: authReq.user.role,
      action: 'order.cancelled_by_admin',
      resourceType: 'Order',
      resourceId: order._id,
      changes: [{ field: 'status', oldValue: oldStatus, newValue: 'cancelled' }],
      metadata: { reason },
    });

    try {
      const io = getIO();
      const payload = {
        _id: order._id.toString(),
        orderNumber: order.orderNumber,
        newStatus: OrderStatus.CANCELLED,
        previousStatus: oldStatus,
        updatedAt: order.updatedAt,
      };
      const targetUserIds = order.participantIds?.length
        ? order.participantIds
        : [order.customerId];
      for (const uid of targetUserIds) {
        io.to(`user:${uid.toString()}`).emit('orderStatusUpdate', payload);
      }
      io.to(`order:${order._id.toString()}`).emit('orderStatusUpdate', payload);
    } catch {
      /* non-blocking */
    }

    domainEvents.onOrderCancelled(order, 'admin', reason).catch((err) => {
      // Non-blocking
    });

    successResponse(res, { order }, 'Order cancelled');
  } catch (error) {
    next(error);
  }
};

/** POST /api/admin/orders/:id/refund */
export const issueRefund = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    if (!authReq.user) throw new AuthenticationError();

    const { amount, reason, lineItems } = req.body as {
      amount: number;
      reason: string;
      lineItems?: Array<{ menuItemId: string; name: string; quantity: number; amount: number }>;
    };

    if (!amount || amount <= 0) throw new ValidationError('Refund amount must be positive');
    if (!reason) throw new ValidationError('Refund reason is required');

    const order = await Order.findById(req.params.id);
    if (!order) throw new NotFoundError('Order not found');
    if (amount > order.total) throw new ValidationError('Refund amount exceeds order total');

    // Record refund line items
    if (lineItems?.length) {
      order.refundLineItems.push(
        ...lineItems.map((li) => ({
          menuItemId: new Types.ObjectId(li.menuItemId),
          itemName: li.name,
          quantity: li.quantity,
          refundAmount: li.amount,
          reason,
        })),
      );
    } else {
      order.refundLineItems.push({
        menuItemId: order.items[0]?.menuItemId ?? order._id,
        itemName: amount >= order.total ? 'Full Order Refund' : 'Order Refund',
        quantity: 1,
        refundAmount: amount,
        reason,
      });
    }

    if (order.groupCartId) {
      await refundPlacedGroupOrder(order, reason, amount);
    } else if (order.transactionId && order.paymentStatus === PaymentStatus.PAID) {
      await refundSingleTransactionOnce(order.transactionId, reason, amount);
    }

    order.paymentStatus = amount >= order.total ? PaymentStatus.REFUNDED : order.paymentStatus;
    await order.save();

    // Claw back the vendor's net share of the refund — only if the order was
    // delivered (earnings are accrued on delivery). Best-effort.
    if (order.status === OrderStatus.DELIVERED) {
      try {
        await reverseOrderEarnings(order.restaurantId, amount);
      } catch (statErr) {
        console.error('[vendor-stats] reverseOrderEarnings failed', statErr);
      }
    }

    await createAuditLog({
      actorId: authReq.user._id,
      actorRole: authReq.user.role,
      action: 'order.refund_issued',
      resourceType: 'Order',
      resourceId: order._id,
      changes: [{ field: 'refundAmount', newValue: amount }],
      metadata: { reason, lineItems },
    });

    domainEvents.onOrderRefundIssued(order, amount, reason).catch((err) => {
      // Non-blocking
    });

    successResponse(res, { order }, `Refund of ${amount} issued`);
  } catch (error) {
    next(error);
  }
};

/** POST /api/admin/orders/:id/reassign-driver */
export const reassignDriver = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    if (!authReq.user) throw new AuthenticationError();

    const { driverId, reason } = req.body as { driverId: string; reason: string };
    if (!driverId) throw new ValidationError('Driver ID is required');
    if (!reason) throw new ValidationError('Reason is required');

    const [order, driver] = await Promise.all([
      Order.findById(req.params.id),
      User.findOne({ _id: driverId, role: 'driver' }),
    ]);
    if (!order) throw new NotFoundError('Order not found');
    if (!driver) throw new NotFoundError('Driver not found');

    const oldDriverId = order.driverId;
    order.driverId = driver._id;
    await order.save();

    await createAuditLog({
      actorId: authReq.user._id,
      actorRole: authReq.user.role,
      action: 'order.driver_reassigned',
      resourceType: 'Order',
      resourceId: order._id,
      changes: [{ field: 'driverId', oldValue: oldDriverId, newValue: driverId }],
      metadata: { reason },
    });

    successResponse(res, { order }, 'Driver reassigned');
  } catch (error) {
    next(error);
  }
};

/** GET /api/admin/orders/disputes */
export const getDisputeQueue = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    // Orders with open support tickets or refund requests
    const SupportTicket = (await import('../models/SupportTicket')).default;

    const openTickets = await SupportTicket.find({
      status: { $in: ['open', 'in_progress'] },
      orderId: { $exists: true, $ne: null },
    })
      .sort({ createdAt: 1 })
      .populate('orderId', 'orderNumber status total createdAt')
      .populate('userId', 'firstName lastName email')
      .limit(50);

    successResponse(res, { disputes: openTickets, count: openTickets.length });
  } catch (error) {
    next(error);
  }
};
