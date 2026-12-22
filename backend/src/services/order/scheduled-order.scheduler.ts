/**
 * Scheduled Orders Release & Pending Refund Retry Worker.
 *
 * Designed for standalone MongoDB (no multi-document transactions):
 * - Uses atomic `Order.findOneAndUpdate` claims so concurrent ticks or restarts
 *   can NEVER double-release a kitchen alert or double-refund an order.
 * - Catches up immediately on server startup and polls periodically thereafter.
 * - Retries all `refundPending: true` cancelled orders + interrupted wallet credits.
 */
import Order, { OrderStatus, PaymentStatus } from '../../models/Order';
import User from '../../models/User';
import VendorProfile from '../../models/VendorProfile';
import { NotificationType } from '../../models/Notification';
import { createNotification } from '../notification.service';
import { domainEvents } from '../domain-events/domain-events';
import { processPendingRefundForOrder } from '../payment/order-refund.service';
import { paymentProvider } from '../payment/payment.provider';
import { getIO } from '../../socket';
import { MISSED_WINDOW_GRACE_MINUTES } from './scheduled-order.service';

export interface ScheduledSweepStats {
  releasedCount: number;
  cancelledUnpaidCount: number;
  cancelledMissedWindowCount: number;
  retriedRefundOrders: number;
  recoveredWalletCredits: number;
}

/**
 * Single idempotent sweep over due scheduled orders and pending refunds.
 */
export async function runScheduledOrderSweep(
  now: Date = new Date(),
): Promise<ScheduledSweepStats> {
  const stats: ScheduledSweepStats = {
    releasedCount: 0,
    cancelledUnpaidCount: 0,
    cancelledMissedWindowCount: 0,
    retriedRefundOrders: 0,
    recoveredWalletCredits: 0,
  };

  const missedCutoff = new Date(
    now.getTime() - MISSED_WINDOW_GRACE_MINUTES * 60 * 1000,
  );

  // 1. Auto-cancel unpaid online scheduled orders whose preparation window arrived
  while (true) {
    const unpaid = await Order.findOneAndUpdate(
      {
        isScheduled: true,
        scheduledReleaseStatus: 'awaiting_release',
        status: { $in: [OrderStatus.PENDING, OrderStatus.CONFIRMED] },
        scheduledReleaseAt: { $lte: now },
        paymentMethod: { $ne: 'cash_on_delivery' },
        paymentStatus: { $ne: PaymentStatus.PAID },
      },
      {
        $set: {
          status: OrderStatus.CANCELLED,
          scheduledReleaseStatus: 'cancelled_before_release',
          cancelReason: 'Payment not completed before scheduled preparation window',
        },
        $push: {
          statusHistory: {
            status: OrderStatus.CANCELLED,
            timestamp: now,
            actorRole: 'system',
            note: 'Auto-cancelled: payment was not completed before scheduled kitchen release',
          },
        },
      },
      { new: true },
    );

    if (!unpaid) break;
    stats.cancelledUnpaidCount += 1;

    await createNotification({
      userId: unpaid.customerId,
      type: NotificationType.ORDER_UPDATE,
      title: 'Scheduled Order Cancelled',
      message: `Scheduled order ${unpaid.orderNumber} was cancelled because payment was not completed before kitchen preparation started.`,
      data: { orderId: unpaid._id },
    }).catch(() => {});

    domainEvents
      .onOrderCancelled(
        unpaid,
        'system',
        'Payment not completed before scheduled preparation window',
      )
      .catch(() => {});
  }

  // 2. Auto-cancel scheduled orders whose delivery window was missed (e.g. prolonged outage > 60 min past scheduledFor)
  while (true) {
    const missed = await Order.findOneAndUpdate(
      {
        isScheduled: true,
        scheduledReleaseStatus: 'awaiting_release',
        status: { $in: [OrderStatus.PENDING, OrderStatus.CONFIRMED] },
        scheduledFor: { $lt: missedCutoff },
      },
      {
        $set: {
          status: OrderStatus.CANCELLED,
          scheduledReleaseStatus: 'cancelled_before_release',
          cancelReason: 'Missed scheduled delivery window',
          refundPending: true,
          refundPendingReason: 'Missed scheduled delivery window',
        },
        $push: {
          statusHistory: {
            status: OrderStatus.CANCELLED,
            timestamp: now,
            actorRole: 'system',
            note: 'Auto-cancelled: missed scheduled delivery window; refund queued if paid',
          },
        },
      },
      { new: true },
    );

    if (!missed) break;
    stats.cancelledMissedWindowCount += 1;

    if (missed.paymentStatus === PaymentStatus.PAID) {
      const refRes = await processPendingRefundForOrder(
        missed._id,
        'Missed scheduled delivery window',
      );
      if (refRes.refunded && refRes.refundedAmount > 0) {
        domainEvents
          .onOrderRefundIssued(missed, refRes.refundedAmount, 'Missed scheduled delivery window')
          .catch(() => {});
      }
    } else {
      await Order.updateOne({ _id: missed._id }, { $set: { refundPending: false } });
    }

    await createNotification({
      userId: missed.customerId,
      type: NotificationType.ORDER_UPDATE,
      title: 'Scheduled Order Cancelled',
      message: `Scheduled order ${missed.orderNumber} missed its delivery window and was cancelled.${missed.paymentStatus === PaymentStatus.PAID ? ' Your payment has been queued for automatic refund.' : ''}`,
      data: { orderId: missed._id },
    }).catch(() => {});

    domainEvents
      .onOrderCancelled(missed, 'system', 'Missed scheduled delivery window')
      .catch(() => {});
  }

  // 3. Release due COD or Paid online scheduled orders to the restaurant kitchen
  while (true) {
    const released = await Order.findOneAndUpdate(
      {
        isScheduled: true,
        scheduledReleaseStatus: 'awaiting_release',
        status: { $in: [OrderStatus.PENDING, OrderStatus.CONFIRMED] },
        scheduledReleaseAt: { $lte: now },
        $or: [
          { paymentMethod: 'cash_on_delivery' },
          { paymentStatus: PaymentStatus.PAID },
        ],
      },
      {
        $set: {
          scheduledReleaseStatus: 'released',
          releasedToKitchenAt: now,
        },
        $push: {
          statusHistory: {
            status: OrderStatus.PENDING,
            timestamp: now,
            actorRole: 'system',
            note: 'Scheduled order released to restaurant kitchen for preparation',
          },
        },
      },
      { new: true },
    );

    if (!released) break;
    stats.releasedCount += 1;

    // Emit live vendor kitchen alert & notifications
    try {
      const [vendorProfile, customer] = await Promise.all([
        VendorProfile.findOne({ restaurantIds: released.restaurantId }).select('userId'),
        User.findById(released.customerId).select('firstName lastName email'),
      ]);

      if (vendorProfile) {
        try {
          getIO()
            .to(`vendor:${vendorProfile.userId.toString()}`)
            .emit('newOrder', {
              _id: released._id.toString(),
              orderNumber: released.orderNumber,
              customerName: customer
                ? `${customer.firstName} ${customer.lastName}`
                : 'Customer',
              total: released.total,
              items: released.items.map((i) => ({
                name: i.name,
                quantity: i.quantity,
              })),
              status: released.status,
              isScheduled: true,
              scheduledFor: released.scheduledFor,
              createdAt: released.createdAt,
            });
        } catch {
          // Socket server may not be initialized in unit test context
        }

        await createNotification({
          userId: vendorProfile.userId,
          type: NotificationType.ORDER_UPDATE,
          title: 'Scheduled Order Ready to Prepare',
          message: `Scheduled order ${released.orderNumber} has been released to your kitchen.`,
          data: { orderId: released._id },
        }).catch(() => {});
      }

      await createNotification({
        userId: released.customerId,
        type: NotificationType.ORDER_UPDATE,
        title: 'Scheduled Order Sent to Kitchen',
        message: `Your scheduled order ${released.orderNumber} is now with the restaurant kitchen.`,
        data: { orderId: released._id },
      }).catch(() => {});
    } catch {
      // Non-blocking notification path
    }
  }

  // 4. Retry any cancelled orders still marked `refundPending: true`
  const pendingRefundOrders = await Order.find({
    refundPending: true,
    status: OrderStatus.CANCELLED,
  })
    .select('_id paymentStatus refundPendingReason')
    .limit(50);

  for (const pendingOrder of pendingRefundOrders) {
    if (pendingOrder.paymentStatus !== PaymentStatus.PAID) {
      await Order.updateOne(
        { _id: pendingOrder._id },
        { $set: { refundPending: false } },
      );
      continue;
    }
    const res = await processPendingRefundForOrder(
      pendingOrder._id,
      pendingOrder.refundPendingReason,
    );
    stats.retriedRefundOrders += 1;
    if (res.refunded && res.refundedAmount > 0) {
      const fresh = await Order.findById(pendingOrder._id);
      if (fresh) {
        domainEvents
          .onOrderRefundIssued(
            fresh,
            res.refundedAmount,
            pendingOrder.refundPendingReason || 'Order cancelled',
          )
          .catch(() => {});
      }
    }
  }

  // 5. Recover any low-level wallet refund credits interrupted mid-flight
  const walletRecovery = await paymentProvider.recoverPendingRefunds();
  stats.recoveredWalletCredits = walletRecovery.recoveredCredits;

  return stats;
}

class ScheduledOrderScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  start(intervalMs = 30_000): void {
    if (this.timer) return;

    const tick = async () => {
      if (this.running) return;
      this.running = true;
      try {
        await runScheduledOrderSweep();
      } catch (err) {
        console.error('[scheduled-order-scheduler] Sweep error:', err);
      } finally {
        this.running = false;
      }
    };

    // Catch up immediately on startup after any restart
    void tick();
    this.timer = setInterval(() => {
      void tick();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const scheduledOrderScheduler = new ScheduledOrderScheduler();
