import React, { useMemo, useState } from "react";
import { CheckCircle2, CreditCard, ShieldCheck, Wallet } from "lucide-react";
import { GroupCountdownTimer } from "@/components/group/GroupCountdownTimer";
import { UnifiedPaymentModal } from "@/components/payment/UnifiedPaymentModal";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type {
  GroupCartData,
  GroupPaymentShareView,
} from "@/types/groupOrder";
import { formatCurrency } from "@/utils/format";

export interface GroupSplitPaymentBoardProps {
  groupCart: GroupCartData;
  shares: GroupPaymentShareView[];
  currentUserId: string;
  viewerIsHost: boolean;
  serverOffsetMs: number;
  onRefresh: () => void;
}

function createShareIdempotencyKey(groupCartId: string, shareId: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return `grp_${groupCartId}_${shareId}_${rand}`;
}

export const GroupSplitPaymentBoard: React.FC<GroupSplitPaymentBoardProps> = ({
  groupCart,
  shares,
  currentUserId,
  viewerIsHost,
  serverOffsetMs,
  onRefresh,
}) => {
  const [payingShare, setPayingShare] = useState<GroupPaymentShareView | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");

  const nonZeroShares = useMemo(
    () => shares.filter((s) => s.totalPaisa > 0),
    [shares],
  );
  const paidCount = useMemo(
    () => nonZeroShares.filter((s) => s.status === "PAID").length,
    [nonZeroShares],
  );

  const openPayModal = (share: GroupPaymentShareView) => {
    const key = createShareIdempotencyKey(groupCart._id, share._id);
    setIdempotencyKey(key);
    setPayingShare(share);
  };

  return (
    <div className="rounded-2xl border border-orange-200 bg-card p-4 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-orange-600" aria-hidden="true" />
            <h2 className="text-lg font-bold text-foreground">
              {groupCart.paymentMode === "split_bill"
                ? "Split-Bill Payment"
                : "Host Payment"}
            </h2>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            The kitchen receives the order automatically once all shares are paid (
            <span className="font-semibold text-foreground">
              {paidCount}/{nonZeroShares.length} paid
            </span>
            ). If the window ends early, all completed payments are automatically refunded.
          </p>
        </div>

        {groupCart.paymentDeadlineAt && (
          <GroupCountdownTimer
            targetIso={groupCart.paymentDeadlineAt}
            serverOffsetMs={serverOffsetMs}
            label="Payment window"
            urgentThresholdSec={180}
            onExpired={onRefresh}
          />
        )}
      </div>

      {/* Share list */}
      <div className="space-y-3">
        {shares.map((share) => {
          const isMine = share.participantUserId === currentUserId;
          const isCoveringOther = viewerIsHost && !isMine && share.canPay;

          return (
            <div
              key={share._id}
              className="rounded-xl border border-border bg-background p-4 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-foreground">
                      {share.participantName}
                      {isMine && (
                        <span className="ml-1 text-xs font-normal text-muted-foreground">
                          (You)
                        </span>
                      )}
                    </span>
                    <StatusBadge status={share.status} size="sm" />
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Items {formatCurrency(share.itemsSubtotal)}
                    {share.discount > 0
                      ? ` · Disc -${formatCurrency(share.discount)}`
                      : ""}
                    {` · Tax ${formatCurrency(share.tax)} · Delivery ${formatCurrency(share.deliveryFee)}`}
                    {share.tip > 0 ? ` · Tip ${formatCurrency(share.tip)}` : ""}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-base font-extrabold text-foreground tabular-nums">
                    {formatCurrency(share.total)}
                  </span>

                  {share.canPay && (
                    <Button
                      type="button"
                      size="sm"
                      variant={isMine ? "brand" : "outline"}
                      className="min-h-[40px]"
                      onClick={() => openPayModal(share)}
                    >
                      <Wallet className="mr-1.5 h-4 w-4" aria-hidden="true" />
                      {isMine
                        ? "Pay My Share"
                        : isCoveringOther
                          ? "Cover Share"
                          : "Pay"}
                    </Button>
                  )}

                  {share.status === "PAID" && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      {share.paidByName && share.paidByUserId !== share.participantUserId
                        ? `Covered by ${share.paidByName}`
                        : "Paid"}
                    </span>
                  )}
                </div>
              </div>

              {share.status === "PROCESSING" && (
                <p className="text-[11px] text-blue-700">
                  Payment session in progress. If abandoned, the lock clears automatically after expiry.
                </p>
              )}

              {share.paymentMethod && (
                <p className="text-[11px] text-muted-foreground">
                  Method: <span className="uppercase font-medium">{share.paymentMethod}</span>
                  {share.transactionId ? (
                    <span className="ml-2 font-mono">Txn: {share.transactionId}</span>
                  ) : null}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 rounded-xl bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
        <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
        <span>
          Online payments only for group split checkout. Each participant&apos;s payment method and transaction ID remain private.
        </span>
      </div>

      {/* Reused UnifiedPaymentModal for share payment */}
      {payingShare && (
        <UnifiedPaymentModal
          open={Boolean(payingShare)}
          onOpenChange={(open) => {
            if (!open) {
              setPayingShare(null);
              onRefresh();
            }
          }}
          amount={payingShare.total}
          purpose="group_order_payment"
          groupCartId={groupCart._id}
          groupShareId={payingShare._id}
          idempotencyKey={idempotencyKey}
          showCodOption={false}
          showWalletOption={false}
          title={
            payingShare.participantUserId === currentUserId
              ? "Pay Your Group Share"
              : `Cover ${payingShare.participantName}'s Share`
          }
          description={`${groupCart.restaurantName} · Group ${groupCart.inviteCode}`}
          onSuccess={() => {
            onRefresh();
          }}
          onCancel={() => {
            onRefresh();
          }}
        />
      )}
    </div>
  );
};

export default GroupSplitPaymentBoard;
