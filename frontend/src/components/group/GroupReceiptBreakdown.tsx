import React from "react";
import { Receipt, Users } from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type {
  GroupParticipantBreakdown,
  GroupPaymentMode,
  GroupPaymentShareView,
  GroupPricingView,
} from "@/types/groupOrder";
import { formatCurrency } from "@/utils/format";

export interface GroupReceiptBreakdownProps {
  paymentMode?: GroupPaymentMode;
  pricing?: GroupPricingView;
  breakdowns: GroupParticipantBreakdown[];
  shares: GroupPaymentShareView[];
  currentUserId: string;
  viewerIsHost: boolean;
}

/**
 * Itemised per-person receipt breakdown for both Host Pays All and Split Bill.
 * Uses strictly server-computed figures; never exposes other participants' payment details.
 */
export const GroupReceiptBreakdown: React.FC<GroupReceiptBreakdownProps> = ({
  paymentMode,
  pricing,
  breakdowns,
  shares,
  currentUserId,
  viewerIsHost,
}) => {
  const shareByUser = new Map(shares.map((s) => [s.participantUserId, s]));

  // Non-host sees their own detailed receipt prominently; host sees full per-person itemized breakdown
  const visibleRows = viewerIsHost
    ? breakdowns
    : breakdowns.filter((b) => b.participantUserId === currentUserId);

  if (visibleRows.length === 0 && !pricing) return null;

  return (
    <div className="rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Receipt className="h-4 w-4 text-orange-600" aria-hidden="true" />
          <h3 className="text-sm font-bold text-foreground">
            {viewerIsHost ? "Itemised Receipt by Person" : "Your Personal Receipt"}
          </h3>
        </div>
        {paymentMode && (
          <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
            <Users className="h-3 w-3" aria-hidden="true" />
            {paymentMode === "split_bill" ? "Split Bill" : "Host Pays All"}
          </span>
        )}
      </div>

      <div className="space-y-3">
        {visibleRows.map((row) => {
          const share = shareByUser.get(row.participantUserId);
          const isMe = row.participantUserId === currentUserId;
          return (
            <div
              key={row.participantUserId}
              className="rounded-xl border border-border/80 bg-muted/20 p-3.5 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold text-foreground">
                  {row.participantName}
                  {isMe && (
                    <span className="ml-1 text-xs font-normal text-muted-foreground">
                      (You)
                    </span>
                  )}
                </span>
                <div className="flex items-center gap-2">
                  {share ? (
                    <StatusBadge status={share.status} size="sm" />
                  ) : row.isWaived ? (
                    <StatusBadge status="waived" size="sm" />
                  ) : paymentMode === "host_pays" ? (
                    <StatusBadge status="covered_by_host" size="sm" />
                  ) : null}
                  <span className="text-sm font-bold text-foreground tabular-nums">
                    {formatCurrency(row.total)}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-3">
                <div className="flex justify-between">
                  <span>Items</span>
                  <span className="font-medium text-foreground tabular-nums">
                    {formatCurrency(row.itemsSubtotal)}
                  </span>
                </div>
                {row.discount > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Discount</span>
                    <span className="font-medium tabular-nums">
                      -{formatCurrency(row.discount)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Tax share</span>
                  <span className="font-medium text-foreground tabular-nums">
                    {formatCurrency(row.tax)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Delivery share</span>
                  <span className="font-medium text-foreground tabular-nums">
                    {formatCurrency(row.deliveryFee)}
                  </span>
                </div>
                {row.tip > 0 && (
                  <div className="flex justify-between">
                    <span>Tip share</span>
                    <span className="font-medium text-foreground tabular-nums">
                      {formatCurrency(row.tip)}
                    </span>
                  </div>
                )}
              </div>

              {/* Only show payment method / txn ID if server returned it (already redacted for other members) */}
              {share && (share.paymentMethod || share.paidByName || share.refundReason) && (
                <div className="border-t border-border/60 pt-2 text-[11px] text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
                  {share.paidByName && <span>Paid by: {share.paidByName}</span>}
                  {share.paymentMethod && (
                    <span className="uppercase">Method: {share.paymentMethod}</span>
                  )}
                  {share.transactionId && (
                    <span className="font-mono">Txn: {share.transactionId}</span>
                  )}
                  {share.refundReason && (
                    <span className="text-red-600">Refund note: {share.refundReason}</span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Group grand total summary */}
      {pricing && (
        <div className="rounded-xl bg-muted/40 p-3.5 text-xs space-y-1.5">
          <div className="flex justify-between text-muted-foreground">
            <span>Group Subtotal</span>
            <span className="tabular-nums">{formatCurrency(pricing.subtotal)}</span>
          </div>
          {pricing.totalDiscount > 0 && (
            <div className="flex justify-between text-emerald-700">
              <span>Discounts</span>
              <span className="tabular-nums">-{formatCurrency(pricing.totalDiscount)}</span>
            </div>
          )}
          <div className="flex justify-between text-muted-foreground">
            <span>Delivery Fee ({pricing.deliveryDistanceKm.toFixed(1)} km)</span>
            <span className="tabular-nums">
              {pricing.deliveryFeeCharged === 0
                ? "Free (Campaign)"
                : formatCurrency(pricing.deliveryFeeCharged)}
            </span>
          </div>
          <div className="flex justify-between text-muted-foreground">
            <span>VAT / Tax</span>
            <span className="tabular-nums">{formatCurrency(pricing.tax)}</span>
          </div>
          {pricing.tip > 0 && (
            <div className="flex justify-between text-muted-foreground">
              <span>Rider Tip</span>
              <span className="tabular-nums">{formatCurrency(pricing.tip)}</span>
            </div>
          )}
          <div className="flex justify-between border-t border-border pt-2 text-sm font-bold text-foreground">
            <span>Order Total</span>
            <span className="tabular-nums">{formatCurrency(pricing.grandTotal)}</span>
          </div>
        </div>
      )}
    </div>
  );
};

export default GroupReceiptBreakdown;
