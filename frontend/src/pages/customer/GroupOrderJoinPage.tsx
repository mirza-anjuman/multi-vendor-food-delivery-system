import React, { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  LogIn,
  ShieldCheck,
  Store,
  UserPlus,
  Users,
} from "lucide-react";
import { GroupCountdownTimer } from "@/components/group/GroupCountdownTimer";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { useAuth } from "@/contexts/AuthContext";
import { setPendingRedirect } from "@/hooks/useAuthRedirect";
import { toast } from "@/lib/toast";
import groupOrderService from "@/services/groupOrderService";
import type { GroupPublicPreview } from "@/types/groupOrder";
import { formatCurrency } from "@/utils/format";

const GroupOrderJoinPage: React.FC = () => {
  const { code: routeCode } = useParams<{ code?: string }>();
  const navigate = useNavigate();
  const { isAuthenticated, user, isLoading: authLoading } = useAuth();

  const normalizedRouteCode = routeCode?.trim().toUpperCase() || "";
  const [manualCode, setManualCode] = useState(normalizedRouteCode);
  const [manualError, setManualError] = useState<string | null>(null);

  const [preview, setPreview] = useState<GroupPublicPreview | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [loading, setLoading] = useState(Boolean(normalizedRouteCode));
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  const loadPreview = useCallback(async (inviteCode: string) => {
    setLoading(true);
    setError(null);
    const res = await groupOrderService.getPreview(inviteCode);
    if (res.success && res.data?.preview) {
      const p = res.data.preview;
      setPreview(p);
      setServerOffsetMs(Date.parse(p.serverNow) - Date.now());
    } else {
      setPreview(null);
      setError(res.message || "We could not find a group order with that code.");
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (normalizedRouteCode) {
      setManualCode(normalizedRouteCode);
      void loadPreview(normalizedRouteCode);
    } else {
      setPreview(null);
      setLoading(false);
      setError(null);
    }
  }, [normalizedRouteCode, loadPreview]);

  const handleCodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (cleaned.length !== 6) {
      setManualError("Enter a valid 6-character invite code.");
      return;
    }
    setManualError(null);
    navigate(`/group/join/${cleaned}`);
  };

  const goToAuth = (target: "login" | "register") => {
    const dest = `/group/join/${normalizedRouteCode}`;
    setPendingRedirect(dest);
    navigate(`/${target}?redirect=${encodeURIComponent(dest)}`);
  };

  const handleJoin = async () => {
    if (!normalizedRouteCode) return;
    setJoining(true);
    try {
      const res = await groupOrderService.joinGroupCart(normalizedRouteCode);
      if (!res.success || !res.data) {
        toast.error("Could not join group order", {
          description: res.message || "Please try again.",
        });
        await loadPreview(normalizedRouteCode);
        return;
      }
      toast.success("Joined group order!", {
        description: `Welcome to ${res.data.groupCart.restaurantName}.`,
      });
      navigate(`/group/${res.data.groupCart.inviteCode}`, { replace: true });
    } finally {
      setJoining(false);
    }
  };

  // No code in URL -> invite code entry screen
  if (!normalizedRouteCode) {
    return (
      <div className="mx-auto max-w-md px-4 py-12">
        <Card className="rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="text-center space-y-2">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-orange-100 text-orange-600">
              <Users className="h-7 w-7" aria-hidden="true" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              Join a Group Order
            </h1>
            <p className="text-sm text-muted-foreground">
              Enter the 6-character invite code shared by your host to add your items.
            </p>
          </div>

          <form onSubmit={handleCodeSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="invite-code-entry">Invite code</Label>
              <Input
                id="invite-code-entry"
                value={manualCode}
                onChange={(e) => {
                  setManualCode(e.target.value.toUpperCase().slice(0, 6));
                  if (manualError) setManualError(null);
                }}
                placeholder="K7M4XP"
                maxLength={6}
                autoComplete="off"
                className="h-12 text-center font-mono text-xl font-bold tracking-[0.3em] uppercase"
              />
              {manualError && (
                <p role="alert" className="text-xs font-medium text-red-600">
                  {manualError}
                </p>
              )}
            </div>

            <Button type="submit" variant="brand" size="lg" className="w-full">
              Find Group Order
              <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
            </Button>
          </form>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-lg px-4 py-10">
      {loading || authLoading ? (
        <Card className="rounded-2xl p-6 space-y-4" role="status" aria-label="Loading invite preview">
          <div className="flex items-center gap-3">
            <Skeleton className="h-14 w-14 rounded-xl" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-5 w-48" />
              <Skeleton className="h-4 w-32" />
            </div>
          </div>
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-11 w-full rounded-xl" />
        </Card>
      ) : error || !preview ? (
        <ErrorState
          title="Group order not found"
          description={error || "Check the invite code and try again."}
          onRetry={() => void loadPreview(normalizedRouteCode)}
          secondaryAction={{
            label: "Enter another code",
            onClick: () => navigate("/group/join"),
          }}
        />
      ) : (
        <Card className="rounded-2xl p-6 sm:p-8 space-y-6">
          {/* Header */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              {preview.restaurantLogo ? (
                <img
                  src={preview.restaurantLogo}
                  alt={preview.restaurantName}
                  className="h-14 w-14 shrink-0 rounded-xl object-cover border border-border"
                />
              ) : (
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-orange-100 text-orange-600">
                  <Store className="h-7 w-7" aria-hidden="true" />
                </div>
              )}
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wide text-orange-600">
                  Order Together Invite
                </p>
                <h1 className="break-words text-xl font-bold leading-snug text-foreground">
                  {preview.restaurantName}
                </h1>
                <p className="text-xs text-muted-foreground">
                  Hosted by <span className="font-semibold text-foreground">{preview.hostFirstName}</span> · Code{" "}
                  <span className="font-mono font-bold text-foreground">{preview.inviteCode}</span>
                </p>
              </div>
            </div>

            <StatusBadge status={preview.status} />
          </div>

          {/* Group metadata */}
          <div className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-muted/30 p-3.5 text-xs">
            <div>
              <span className="text-muted-foreground block">Participants</span>
              <span className="font-bold text-foreground text-sm">
                {preview.participantCount} / {preview.maxParticipants}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground block">Per-person cap</span>
              <span className="font-bold text-foreground text-sm">
                {preview.perPersonCap !== undefined
                  ? formatCurrency(preview.perPersonCap)
                  : "No cap"}
              </span>
            </div>
          </div>

          {preview.status === "OPEN" && preview.deadlineAt && (
            <div className="flex justify-center">
              <GroupCountdownTimer
                targetIso={preview.deadlineAt}
                serverOffsetMs={serverOffsetMs}
                label="Ordering closes in"
                onExpired={() => void loadPreview(normalizedRouteCode)}
              />
            </div>
          )}

          {/* Non-open status info */}
          {preview.status !== "OPEN" && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" aria-hidden="true" />
              <p>
                {preview.status === "EXPIRED"
                  ? "This group order has expired. If you were already a participant, sign in to view the summary and refund status."
                  : preview.status === "CANCELLED"
                    ? "This group order was cancelled. Existing participants can sign in to view refund details."
                    : preview.status === "PLACED"
                      ? "This group order has already been placed. Existing participants can sign in to view order status and receipts."
                      : "This group cart is locked and no longer accepting new members. Existing participants can still enter to view or pay their share."}
              </p>
            </div>
          )}

          {/* Auth & Join CTA */}
          {!isAuthenticated || !user ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 rounded-xl bg-muted/50 px-3.5 py-2.5 text-xs text-muted-foreground">
                <ShieldCheck className="h-4 w-4 shrink-0 text-orange-600" aria-hidden="true" />
                <span>
                  Log in or sign up to join this group order. Your invite code{" "}
                  <span className="font-mono font-bold text-foreground">{preview.inviteCode}</span>{" "}
                  will be saved automatically.
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <Button
                  type="button"
                  variant="brand"
                  size="lg"
                  onClick={() => goToAuth("login")}
                >
                  <LogIn className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Log in to Join
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => goToAuth("register")}
                >
                  <UserPlus className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Sign up to Join
                </Button>
              </div>
            </div>
          ) : user.role !== "customer" ? (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-700">
              Group orders are only available for customer accounts. Please sign in with a customer account to join.
            </div>
          ) : (
            <div className="space-y-2.5">
              <Button
                type="button"
                variant="brand"
                size="lg"
                className="w-full"
                loading={joining}
                loadingText="Joining…"
                onClick={() => void handleJoin()}
              >
                {preview.status === "OPEN"
                  ? "Join Group Order"
                  : "Open Group Order (Participants Only)"}
                <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full text-muted-foreground"
                onClick={() => navigate("/group")}
              >
                View my group orders
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
};

export default GroupOrderJoinPage;
