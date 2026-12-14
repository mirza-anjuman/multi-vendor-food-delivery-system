/**
 * Database Integrity Checker for "Order Together" (Group Ordering + Split-Bill).
 *
 * Verifies all 7 non-negotiable invariants across GroupCart, GroupPaymentShare,
 * Order, and PaymentTransaction collections.
 */
import GroupCart, { GroupCartStatus } from "../../models/GroupCart";
import GroupPaymentShare, { GroupShareStatus } from "../../models/GroupPaymentShare";
import Order, { OrderStatus } from "../../models/Order";
import PaymentTransaction from "../../models/PaymentTransaction";

export interface IntegrityViolation {
  code:
    | "SHARES_SUM_MISMATCH"
    | "PLACED_WITHOUT_EXACTLY_ONE_ORDER"
    | "ORDER_RELEASED_WITH_UNPAID_SHARE"
    | "TERMINAL_GROUP_WITH_UNREFUNDED_PAYMENT"
    | "DUPLICATE_SHARE_PAYMENT"
    | "DUPLICATE_ACTIVE_INVITE_CODE"
    | "ORPHANED_REFERENCE";
  message: string;
  entityId?: string;
}

export interface IntegrityReport {
  ok: boolean;
  checkedGroups: number;
  checkedShares: number;
  checkedOrders: number;
  violations: IntegrityViolation[];
}

export async function checkGroupOrderIntegrity(): Promise<IntegrityReport> {
  const violations: IntegrityViolation[] = [];

  const [groups, shares, groupOrders, groupTxns] = await Promise.all([
    GroupCart.find({}).lean(),
    GroupPaymentShare.find({}).lean(),
    Order.find({ groupCartId: { $exists: true, $ne: null } }).lean(),
    PaymentTransaction.find({ purpose: "group_order_payment" }).lean(),
  ]);

  const groupMap = new Map(groups.map((g) => [g._id.toString(), g]));
  const shareMap = new Map(shares.map((s) => [s._id.toString(), s]));
  const sharesByGroup = new Map<string, typeof shares>();
  for (const s of shares) {
    const gid = s.groupCartId.toString();
    const list = sharesByGroup.get(gid) || [];
    list.push(s);
    sharesByGroup.set(gid, list);
  }

  const ordersByGroup = new Map<string, typeof groupOrders>();
  const orderMap = new Map(groupOrders.map((o) => [o._id.toString(), o]));
  for (const o of groupOrders) {
    if (!o.groupCartId) continue;
    const gid = o.groupCartId.toString();
    const list = ordersByGroup.get(gid) || [];
    list.push(o);
    ordersByGroup.set(gid, list);
  }

  // ── 6. Duplicate active invite codes ───────────────────────────
  const activeStatuses = new Set<string>([
    GroupCartStatus.OPEN,
    GroupCartStatus.LOCKED,
    GroupCartStatus.AWAITING_PAYMENT,
  ]);
  const activeCodes = new Map<string, string[]>();
  for (const g of groups) {
    if (activeStatuses.has(g.status)) {
      const ids = activeCodes.get(g.inviteCode) || [];
      ids.push(g._id.toString());
      activeCodes.set(g.inviteCode, ids);
    }
  }
  for (const [code, ids] of activeCodes.entries()) {
    if (ids.length > 1) {
      violations.push({
        code: "DUPLICATE_ACTIVE_INVITE_CODE",
        message: `Active invite code "${code}" is shared by ${ids.length} groups (${ids.join(", ")})`,
        entityId: ids[0],
      });
    }
  }

  // ── Per-group checks (1, 2, 3, 4, 7) ───────────────────────────
  for (const g of groups) {
    const gid = g._id.toString();
    const gShares = sharesByGroup.get(gid) || [];
    const gOrders = ordersByGroup.get(gid) || [];

    // 7a. GroupCart.orderId orphan check
    if (g.orderId && !orderMap.has(g.orderId.toString())) {
      const existsInOrders = await Order.exists({ _id: g.orderId });
      if (!existsInOrders) {
        violations.push({
          code: "ORPHANED_REFERENCE",
          message: `GroupCart ${gid} references non-existent orderId ${g.orderId}`,
          entityId: gid,
        });
      }
    }

    // 1. Shares sum to frozenPricing.grandTotalPaisa (and order total if placed)
    if (gShares.length > 0 && g.frozenPricing) {
      const sumPaisa = gShares.reduce((acc, s) => acc + s.totalPaisa, 0);
      if (sumPaisa !== g.frozenPricing.grandTotalPaisa) {
        violations.push({
          code: "SHARES_SUM_MISMATCH",
          message: `GroupCart ${gid} shares sum (${sumPaisa} paisa) != frozen grandTotal (${g.frozenPricing.grandTotalPaisa} paisa)`,
          entityId: gid,
        });
      }
    }

    // 2 & 3. PLACED group invariants
    if (g.status === GroupCartStatus.PLACED) {
      if (gOrders.length !== 1 || !g.orderId || gOrders[0]._id.toString() !== g.orderId.toString()) {
        violations.push({
          code: "PLACED_WITHOUT_EXACTLY_ONE_ORDER",
          message: `PLACED GroupCart ${gid} has ${gOrders.length} linked Order(s) (group.orderId=${g.orderId || "none"})`,
          entityId: gid,
        });
      } else {
        const ord = gOrders[0];
        const orderTotalPaisa = Math.round(ord.total * 100);
        if (gShares.length > 0) {
          const sumPaisa = gShares.reduce((acc, s) => acc + s.totalPaisa, 0);
          if (sumPaisa !== orderTotalPaisa) {
            violations.push({
              code: "SHARES_SUM_MISMATCH",
              message: `PLACED GroupCart ${gid} shares sum (${sumPaisa} paisa) != Order ${ord.orderNumber} total (${orderTotalPaisa} paisa)`,
              entityId: gid,
            });
          }

          // Check no order was released with an unpaid share
          const allowedStatuses =
            ord.status === OrderStatus.CANCELLED
              ? new Set<string>([GroupShareStatus.PAID, GroupShareStatus.REFUNDED, GroupShareStatus.WAIVED])
              : new Set<string>([GroupShareStatus.PAID, GroupShareStatus.WAIVED]);

          for (const s of gShares) {
            if (s.totalPaisa > 0 && !allowedStatuses.has(s.status)) {
              violations.push({
                code: "ORDER_RELEASED_WITH_UNPAID_SHARE",
                message: `PLACED GroupCart ${gid} (Order ${ord.orderNumber}) has non-zero share ${s._id} in status "${s.status}"`,
                entityId: s._id.toString(),
              });
            }
          }
        } else if (ord.paymentMethod !== "cash_on_delivery" && orderTotalPaisa > 0) {
          violations.push({
            code: "ORDER_RELEASED_WITH_UNPAID_SHARE",
            message: `PLACED non-COD GroupCart ${gid} has 0 GroupPaymentShare records`,
            entityId: gid,
          });
        }
      }
    }

    // 4. CANCELLED / EXPIRED groups must NOT have any paid, unrefunded share
    if (g.status === GroupCartStatus.CANCELLED || g.status === GroupCartStatus.EXPIRED) {
      for (const s of gShares) {
        if (s.status === GroupShareStatus.PAID) {
          violations.push({
            code: "TERMINAL_GROUP_WITH_UNREFUNDED_PAYMENT",
            message: `${g.status} GroupCart ${gid} still has PAID unrefunded share ${s._id}`,
            entityId: s._id.toString(),
          });
        }
      }
    }
  }

  // ── 5 & 7. Share & Transaction checks ──────────────────────────
  const seenShareTxnIds = new Set<string>();
  for (const s of shares) {
    if (!groupMap.has(s.groupCartId.toString())) {
      violations.push({
        code: "ORPHANED_REFERENCE",
        message: `GroupPaymentShare ${s._id} references missing GroupCart ${s.groupCartId}`,
        entityId: s._id.toString(),
      });
    }
    if (s.transactionId) {
      if (seenShareTxnIds.has(s.transactionId)) {
        violations.push({
          code: "DUPLICATE_SHARE_PAYMENT",
          message: `Transaction ${s.transactionId} is bound to multiple GroupPaymentShares`,
          entityId: s._id.toString(),
        });
      }
      seenShareTxnIds.add(s.transactionId);
    }
  }

  const activeTxnsByShare = new Map<string, string[]>();
  for (const t of groupTxns) {
    if (t.groupCartId && !groupMap.has(t.groupCartId.toString())) {
      violations.push({
        code: "ORPHANED_REFERENCE",
        message: `PaymentTransaction ${t.transactionId} references missing GroupCart ${t.groupCartId}`,
        entityId: t._id.toString(),
      });
    }
    if (t.groupShareId && !shareMap.has(t.groupShareId.toString())) {
      violations.push({
        code: "ORPHANED_REFERENCE",
        message: `PaymentTransaction ${t.transactionId} references missing GroupPaymentShare ${t.groupShareId}`,
        entityId: t._id.toString(),
      });
    }
    if (t.status === "success" && t.groupShareId) {
      const sid = t.groupShareId.toString();
      const list = activeTxnsByShare.get(sid) || [];
      list.push(t.transactionId);
      activeTxnsByShare.set(sid, list);
    }
    if (t.status === "success" && t.groupCartId) {
      const g = groupMap.get(t.groupCartId.toString());
      if (g && (g.status === GroupCartStatus.CANCELLED || g.status === GroupCartStatus.EXPIRED)) {
        violations.push({
          code: "TERMINAL_GROUP_WITH_UNREFUNDED_PAYMENT",
          message: `${g.status} GroupCart ${g._id} still has unrefunded PaymentTransaction ${t.transactionId}`,
          entityId: t._id.toString(),
        });
      }
    }
  }

  for (const [shareId, txnIds] of activeTxnsByShare.entries()) {
    if (txnIds.length > 1) {
      violations.push({
        code: "DUPLICATE_SHARE_PAYMENT",
        message: `GroupPaymentShare ${shareId} has ${txnIds.length} unrefunded successful payments (${txnIds.join(", ")})`,
        entityId: shareId,
      });
    }
  }

  // 7c. Orphaned Order.groupCartId
  for (const o of groupOrders) {
    if (o.groupCartId && !groupMap.has(o.groupCartId.toString())) {
      violations.push({
        code: "ORPHANED_REFERENCE",
        message: `Order ${o.orderNumber} references missing GroupCart ${o.groupCartId}`,
        entityId: o._id.toString(),
      });
    }
  }

  return {
    ok: violations.length === 0,
    checkedGroups: groups.length,
    checkedShares: shares.length,
    checkedOrders: groupOrders.length,
    violations,
  };
}
