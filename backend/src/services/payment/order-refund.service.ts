/**
 * Unified, idempotent order refund service.
 *
 * Guarantees that cancelling any paid order (single-vendor, multi-vendor sub-order,
 * or group order) refunds the underlying PaymentTransaction(s) at most once,
 * even under concurrent cancellation or retry calls on standalone MongoDB.
 */
import Order, { OrderDocument, PaymentStatus } from '../../models/Order';
import PaymentSession from '../../models/PaymentSession';
import PaymentTransaction from '../../models/PaymentTransaction';
import { paymentProvider } from './payment.provider';
import { refundPlacedGroupOrder } from '../group-order/group-cart.service';

export interface OrderRefundResult {
  refunded: boolean;
  alreadyRefunded: boolean;
  refundedAmount: number;
  transactionIds: string[];
}

const toPaisa = (taka: number): number => Math.round(taka * 100);
const fromPaisa = (paisa: number): number => Math.round(paisa) / 100;

/**
 * Atomically and idempotently refunds a single PaymentTransaction (full or partial).
 * Returns the exact amount refunded by THIS invocation (0 if already refunded).
 */
export async function refundSingleTransactionOnce(
  transactionId: string,
  reason: string,
  amountTaka?: number,
): Promise<{ refundedAmount: number; alreadyRefunded: boolean }> {
  const txn = await PaymentTransaction.findOne({ transactionId });
  if (!txn) {
    return { refundedAmount: 0, alreadyRefunded: false };
  }

  const remainingPaisa = toPaisa(txn.amount) - toPaisa(txn.refundedAmount ?? 0);
  if (txn.status === 'refunded' || remainingPaisa <= 0) {
    // Always complete any interrupted pending wallet credit before returning
    await paymentProvider.completePendingWalletCredits(transactionId);
    if (txn.status !== 'refunded') {
      await PaymentTransaction.updateOne(
        { transactionId },
        { $set: { status: 'refunded', refundedAmount: txn.amount } },
      );
    }
    if (txn.sessionId) {
      await PaymentSession.updateOne(
        { sessionId: txn.sessionId },
        { $set: { status: 'refunded' } },
      );
    }
    return { refundedAmount: 0, alreadyRefunded: true };
  }

  const targetPaisa =
    amountTaka !== undefined
      ? Math.min(toPaisa(amountTaka), remainingPaisa)
      : remainingPaisa;

  if (targetPaisa <= 0) {
    return { refundedAmount: 0, alreadyRefunded: true };
  }

  const targetAmount = fromPaisa(targetPaisa);

  try {
    await paymentProvider.refund(transactionId, targetAmount, reason);
  } catch (err) {
    // Handle benign race where a concurrent caller finished the refund first
    const refreshed = await PaymentTransaction.findOne({ transactionId });
    if (
      refreshed &&
      (refreshed.status === 'refunded' ||
        toPaisa(refreshed.amount) - toPaisa(refreshed.refundedAmount ?? 0) <= 0)
    ) {
      return { refundedAmount: 0, alreadyRefunded: true };
    }
    throw err;
  }

  // Sync PaymentSession status when fully refunded
  const refreshedTxn = await PaymentTransaction.findOne({ transactionId });
  if (refreshedTxn && refreshedTxn.status === 'refunded' && refreshedTxn.sessionId) {
    await PaymentSession.updateOne(
      { sessionId: refreshedTxn.sessionId },
      { $set: { status: 'refunded' } },
    );
  }

  return { refundedAmount: targetAmount, alreadyRefunded: false };
}

/**
 * Refunds a cancelled order (group order or regular single/multi-vendor order)
 * exactly once. Mutates and persists `paymentStatus` and `refundLineItems` on the order.
 */
export async function refundCancelledOrder(
  order: OrderDocument,
  reason: string,
  partialAmountTaka?: number,
): Promise<OrderRefundResult> {
  // Group orders have per-participant shares handled by refundPlacedGroupOrder
  if (order.groupCartId) {
    const refRes = await refundPlacedGroupOrder(order, reason, partialAmountTaka);
    if (refRes.refundedTotalTaka > 0) {
      order.paymentStatus =
        partialAmountTaka !== undefined && partialAmountTaka < order.total
          ? order.paymentStatus
          : PaymentStatus.REFUNDED;
      await Order.updateOne(
        { _id: order._id },
        { $set: { paymentStatus: order.paymentStatus } },
      );
    }
    return {
      refunded: refRes.refundedTotalTaka > 0,
      alreadyRefunded: refRes.refundedTotalTaka === 0 && order.paymentStatus === PaymentStatus.REFUNDED,
      refundedAmount: refRes.refundedTotalTaka,
      transactionIds: [],
    };
  }

  // Unpaid or COD orders do not need a monetary refund
  if (order.paymentStatus === PaymentStatus.REFUNDED) {
    return {
      refunded: false,
      alreadyRefunded: true,
      refundedAmount: 0,
      transactionIds: [],
    };
  }

  if (order.paymentStatus !== PaymentStatus.PAID) {
    return {
      refunded: false,
      alreadyRefunded: false,
      refundedAmount: 0,
      transactionIds: [],
    };
  }

  // Collect all paid transactions for this order (order.transactionId + any linked by orderId)
  const txnIds = new Set<string>();
  if (order.transactionId) {
    txnIds.add(order.transactionId);
  }
  const linkedTxns = await PaymentTransaction.find({
    orderId: order._id,
    status: { $in: ['success', 'refunded'] },
  }).select('transactionId');
  for (const t of linkedTxns) {
    if (t.transactionId) txnIds.add(t.transactionId);
  }

  let totalRefundedPaisa = 0;
  let sawAlreadyRefunded = false;
  const refundedTxnIds: string[] = [];
  let remainingPartialPaisa =
    partialAmountTaka !== undefined ? toPaisa(partialAmountTaka) : undefined;

  for (const txnId of txnIds) {
    if (remainingPartialPaisa !== undefined && remainingPartialPaisa <= 0) break;

    const res = await refundSingleTransactionOnce(
      txnId,
      reason,
      remainingPartialPaisa !== undefined ? fromPaisa(remainingPartialPaisa) : undefined,
    );

    if (res.refundedAmount > 0) {
      const refundedPaisa = toPaisa(res.refundedAmount);
      totalRefundedPaisa += refundedPaisa;
      refundedTxnIds.push(txnId);
      if (remainingPartialPaisa !== undefined) {
        remainingPartialPaisa = Math.max(0, remainingPartialPaisa - refundedPaisa);
      }
    } else if (res.alreadyRefunded) {
      sawAlreadyRefunded = true;
    }
  }

  const totalRefundedTaka = fromPaisa(totalRefundedPaisa);
  const isFullRefund =
    partialAmountTaka === undefined ||
    toPaisa(partialAmountTaka) >= toPaisa(order.total);

  if (totalRefundedTaka > 0) {
    const newPaymentStatus = isFullRefund
      ? PaymentStatus.REFUNDED
      : order.paymentStatus;

    const lineItem = {
      menuItemId: order.items[0]?.menuItemId ?? order._id,
      itemName: isFullRefund ? 'Full Order Cancellation Refund' : 'Order Refund',
      quantity: 1,
      refundAmount: totalRefundedTaka,
      reason,
    };

    order.paymentStatus = newPaymentStatus;
    order.refundLineItems.push(lineItem);

    await Order.updateOne(
      { _id: order._id },
      {
        $set: { paymentStatus: newPaymentStatus },
        $push: { refundLineItems: lineItem },
      },
    );
  } else if (sawAlreadyRefunded && isFullRefund) {
    order.paymentStatus = PaymentStatus.REFUNDED;
    await Order.updateOne(
      { _id: order._id },
      { $set: { paymentStatus: PaymentStatus.REFUNDED } },
    );
  }

  return {
    refunded: totalRefundedTaka > 0,
    alreadyRefunded: totalRefundedTaka === 0 && sawAlreadyRefunded,
    refundedAmount: totalRefundedTaka,
    transactionIds: refundedTxnIds,
  };
}

/**
 * Durable pending-refund processor: executes refundCancelledOrder for an order
 * flagged with `refundPending: true` and clears the flag on success, or records
 * retry metadata on transient failure so the background worker retries without
 * ever double-refunding.
 */
export async function processPendingRefundForOrder(
  orderId: string | OrderDocument['_id'],
  reasonOverride?: string,
): Promise<OrderRefundResult & { pendingCleared: boolean }> {
  const order = await Order.findById(orderId);
  if (!order) {
    return {
      refunded: false,
      alreadyRefunded: false,
      refundedAmount: 0,
      transactionIds: [],
      pendingCleared: false,
    };
  }

  const reason =
    reasonOverride ||
    order.refundPendingReason ||
    order.cancelReason ||
    'Order cancelled';

  try {
    const result = await refundCancelledOrder(order, reason);

    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          refundPending: false,
          lastRefundError: undefined,
        },
        $inc: { refundAttempts: 1 },
      },
    );
    order.refundPending = false;

    return { ...result, pendingCleared: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await Order.updateOne(
      { _id: order._id },
      {
        $set: {
          refundPending: true,
          refundPendingReason: reason,
          lastRefundError: message.slice(0, 500),
        },
        $inc: { refundAttempts: 1 },
      },
    );
    return {
      refunded: false,
      alreadyRefunded: false,
      refundedAmount: 0,
      transactionIds: [],
      pendingCleared: false,
    };
  }
}
