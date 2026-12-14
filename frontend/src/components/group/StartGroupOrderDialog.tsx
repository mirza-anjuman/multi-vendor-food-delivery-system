import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Users, Clock, ShieldCheck, ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/contexts/AuthContext";
import { useCart } from "@/contexts/CartContext";
import { setPendingRedirect } from "@/hooks/useAuthRedirect";
import { toast } from "@/lib/toast";
import groupOrderService from "@/services/groupOrderService";

export interface StartGroupOrderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restaurantId: string;
  restaurantName: string;
  /** Pre-check copying personal cart items when launched from CartPage */
  defaultCopyPersonalCart?: boolean;
}

const DEADLINE_OPTIONS: Array<{ label: string; minutes: number | null }> = [
  { label: "No deadline", minutes: null },
  { label: "15 minutes", minutes: 15 },
  { label: "30 minutes", minutes: 30 },
  { label: "1 hour", minutes: 60 },
  { label: "2 hours", minutes: 120 },
  { label: "4 hours", minutes: 240 },
];

export const StartGroupOrderDialog: React.FC<StartGroupOrderDialogProps> = ({
  open,
  onOpenChange,
  restaurantId,
  restaurantName,
  defaultCopyPersonalCart = false,
}) => {
  const navigate = useNavigate();
  const { isAuthenticated, user } = useAuth();
  const { items: personalCartItems } = useCart();

  const matchingPersonalCount = useMemo(
    () =>
      personalCartItems
        .filter((i) => i.restaurantId === restaurantId)
        .reduce((sum, i) => sum + i.quantity, 0),
    [personalCartItems, restaurantId],
  );

  const [deadlineMinutes, setDeadlineMinutes] = useState<number | null>(30);
  const [capInput, setCapInput] = useState("");
  const [maxParticipantsInput, setMaxParticipantsInput] = useState("12");
  const [copyFromCart, setCopyFromCart] = useState(
    defaultCopyPersonalCart && matchingPersonalCount > 0,
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!isAuthenticated || !user) {
      const returnPath = `/restaurants/${restaurantId}`;
      setPendingRedirect(returnPath);
      onOpenChange(false);
      navigate(`/login?redirect=${encodeURIComponent(returnPath)}`);
      return;
    }

    const parsedCap = capInput.trim() ? Number(capInput.trim()) : undefined;
    if (parsedCap !== undefined && (!Number.isFinite(parsedCap) || parsedCap <= 0)) {
      setErrorMsg("Enter a valid positive amount in ৳ for the per-person cap.");
      return;
    }

    const parsedMax = Number(maxParticipantsInput);
    if (!Number.isInteger(parsedMax) || parsedMax < 2 || parsedMax > 20) {
      setErrorMsg("Max participants must be a whole number between 2 and 20.");
      return;
    }

    const deadlineAt =
      deadlineMinutes !== null
        ? new Date(Date.now() + deadlineMinutes * 60_000).toISOString()
        : undefined;

    setSubmitting(true);
    try {
      const res = await groupOrderService.createGroupCart({
        restaurantId,
        deadlineAt,
        perPersonCap: parsedCap,
        maxParticipants: parsedMax,
        copyFromPersonalCart: matchingPersonalCount > 0 && copyFromCart,
      });

      if (!res.success || !res.data) {
        setErrorMsg(res.message || "Could not start group order.");
        return;
      }

      toast.success("Group order started!", {
        description: `Share invite code ${res.data.groupCart.inviteCode} with your group.`,
      });
      onOpenChange(false);
      navigate(`/group/${res.data.groupCart.inviteCode}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md rounded-2xl">
        <DialogHeader>
          <div className="mb-2 flex h-11 w-11 items-center justify-center rounded-xl bg-orange-100 text-orange-600">
            <Users className="h-5 w-5" aria-hidden="true" />
          </div>
          <DialogTitle>Order Together</DialogTitle>
          <DialogDescription>
            Start a shared group cart for{" "}
            <span className="font-semibold text-foreground">{restaurantName}</span>.
            Invite friends to add their own items and choose Host Pays All or Split Bill at checkout.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Order deadline */}
          <div className="space-y-2">
            <Label className="flex items-center gap-1.5 text-sm font-medium">
              <Clock className="h-3.5 w-3.5 text-orange-600" aria-hidden="true" />
              Ordering deadline (optional)
            </Label>
            <div className="grid grid-cols-3 gap-2">
              {DEADLINE_OPTIONS.map((opt) => {
                const active = deadlineMinutes === opt.minutes;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => setDeadlineMinutes(opt.minutes)}
                    className={`min-h-[40px] rounded-xl border px-2.5 py-2 text-xs font-medium transition-colors ${
                      active
                        ? "border-orange-500 bg-orange-50 text-orange-700"
                        : "border-border bg-background text-muted-foreground hover:border-orange-300"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              When the deadline ends, the cart locks automatically so you can check out.
            </p>
          </div>

          {/* Per-person cap & max participants */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="group-cap-input" className="flex items-center gap-1.5 text-sm">
                <ShieldCheck className="h-3.5 w-3.5 text-orange-600" aria-hidden="true" />
                Per-person cap (৳)
              </Label>
              <Input
                id="group-cap-input"
                type="number"
                min="1"
                max="100000"
                step="1"
                placeholder="No limit"
                value={capInput}
                onChange={(e) => setCapInput(e.target.value)}
                disabled={submitting}
              />
              <p className="text-[11px] text-muted-foreground">
                Applies to each person&apos;s item subtotal (excl. fees &amp; tax).
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="group-max-participants" className="text-sm">
                Max participants
              </Label>
              <Input
                id="group-max-participants"
                type="number"
                min="2"
                max="20"
                step="1"
                value={maxParticipantsInput}
                onChange={(e) => setMaxParticipantsInput(e.target.value)}
                disabled={submitting}
              />
              <p className="text-[11px] text-muted-foreground">
                Between 2 and 20 members (default 12).
              </p>
            </div>
          </div>

          {/* Copy items from personal cart */}
          {matchingPersonalCount > 0 && (
            <label
              htmlFor="copy-personal-cart"
              className="flex cursor-pointer items-start gap-3 rounded-xl border border-orange-200 bg-orange-50/60 p-3"
            >
              <Checkbox
                id="copy-personal-cart"
                checked={copyFromCart}
                onCheckedChange={(checked) => setCopyFromCart(Boolean(checked))}
                className="mt-0.5"
                disabled={submitting}
              />
              <div className="space-y-0.5">
                <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <ShoppingBag className="h-3.5 w-3.5 text-orange-600" aria-hidden="true" />
                  Copy {matchingPersonalCount}{" "}
                  {matchingPersonalCount === 1 ? "item" : "items"} from my cart
                </span>
                <p className="text-xs text-muted-foreground">
                  Your personal cart will stay untouched.
                </p>
              </div>
            </label>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
            >
              {errorMsg}
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="brand"
              loading={submitting}
              loadingText="Starting…"
            >
              Start Group Order
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default StartGroupOrderDialog;
