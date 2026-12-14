import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Banknote,
  CreditCard,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  Tag,
  Truck,
  Users,
} from "lucide-react";
import { AddressDialog } from "@/components/AddressDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useBlockingLoader } from "@/contexts/LoadingContext";
import { toast } from "@/lib/toast";
import groupOrderService from "@/services/groupOrderService";
import userService, { type UserAddress } from "@/services/userService";
import type {
  GroupCheckoutQuote,
  GroupPaymentMode,
  StartGroupCheckoutResponse,
} from "@/types/groupOrder";
import { formatCurrency } from "@/utils/format";

export interface GroupCheckoutPanelProps {
  inviteCode: string;
  onCheckoutStarted: (data: StartGroupCheckoutResponse) => void;
}

const HOST_ONLINE_METHODS = [
  { id: "bkash", label: "bKash" },
  { id: "nagad", label: "Nagad" },
  { id: "rocket", label: "Rocket" },
  { id: "upay", label: "Upay" },
  { id: "card", label: "Card" },
  { id: "cash_on_delivery", label: "Cash on Delivery" },
] as const;

type HostMethod = (typeof HOST_ONLINE_METHODS)[number]["id"];

const TIP_PRESETS = [0, 20, 50, 100];

export const GroupCheckoutPanel: React.FC<GroupCheckoutPanelProps> = ({
  inviteCode,
  onCheckoutStarted,
}) => {
  const { run: runBlocking } = useBlockingLoader();

  const [addresses, setAddresses] = useState<UserAddress[]>([]);
  const [loadingAddresses, setLoadingAddresses] = useState(true);
  const [selectedAddressId, setSelectedAddressId] = useState<string>("");
  const [addressDialogOpen, setAddressDialogOpen] = useState(false);

  const [paymentMode, setPaymentMode] = useState<GroupPaymentMode>("split_bill");
  const [hostPaymentMethod, setHostPaymentMethod] = useState<HostMethod>("bkash");
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<string | undefined>(undefined);
  const [tipAmount, setTipAmount] = useState<number>(0);
  const [specialInstructions, setSpecialInstructions] = useState("");

  const [quote, setQuote] = useState<GroupCheckoutQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const loadAddresses = useCallback(async () => {
    setLoadingAddresses(true);
    const res = await userService.getProfile();
    if (res.success && res.data?.user?.addresses) {
      const list = res.data.user.addresses;
      setAddresses(list);
      setSelectedAddressId((prev) => {
        if (prev && list.some((a) => a._id === prev)) return prev;
        const def = list.find((a) => a.isDefault) || list[0];
        return def?._id || "";
      });
    }
    setLoadingAddresses(false);
  }, []);

  useEffect(() => {
    void loadAddresses();
  }, [loadAddresses]);

  const selectedAddress = addresses.find((a) => a._id === selectedAddressId) || null;

  const fetchQuote = useCallback(
    async (addr: UserAddress, coupon?: string, tip = 0) => {
      setQuoting(true);
      setQuoteError(null);
      const res = await groupOrderService.quoteCheckout(inviteCode, {
        deliveryAddress: {
          street: addr.street,
          apartment: addr.apartment || undefined,
          area: addr.area,
          district: addr.district,
          coordinates: {
            latitude: addr.coordinates.latitude,
            longitude: addr.coordinates.longitude,
          },
        },
        couponCode: coupon || undefined,
        tipAmount: tip,
      });

      if (res.success && res.data) {
        setQuote(res.data);
      } else {
        setQuote(null);
        setQuoteError(res.message || "Could not calculate delivery fee and split.");
      }
      setQuoting(false);
    },
    [inviteCode],
  );

  useEffect(() => {
    if (!selectedAddress) return;
    void fetchQuote(selectedAddress, appliedCoupon, tipAmount);
  }, [selectedAddress, appliedCoupon, tipAmount, fetchQuote]);

  const handleApplyCoupon = () => {
    const cleaned = couponInput.trim().toUpperCase();
    setAppliedCoupon(cleaned || undefined);
  };

  const handleStartCheckout = async () => {
    if (!selectedAddress || !quote) return;
    setStarting(true);
    try {
      const res = await runBlocking(
        () =>
          groupOrderService.startCheckout(inviteCode, {
            deliveryAddress: {
              street: selectedAddress.street,
              apartment: selectedAddress.apartment || undefined,
              area: selectedAddress.area,
              district: selectedAddress.district,
              coordinates: {
                latitude: selectedAddress.coordinates.latitude,
                longitude: selectedAddress.coordinates.longitude,
              },
            },
            paymentMode,
            hostPaymentMethod:
              paymentMode === "host_pays" ? hostPaymentMethod : undefined,
            couponCode: appliedCoupon,
            tipAmount,
            specialInstructions: specialInstructions.trim() || undefined,
            quoteSignature: quote.quoteSignature,
            expectedChargedFee: quote.pricing.deliveryFeeCharged,
          }),
        {
          message:
            paymentMode === "host_pays" && hostPaymentMethod === "cash_on_delivery"
              ? "Placing your group order…"
              : "Freezing shares & starting payment window…",
          allowCancel: false,
        },
      );

      if (!res.success || !res.data) {
        if (res.statusCode === 409) {
          toast.info("Delivery quote updated", {
            description:
              res.message || "Re-quoting latest delivery fee. Please review and confirm.",
          });
          await fetchQuote(selectedAddress, appliedCoupon, tipAmount);
          return;
        }
        toast.error("Could not start checkout", {
          description: res.message || "Please try again.",
        });
        return;
      }

      if (res.data.cancelled) {
        toast.error("Group order cancelled", {
          description: res.data.reason || "Item or restaurant availability changed.",
        });
      } else if (res.data.order) {
        toast.success("Group order placed!", {
          description: `Order #${res.data.order.orderNumber} sent to the kitchen.`,
        });
      } else {
        toast.success("Payment window open!", {
          description:
            paymentMode === "split_bill"
              ? "Everyone can now pay their share."
              : "Complete your payment to send the order to the kitchen.",
        });
      }
      onCheckoutStarted(res.data);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="rounded-2xl border border-orange-200 bg-card p-4 sm:p-6 space-y-6">
      <div>
        <h2 className="text-lg font-bold text-foreground">Host Checkout Setup</h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          Your full delivery address stays private — other participants only see the area and district.
        </p>
      </div>

      {/* 1. Delivery Address */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <Label className="flex items-center gap-1.5 text-sm font-semibold">
            <MapPin className="h-4 w-4 text-orange-600" aria-hidden="true" />
            Delivery Address
          </Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAddressDialogOpen(true)}
          >
            <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
            Add Address
          </Button>
        </div>

        {loadingAddresses ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground py-3">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading saved addresses…
          </div>
        ) : addresses.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-4 text-center space-y-2">
            <p className="text-sm text-muted-foreground">
              Add a delivery address to calculate the road delivery fee.
            </p>
            <Button
              type="button"
              variant="brand"
              size="sm"
              onClick={() => setAddressDialogOpen(true)}
            >
              Add Delivery Address
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {addresses.map((addr) => {
              const active = addr._id === selectedAddressId;
              return (
                <button
                  key={addr._id}
                  type="button"
                  onClick={() => setSelectedAddressId(addr._id)}
                  className={`rounded-xl border p-3 text-left transition-all ${
                    active
                      ? "border-orange-500 bg-orange-50/70 ring-1 ring-orange-500"
                      : "border-border hover:border-orange-300"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wide text-orange-700">
                      {addr.type}
                    </span>
                    {addr.isDefault && (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        Default
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm font-semibold text-foreground line-clamp-1">
                    {addr.street}
                    {addr.apartment ? `, ${addr.apartment}` : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {addr.area}, {addr.district}
                  </p>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 2. Payment Mode */}
      <div className="space-y-3">
        <Label className="flex items-center gap-1.5 text-sm font-semibold">
          <CreditCard className="h-4 w-4 text-orange-600" aria-hidden="true" />
          Who Pays?
        </Label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setPaymentMode("split_bill")}
            className={`rounded-xl border p-3.5 text-left transition-all ${
              paymentMode === "split_bill"
                ? "border-orange-500 bg-orange-50/70 ring-1 ring-orange-500"
                : "border-border hover:border-orange-300"
            }`}
          >
            <div className="flex items-center gap-2 font-semibold text-sm text-foreground">
              <Users className="h-4 w-4 text-orange-600" aria-hidden="true" />
              Split Bill
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Everyone pays their own items plus a proportional share of tax, delivery fee, and discounts. Online payment only (no COD).
            </p>
          </button>

          <button
            type="button"
            onClick={() => setPaymentMode("host_pays")}
            className={`rounded-xl border p-3.5 text-left transition-all ${
              paymentMode === "host_pays"
                ? "border-orange-500 bg-orange-50/70 ring-1 ring-orange-500"
                : "border-border hover:border-orange-300"
            }`}
          >
            <div className="flex items-center gap-2 font-semibold text-sm text-foreground">
              <Banknote className="h-4 w-4 text-orange-600" aria-hidden="true" />
              Host Pays All
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Pay the entire group order yourself via online payment or Cash on Delivery, with a per-person itemised receipt.
            </p>
          </button>
        </div>

        {paymentMode === "split_bill" && (
          <p className="rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
            Split Bill requires online payment (bKash, Nagad, Rocket, Upay, or Card). Cash on Delivery is unavailable for split bills. You can also cover any friend&apos;s unpaid share once payment opens.
          </p>
        )}

        {paymentMode === "host_pays" && (
          <div className="space-y-2 pt-1">
            <Label className="text-xs font-semibold text-muted-foreground">
              Host payment method
            </Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {HOST_ONLINE_METHODS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setHostPaymentMethod(m.id)}
                  className={`min-h-[40px] rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                    hostPaymentMethod === m.id
                      ? "border-orange-500 bg-orange-50 text-orange-700"
                      : "border-border bg-background text-foreground hover:border-orange-300"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 3. Coupon, Tip & Instructions */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="group-coupon-input" className="flex items-center gap-1.5 text-xs font-semibold">
            <Tag className="h-3.5 w-3.5 text-orange-600" aria-hidden="true" />
            Promo / Coupon code (optional)
          </Label>
          <div className="flex gap-2">
            <Input
              id="group-coupon-input"
              value={couponInput}
              onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
              placeholder="ENTER CODE"
              className="uppercase font-mono text-xs"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleApplyCoupon}
              disabled={quoting}
            >
              Apply
            </Button>
          </div>
          {appliedCoupon && (
            <p className="text-[11px] text-emerald-700 font-medium">
              Applied: {appliedCoupon}{" "}
              <button
                type="button"
                className="underline ml-1 text-muted-foreground"
                onClick={() => {
                  setCouponInput("");
                  setAppliedCoupon(undefined);
                }}
              >
                Remove
              </button>
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Rider Tip (optional)</Label>
          <div className="flex flex-wrap gap-1.5">
            {TIP_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setTipAmount(preset)}
                className={`min-h-[38px] rounded-xl border px-3 text-xs font-semibold tabular-nums transition-colors ${
                  tipAmount === preset
                    ? "border-orange-500 bg-orange-50 text-orange-700"
                    : "border-border bg-background text-foreground hover:border-orange-300"
                }`}
              >
                {preset === 0 ? "No tip" : formatCurrency(preset)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="group-order-instructions" className="text-xs font-semibold">
          Delivery / kitchen instructions (optional)
        </Label>
        <Textarea
          id="group-order-instructions"
          rows={2}
          maxLength={500}
          placeholder="Gate code, drop-off note, or packing request…"
          value={specialInstructions}
          onChange={(e) => setSpecialInstructions(e.target.value)}
          className="resize-none"
        />
      </div>

      {/* 4. Live Server Quote Preview */}
      {quoting ? (
        <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/30 p-4 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-orange-600" />
          Calculating live delivery fee and exact shares on server…
        </div>
      ) : quoteError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-700"
        >
          <span className="flex items-center gap-1.5 font-medium">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            {quoteError}
          </span>
          {selectedAddress && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void fetchQuote(selectedAddress, appliedCoupon, tipAmount)}
            >
              <RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
              Retry Quote
            </Button>
          )}
        </div>
      ) : quote ? (
        <div className="rounded-xl border border-border bg-muted/25 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5 font-semibold text-foreground">
              <Truck className="h-4 w-4 text-orange-600" aria-hidden="true" />
              Server Quote Summary
            </span>
            <span>
              {quote.pricing.deliveryDistanceKm.toFixed(1)} km · ~
              {quote.pricing.deliveryDurationMin} min
              {quote.pricing.deliveryIsEstimate ? " (est.)" : ""}
            </span>
          </div>

          <div className="space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Items Subtotal</span>
              <span className="font-medium tabular-nums">
                {formatCurrency(quote.pricing.subtotal)}
              </span>
            </div>
            {quote.pricing.totalDiscount > 0 && (
              <div className="flex justify-between text-emerald-700">
                <span>Offers / Coupon Discount</span>
                <span className="font-medium tabular-nums">
                  -{formatCurrency(quote.pricing.totalDiscount)}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-muted-foreground">
                Delivery Fee
                {quote.pricing.deliveryCampaignSnapshot?.name
                  ? ` (${quote.pricing.deliveryCampaignSnapshot.name})`
                  : ""}
              </span>
              <span className="font-medium tabular-nums">
                {quote.pricing.deliveryFeeDiscount > 0 && (
                  <span className="mr-1.5 line-through text-muted-foreground">
                    {formatCurrency(quote.pricing.deliveryFeeOriginal)}
                  </span>
                )}
                {quote.pricing.deliveryFeeCharged === 0
                  ? "Free"
                  : formatCurrency(quote.pricing.deliveryFeeCharged)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Tax (5%)</span>
              <span className="font-medium tabular-nums">
                {formatCurrency(quote.pricing.tax)}
              </span>
            </div>
            {quote.pricing.tip > 0 && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Rider Tip</span>
                <span className="font-medium tabular-nums">
                  {formatCurrency(quote.pricing.tip)}
                </span>
              </div>
            )}
            <div className="flex justify-between border-t border-border pt-2 text-sm font-bold text-foreground">
              <span>Grand Total</span>
              <span className="tabular-nums">
                {formatCurrency(quote.pricing.grandTotal)}
              </span>
            </div>
          </div>

          {/* Exact per-person split preview */}
          {paymentMode === "split_bill" && quote.breakdowns.length > 0 && (
            <div className="border-t border-border pt-2.5 space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Server-calculated shares (exact sum)
              </p>
              {quote.breakdowns.map((b) => (
                <div
                  key={b.participantUserId}
                  className="flex items-center justify-between text-xs"
                >
                  <span className="text-foreground font-medium">
                    {b.participantName}
                  </span>
                  <span className="tabular-nums font-semibold text-foreground">
                    {b.isWaived ? "৳0.00 (no items)" : formatCurrency(b.total)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <Button
        type="button"
        variant="brand"
        size="lg"
        className="w-full"
        disabled={!selectedAddress || !quote || quoting}
        loading={starting}
        loadingText="Starting checkout…"
        onClick={() => void handleStartCheckout()}
      >
        {paymentMode === "host_pays" && hostPaymentMethod === "cash_on_delivery"
          ? `Place Group Order (${quote ? formatCurrency(quote.pricing.grandTotal) : "COD"})`
          : paymentMode === "host_pays"
            ? `Lock & Pay Full Order (${quote ? formatCurrency(quote.pricing.grandTotal) : ""})`
            : `Freeze Shares & Start Split Payment`}
      </Button>

      <AddressDialog
        open={addressDialogOpen}
        onOpenChange={setAddressDialogOpen}
        address={null}
        onSuccess={loadAddresses}
      />
    </div>
  );
};

export default GroupCheckoutPanel;
