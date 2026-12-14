import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Link2,
  Lock,
  LogOut,
  MapPin,
  Minus,
  Plus,
  RefreshCw,
  Settings2,
  ShoppingBag,
  Store,
  Trash2,
  Unlock,
  WifiOff,
  XCircle,
} from "lucide-react";
import { GroupCheckoutPanel } from "@/components/group/GroupCheckoutPanel";
import { GroupCountdownTimer } from "@/components/group/GroupCountdownTimer";
import { GroupMenuBrowser } from "@/components/group/GroupMenuBrowser";
import { GroupParticipantList } from "@/components/group/GroupParticipantList";
import { GroupReceiptBreakdown } from "@/components/group/GroupReceiptBreakdown";
import { GroupSplitPaymentBoard } from "@/components/group/GroupSplitPaymentBoard";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/EmptyState";
import { FoodImage } from "@/components/ui/FoodImage";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Link } from "@/components/ui/Link";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { useAuth } from "@/contexts/AuthContext";
import { useSocket } from "@/hooks/useSocket";
import { toast } from "@/lib/toast";
import groupOrderService from "@/services/groupOrderService";
import type {
  AddGroupItemPayload,
  GroupCartSocketEvent,
  GroupCartView,
  GroupParticipant,
} from "@/types/groupOrder";
import { formatCurrency } from "@/utils/format";

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

const GroupOrderRoomPage: React.FC = () => {
  const { code: routeCode } = useParams<{ code: string }>();
  const inviteCode = (routeCode || "").trim().toUpperCase();
  const navigate = useNavigate();
  const { user } = useAuth();
  const {
    socket,
    isConnected,
    connectionFailed,
    reconnectCount,
    joinGroupCartRoom,
    leaveGroupCartRoom,
  } = useSocket();

  const [view, setView] = useState<GroupCartView | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorStatusCode, setErrorStatusCode] = useState<number | undefined>();
  const [staleConflictMsg, setStaleConflictMsg] = useState<string | null>(null);
  const [browserOffline, setBrowserOffline] = useState<boolean>(
    typeof navigator !== "undefined" ? !navigator.onLine : false,
  );

  // Action loading flags
  const [addingItemId, setAddingItemId] = useState<string | null>(null);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [togglingReady, setTogglingReady] = useState(false);
  const [locking, setLocking] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);
  const [copiedType, setCopiedType] = useState<"code" | "link" | null>(null);

  // Dialog states
  const [cancelOpen, setCancelOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [kickTarget, setKickTarget] = useState<GroupParticipant | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsCap, setSettingsCap] = useState("");
  const [settingsMax, setSettingsMax] = useState("12");
  const [settingsDeadlineMinutes, setSettingsDeadlineMinutes] = useState<string>("");
  const [savingSettings, setSavingSettings] = useState(false);

  const lastVersionRef = useRef<number>(0);

  const applyView = useCallback((nextView: GroupCartView) => {
    setView(nextView);
    setServerOffsetMs(Date.parse(nextView.serverNow) - Date.now());
    lastVersionRef.current = nextView.groupCart.version;
    setStaleConflictMsg(null);
    setError(null);
    setErrorStatusCode(undefined);
  }, []);

  const fetchGroup = useCallback(
    async (silent = false) => {
      if (!inviteCode) return;
      if (!silent) setLoading(true);
      const res = await groupOrderService.getGroupCart(inviteCode);
      if (res.success && res.data) {
        applyView(res.data);
      } else {
        if (!silent) {
          setError(res.message || "Could not load group order.");
          setErrorStatusCode(res.statusCode);
        }
      }
      if (!silent) setLoading(false);
    },
    [inviteCode, applyView],
  );

  // Initial fetch
  useEffect(() => {
    void fetchGroup(false);
  }, [fetchGroup]);

  const groupCartId = view?.groupCart._id;

  // Join Socket.IO room & listen for server-driven updates
  useEffect(() => {
    if (!inviteCode || !groupCartId) return;
    joinGroupCartRoom(inviteCode);
    return () => {
      leaveGroupCartRoom(inviteCode);
    };
  }, [inviteCode, groupCartId, joinGroupCartRoom, leaveGroupCartRoom]);

  useEffect(() => {
    if (!socket || !inviteCode) return;

    const handleGroupUpdate = (evt: GroupCartSocketEvent) => {
      if (evt.inviteCode?.toUpperCase() !== inviteCode) return;
      if (evt.version > lastVersionRef.current || evt.eventType) {
        void fetchGroup(true);
      }
    };

    socket.on("groupCart:updated", handleGroupUpdate);
    return () => {
      socket.off("groupCart:updated", handleGroupUpdate);
    };
  }, [socket, inviteCode, fetchGroup]);

  // Mandatory refetch on Socket.IO reconnect so client state never drifts
  useEffect(() => {
    if (reconnectCount > 0 && inviteCode) {
      void fetchGroup(true);
    }
  }, [reconnectCount, inviteCode, fetchGroup]);

  // Also refetch immediately when browser network comes back online
  useEffect(() => {
    if (!inviteCode) return;
    const handleOnline = () => {
      setBrowserOffline(false);
      void fetchGroup(true);
    };
    const handleOffline = () => {
      setBrowserOffline(true);
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [inviteCode, fetchGroup]);

  const handleMutationError = useCallback(
    (res: { message?: string; statusCode?: number }, fallback: string) => {
      const msg = res.message || fallback;
      if (res.statusCode === 409) {
        setStaleConflictMsg(msg);
        toast.info("Group cart updated by someone else", { description: msg });
        void fetchGroup(true);
      } else {
        toast.error("Action failed", { description: msg });
      }
    },
    [fetchGroup],
  );

  const handleCopy = async (kind: "code" | "link") => {
    if (!view) return;
    const text =
      kind === "code"
        ? view.groupCart.inviteCode
        : `${window.location.origin}/group/join/${view.groupCart.inviteCode}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedType(kind);
      toast.success(kind === "code" ? "Invite code copied" : "Invite link copied");
      window.setTimeout(() => setCopiedType(null), 2000);
    } catch {
      toast.error("Could not copy to clipboard");
    }
  };

  const handleAddItem = useCallback(
    async (payload: AddGroupItemPayload): Promise<boolean> => {
      if (!inviteCode) return false;
      setAddingItemId(payload.menuItemId);
      try {
        const res = await groupOrderService.addItem(inviteCode, payload);
        if (res.success && res.data) {
          applyView(res.data);
          toast.success("Item added to group cart");
          return true;
        }
        handleMutationError(res, "Could not add item.");
        return false;
      } finally {
        setAddingItemId(null);
      }
    },
    [inviteCode, applyView, handleMutationError],
  );

  const handleUpdateQty = async (itemId: string, nextQty: number) => {
    if (!inviteCode) return;
    setBusyItemId(itemId);
    try {
      const res =
        nextQty <= 0
          ? await groupOrderService.removeItem(inviteCode, itemId)
          : await groupOrderService.updateItem(inviteCode, itemId, {
              quantity: nextQty,
            });
      if (res.success && res.data) {
        applyView(res.data);
      } else {
        handleMutationError(res, "Could not update item.");
      }
    } finally {
      setBusyItemId(null);
    }
  };

  const handleRemoveItem = async (itemId: string) => {
    if (!inviteCode) return;
    setBusyItemId(itemId);
    try {
      const res = await groupOrderService.removeItem(inviteCode, itemId);
      if (res.success && res.data) {
        applyView(res.data);
        toast.success("Item removed");
      } else {
        handleMutationError(res, "Could not remove item.");
      }
    } finally {
      setBusyItemId(null);
    }
  };

  const handleToggleReady = async () => {
    if (!view || !inviteCode) return;
    setTogglingReady(true);
    try {
      const nextReady = !view.mySummary.isReady;
      const res = await groupOrderService.setReady(inviteCode, nextReady);
      if (res.success && res.data) {
        applyView(res.data);
        toast.success(
          nextReady ? "Marked as Ready" : "Switched back to Adding items",
        );
      } else {
        handleMutationError(res, "Could not update ready status.");
      }
    } finally {
      setTogglingReady(false);
    }
  };

  const handleLock = async () => {
    if (!inviteCode) return;
    setLocking(true);
    try {
      const res = await groupOrderService.lockGroupCart(inviteCode);
      if (res.success && res.data) {
        applyView(res.data);
        toast.success("Group cart locked", {
          description: "Choose a delivery address and payment option to continue.",
        });
      } else {
        handleMutationError(res, "Could not lock group cart.");
      }
    } finally {
      setLocking(false);
    }
  };

  const handleUnlock = async () => {
    if (!inviteCode) return;
    setUnlocking(true);
    try {
      const res = await groupOrderService.unlockGroupCart(inviteCode);
      if (res.success && res.data) {
        applyView(res.data);
        toast.success("Group cart unlocked", {
          description: "Participants can edit their items again.",
        });
      } else {
        handleMutationError(res, "Could not unlock group cart.");
      }
    } finally {
      setUnlocking(false);
    }
  };

  const handleCancelGroup = async (reason?: string) => {
    if (!inviteCode) return;
    const res = await groupOrderService.cancelGroupCart(inviteCode, reason);
    if (res.success && res.data) {
      applyView(res.data);
      toast.success("Group order cancelled", {
        description:
          res.data.refundedCount > 0
            ? `${res.data.refundedCount} paid share(s) refunded automatically.`
            : "Everyone has been notified.",
      });
    } else {
      handleMutationError(res, "Could not cancel group order.");
      throw new Error(res.message || "Cancel failed");
    }
  };

  const handleLeaveGroup = async () => {
    if (!inviteCode) return;
    const res = await groupOrderService.leaveGroupCart(inviteCode);
    if (res.success) {
      toast.success("You left the group order");
      navigate("/group", { replace: true });
    } else {
      handleMutationError(res, "Could not leave group order.");
      throw new Error(res.message || "Leave failed");
    }
  };

  const handleKickParticipant = async () => {
    if (!inviteCode || !kickTarget) return;
    setRemovingUserId(kickTarget.userId);
    try {
      const res = await groupOrderService.removeParticipant(
        inviteCode,
        kickTarget.userId,
      );
      if (res.success && res.data) {
        applyView(res.data);
        toast.success(`${kickTarget.name} removed from group order`);
      } else {
        handleMutationError(res, "Could not remove participant.");
      }
    } finally {
      setRemovingUserId(null);
      setKickTarget(null);
    }
  };

  const openSettings = () => {
    if (!view) return;
    setSettingsCap(
      view.groupCart.perPersonCap !== undefined
        ? String(view.groupCart.perPersonCap)
        : "",
    );
    setSettingsMax(String(view.groupCart.maxParticipants));
    setSettingsDeadlineMinutes("");
    setSettingsOpen(true);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteCode) return;
    const capVal = settingsCap.trim() ? Number(settingsCap.trim()) : null;
    if (capVal !== null && (!Number.isFinite(capVal) || capVal <= 0)) {
      toast.error("Invalid per-person cap");
      return;
    }
    const maxVal = Number(settingsMax);
    if (!Number.isInteger(maxVal) || maxVal < 2 || maxVal > 20) {
      toast.error("Max participants must be between 2 and 20");
      return;
    }

    const payload: {
      perPersonCap: number | null;
      maxParticipants: number;
      deadlineAt?: string | null;
    } = {
      perPersonCap: capVal,
      maxParticipants: maxVal,
    };

    if (settingsDeadlineMinutes === "clear") {
      payload.deadlineAt = null;
    } else if (settingsDeadlineMinutes) {
      const mins = Number(settingsDeadlineMinutes);
      if (Number.isFinite(mins) && mins > 0) {
        payload.deadlineAt = new Date(
          Date.now() + serverOffsetMs + mins * 60_000,
        ).toISOString();
      }
    }

    setSavingSettings(true);
    try {
      const res = await groupOrderService.updateSettings(inviteCode, payload);
      if (res.success && res.data) {
        applyView(res.data);
        toast.success("Group settings updated");
        setSettingsOpen(false);
      } else {
        handleMutationError(res, "Could not update settings.");
      }
    } finally {
      setSavingSettings(false);
    }
  };

  const totalItemsSubtotal = useMemo(() => {
    if (!view) return 0;
    if (view.groupCart.frozenPricing) return view.groupCart.frozenPricing.subtotal;
    return (
      view.groupCart.items.reduce((sum, i) => sum + i.lineTotalPaisa, 0) / 100
    );
  }, [view]);

  const currentUserId = view?.mySummary.userId || user?.id || "";

  // ── Loading state ──
  if (loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-8 space-y-6" role="status" aria-label="Loading group order">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2 space-y-4">
            <Skeleton className="h-64 w-full rounded-2xl" />
          </div>
          <div className="space-y-4">
            <Skeleton className="h-48 w-full rounded-2xl" />
            <Skeleton className="h-48 w-full rounded-2xl" />
          </div>
        </div>
      </div>
    );
  }

  // ── Error / Unauthorized / Not Found state ──
  if (error || !view) {
    const isNotParticipant = errorStatusCode === 403;
    return (
      <div className="mx-auto max-w-lg px-4 py-12">
        <ErrorState
          title={
            isNotParticipant
              ? "Join required to view this room"
              : "Could not load group order"
          }
          description={error || "This group order could not be loaded."}
          action={
            isNotParticipant
              ? {
                  label: "Go to Join Page",
                  onClick: () => navigate(`/group/join/${inviteCode}`),
                }
              : {
                  label: "Try Again",
                  onClick: () => void fetchGroup(false),
                }
          }
          secondaryAction={{
            label: "My Group Orders",
            onClick: () => navigate("/group"),
          }}
        />
      </div>
    );
  }

  const { groupCart, shares, participantBreakdowns, mySummary } = view;
  const viewerIsHost = mySummary.isHost;
  const isOpen = groupCart.status === "OPEN";
  const isLocked = groupCart.status === "LOCKED";
  const isAwaitingPayment = groupCart.status === "AWAITING_PAYMENT";
  const isPlaced = groupCart.status === "PLACED";
  const isCancelled = groupCart.status === "CANCELLED";
  const isExpired = groupCart.status === "EXPIRED";
  const isTerminal = isPlaced || isCancelled || isExpired;

  const refundedShares = shares.filter((s) => s.status === "refunded");

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:py-8 space-y-5">
      {/* Top Back + Live Connection Indicator */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" asChild>
          <Link to="/group">
            <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
            My Group Orders
          </Link>
        </Button>

        <div className="flex items-center gap-2">
          {(browserOffline || !isConnected || connectionFailed) && !isTerminal && (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800"
            >
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
              {browserOffline ? "Offline — will resync on reconnect" : "Reconnecting live sync…"}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void fetchGroup(true)}
            aria-label="Refresh group cart"
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            Sync
          </Button>
        </div>
      </div>

      {/* Stale version / 409 conflict banner */}
      {staleConflictMsg && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
            <span>
              <strong className="font-semibold">Cart state changed:</strong>{" "}
              {staleConflictMsg} We refreshed the latest server state for you.
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setStaleConflictMsg(null)}
          >
            Dismiss
          </Button>
        </div>
      )}

      {/* Room Header Card */}
      <Card className="rounded-2xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            {groupCart.restaurantLogo ? (
              <img
                src={groupCart.restaurantLogo}
                alt={groupCart.restaurantName}
                className="h-14 w-14 shrink-0 rounded-xl object-cover border border-border"
              />
            ) : (
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-orange-100 text-orange-600">
                <Store className="h-7 w-7" aria-hidden="true" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="break-words text-xl font-bold leading-snug text-foreground sm:text-2xl">
                  {groupCart.restaurantName}
                </h1>
                <StatusBadge status={groupCart.status} />
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Invite Code:{" "}
                <span className="font-mono font-bold text-foreground">
                  {groupCart.inviteCode}
                </span>
                {groupCart.perPersonCap !== undefined && (
                  <> · Per-person cap: {formatCurrency(groupCart.perPersonCap)}</>
                )}
              </p>
            </div>
          </div>

          {/* Invite Share & Countdown */}
          <div className="flex flex-wrap items-center gap-2">
            {isOpen && groupCart.deadlineAt && (
              <GroupCountdownTimer
                targetIso={groupCart.deadlineAt}
                serverOffsetMs={serverOffsetMs}
                label="Closes in"
                onExpired={() => void fetchGroup(true)}
              />
            )}

            {isOpen && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCopy("code")}
                >
                  {copiedType === "code" ? (
                    <Check className="mr-1.5 h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {groupCart.inviteCode}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCopy("link")}
                >
                  {copiedType === "link" ? (
                    <Check className="mr-1.5 h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Link2 className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Copy Link
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Role action bar */}
        {!isTerminal && (isOpen || viewerIsHost) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3.5">
            <div className="flex flex-wrap items-center gap-2">
              {isOpen && (
                <Button
                  type="button"
                  size="sm"
                  variant={mySummary.isReady ? "outline" : "brand"}
                  loading={togglingReady}
                  onClick={() => void handleToggleReady()}
                  className="min-h-[40px]"
                >
                  <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  {mySummary.isReady ? "Ready (Click to keep adding)" : "Mark Myself Ready"}
                </Button>
              )}

              {viewerIsHost && isOpen && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={openSettings}
                    className="min-h-[40px]"
                  >
                    <Settings2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Settings
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    className="min-h-[40px] bg-gray-900 hover:bg-gray-800 text-white"
                    disabled={groupCart.items.length === 0}
                    loading={locking}
                    loadingText="Locking…"
                    onClick={() => void handleLock()}
                  >
                    <Lock className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Lock Cart &amp; Checkout
                  </Button>
                </>
              )}

              {viewerIsHost && isLocked && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={unlocking}
                  loadingText="Unlocking…"
                  onClick={() => void handleUnlock()}
                  className="min-h-[40px]"
                >
                  <Unlock className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Unlock Cart
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {!viewerIsHost && isOpen && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="min-h-[40px] text-red-600 hover:bg-red-50 hover:text-red-700"
                  onClick={() => setLeaveOpen(true)}
                >
                  <LogOut className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Leave Group
                </Button>
              )}
              {viewerIsHost && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="min-h-[40px] text-red-600 hover:bg-red-50 hover:text-red-700"
                  onClick={() => setCancelOpen(true)}
                >
                  <XCircle className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Cancel Group Order
                </Button>
              )}
            </div>
          </div>
        )}
      </Card>

      {/* Terminal State Banners: PLACED / CANCELLED / EXPIRED */}
      {isPlaced && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-600 mt-0.5" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-emerald-950">
                Group Order Placed &amp; Sent to the Kitchen!
              </h2>
              <p className="text-sm text-emerald-800">
                Everyone can track the live order status and view their own receipt.
              </p>
            </div>
          </div>
          {groupCart.orderId && (
            <Button variant="brand" asChild>
              <Link to={`/orders/${groupCart.orderId}`}>
                Track Order &amp; Receipt
                <ExternalLink className="ml-1.5 h-4 w-4" aria-hidden="true" />
              </Link>
            </Button>
          )}
        </div>
      )}

      {(isCancelled || isExpired) && (
        <div className="rounded-2xl border border-red-200 bg-red-50/70 p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <XCircle className="h-6 w-6 shrink-0 text-red-600 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="text-base font-bold text-red-950">
                  {isExpired ? "Group Order Expired" : "Group Order Cancelled"}
                </h2>
                <p className="text-sm text-red-800">
                  {groupCart.cancelReason ||
                    (isExpired
                      ? "The ordering or payment window ended before completion."
                      : "This group order was cancelled.")}
                </p>
                {refundedShares.length > 0 && (
                  <p className="mt-1 text-xs font-semibold text-red-900">
                    All {refundedShares.length} paid share(s) have been automatically refunded.
                  </p>
                )}
              </div>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link to={`/restaurants/${groupCart.restaurantId}`}>
                Back to Restaurant
              </Link>
            </Button>
          </div>
        </div>
      )}

      {/* Main Responsive 2-Column Layout */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left / Primary Column */}
        <div className="lg:col-span-2 space-y-6">
          {/* OPEN -> Menu Browser */}
          {isOpen && (
            <GroupMenuBrowser
              restaurantId={groupCart.restaurantId}
              disabled={!isOpen}
              perPersonCap={groupCart.perPersonCap}
              mySubtotal={mySummary.itemsSubtotal}
              capRemaining={mySummary.capRemaining}
              addingItemId={addingItemId}
              onAddItem={handleAddItem}
            />
          )}

          {/* LOCKED -> Host Checkout Panel or Guest Waiting Card */}
          {isLocked &&
            (viewerIsHost ? (
              <GroupCheckoutPanel
                inviteCode={groupCart.inviteCode}
                onCheckoutStarted={(data) => {
                  applyView(data);
                  if (data.order?._id) {
                    navigate(`/orders/${data.order._id}`);
                  }
                }}
              />
            ) : (
              <Card className="rounded-2xl border-orange-200 bg-orange-50/40 p-6 text-center space-y-2">
                <Lock className="mx-auto h-8 w-8 text-orange-600" aria-hidden="true" />
                <h2 className="text-base font-bold text-foreground">
                  Cart Locked — Host is Checking Out
                </h2>
                <p className="mx-auto max-w-md text-sm text-muted-foreground">
                  The host is choosing the delivery address and payment mode. Stay on this page — if Split Bill is chosen, your payment button will appear automatically.
                </p>
              </Card>
            ))}

          {/* AWAITING_PAYMENT -> Split / Host Payment Board */}
          {isAwaitingPayment && (
            <GroupSplitPaymentBoard
              groupCart={groupCart}
              shares={shares}
              currentUserId={currentUserId}
              viewerIsHost={viewerIsHost}
              serverOffsetMs={serverOffsetMs}
              onRefresh={() => void fetchGroup(true)}
            />
          )}

          {/* PLACED / CANCELLED / EXPIRED -> Receipt / Refund Breakdown */}
          {isTerminal && (participantBreakdowns.length > 0 || shares.length > 0) && (
            <GroupReceiptBreakdown
              paymentMode={groupCart.paymentMode}
              pricing={groupCart.frozenPricing}
              breakdowns={participantBreakdowns}
              shares={shares}
              currentUserId={currentUserId}
              viewerIsHost={viewerIsHost}
            />
          )}

          {/* Shared Cart Items Card (always visible so everyone sees every item + who added it) */}
          <div className="rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShoppingBag className="h-4 w-4 text-orange-600" aria-hidden="true" />
                <h2 className="text-base font-bold text-foreground">
                  Group Cart ({groupCart.items.reduce((s, i) => s + i.quantity, 0)}{" "}
                  items)
                </h2>
              </div>
              <span className="text-sm font-bold text-foreground tabular-nums">
                Subtotal: {formatCurrency(totalItemsSubtotal)}
              </span>
            </div>

            {groupCart.items.length === 0 ? (
              <EmptyState
                icon={ShoppingBag}
                title="No items added yet"
                description={
                  isOpen
                    ? "Pick dishes from the menu above. Every item shows who added it."
                    : "No items were added to this group cart."
                }
              />
            ) : (
              <ul className="divide-y divide-border/70">
                {groupCart.items.map((item) => {
                  const isMine = item.addedByUserId === currentUserId;
                  const canEditOwn = isOpen && isMine;
                  const canHostRemove = isOpen && viewerIsHost && !isMine;
                  const isBusy = busyItemId === item._id;

                  return (
                    <li key={item._id} className="py-3.5 first:pt-1 last:pb-1">
                      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
                        <div className="flex min-w-0 flex-1 gap-3">
                          <div className="h-14 w-16 shrink-0 overflow-hidden rounded-lg">
                            <FoodImage
                              name={item.name}
                              src={item.image}
                              aspectRatio="4/3"
                              className="rounded-lg"
                            />
                          </div>

                          <div className="min-w-0 flex-1 space-y-1">
                            {/* Owner badge with name & avatar */}
                            <div className="flex items-center gap-1.5">
                              {item.addedByAvatar ? (
                                <img
                                  src={item.addedByAvatar}
                                  alt={item.addedByName}
                                  className="h-4 w-4 rounded-full object-cover"
                                />
                              ) : (
                                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-orange-100 text-[9px] font-bold text-orange-700">
                                  {initialsOf(item.addedByName)}
                                </span>
                              )}
                              <span className="text-xs font-semibold text-orange-700">
                                {item.addedByName}
                                {isMine ? " (You)" : ""}
                              </span>
                            </div>

                            <p className="text-sm font-semibold text-foreground">
                              {item.quantity}x {item.name}
                            </p>

                            {(item.variants.length > 0 || item.addons.length > 0) && (
                              <p className="text-xs text-muted-foreground">
                                {[
                                  ...item.variants.map((v) => v.name),
                                  ...item.addons.map((a) => `+ ${a.name}`),
                                ].join(" · ")}
                              </p>
                            )}

                            {item.specialInstructions && (
                              <p className="text-xs italic text-muted-foreground">
                                Note: {item.specialInstructions}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 shrink-0 pl-[76px] sm:justify-end sm:pl-0">
                          <span className="text-sm font-bold text-foreground tabular-nums">
                            {formatCurrency(item.lineTotal)}
                          </span>

                          {canEditOwn && (
                            <div className="flex items-center gap-1 rounded-xl border border-border bg-background p-0.5">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                disabled={isBusy}
                                onClick={() =>
                                  void handleUpdateQty(item._id, item.quantity - 1)
                                }
                                aria-label={`Decrease quantity of ${item.name}`}
                              >
                                <Minus className="h-3.5 w-3.5" />
                              </Button>
                              <span className="min-w-[20px] text-center text-xs font-bold tabular-nums">
                                {item.quantity}
                              </span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                disabled={isBusy}
                                onClick={() =>
                                  void handleUpdateQty(item._id, item.quantity + 1)
                                }
                                aria-label={`Increase quantity of ${item.name}`}
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          )}

                          {(canEditOwn || canHostRemove) && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-9 w-9 text-red-600 hover:bg-red-50 hover:text-red-700"
                              disabled={isBusy}
                              onClick={() => void handleRemoveItem(item._id)}
                              aria-label={`Remove ${item.name}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        {/* Right / Sidebar Column */}
        <div className="space-y-6">
          <GroupParticipantList
            participants={groupCart.participants}
            maxParticipants={groupCart.maxParticipants}
            currentUserId={currentUserId}
            viewerIsHost={viewerIsHost}
            status={groupCart.status}
            perPersonCap={groupCart.perPersonCap}
            removingUserId={removingUserId}
            onRemoveParticipant={(p) => setKickTarget(p)}
          />

          {/* Delivery Destination Card (Privacy Redacted for Non-Host) */}
          {groupCart.deliveryAddress && (
            <div className="rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-2">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-orange-600" aria-hidden="true" />
                <h2 className="text-sm font-bold text-foreground">Delivery Area</h2>
              </div>
              {"street" in groupCart.deliveryAddress ? (
                <div className="text-xs text-muted-foreground space-y-0.5">
                  <p className="font-semibold text-foreground">
                    {groupCart.deliveryAddress.street}
                    {groupCart.deliveryAddress.apartment
                      ? `, ${groupCart.deliveryAddress.apartment}`
                      : ""}
                  </p>
                  <p>
                    {groupCart.deliveryAddress.area},{" "}
                    {groupCart.deliveryAddress.district}
                  </p>
                </div>
              ) : (
                <div className="text-xs text-muted-foreground space-y-1">
                  <p className="font-semibold text-foreground">
                    {groupCart.deliveryAddress.area},{" "}
                    {groupCart.deliveryAddress.district}
                  </p>
                  <p className="text-[11px]">
                    Full street address is kept private to the host.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* My Summary Card */}
          <div className="rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-2.5">
            <h2 className="text-sm font-bold text-foreground">Your Summary</h2>
            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Your items subtotal</span>
                <span className="font-bold text-foreground tabular-nums">
                  {formatCurrency(mySummary.itemsSubtotal)}
                </span>
              </div>
              {groupCart.perPersonCap !== undefined && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Remaining cap</span>
                  <span className="font-semibold text-orange-700 tabular-nums">
                    {formatCurrency(mySummary.capRemaining ?? 0)}
                  </span>
                </div>
              )}
              {mySummary.myShare && (
                <div className="flex justify-between border-t border-border pt-2 text-sm font-bold">
                  <span>Your frozen share</span>
                  <span className="tabular-nums">
                    {formatCurrency(mySummary.myShare.total)}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Host Cancel Confirm Dialog */}
      <ConfirmDialog
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        onConfirm={handleCancelGroup}
        title="Cancel this group order?"
        description={
          isAwaitingPayment
            ? "This will cancel the group order and automatically refund every participant who has already paid."
            : "This will permanently cancel the group cart and notify all participants."
        }
        confirmLabel="Cancel Group Order"
        requireReason={false}
        destructive
      />

      {/* Guest Leave Confirm Dialog */}
      <ConfirmDialog
        open={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        onConfirm={handleLeaveGroup}
        title="Leave group order?"
        description="Your items will be removed from this group cart."
        confirmLabel="Leave Group"
        destructive
      />

      {/* Host Kick Participant Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(kickTarget)}
        onClose={() => setKickTarget(null)}
        onConfirm={handleKickParticipant}
        title={`Remove ${kickTarget?.name || "participant"}?`}
        description="This removes the participant and all of their items from the group cart."
        confirmLabel="Remove Participant"
        destructive
      />

      {/* Host Update Settings Dialog */}
      <Dialog
        open={settingsOpen}
        onOpenChange={(open) => !savingSettings && setSettingsOpen(open)}
      >
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Group Order Settings</DialogTitle>
            <DialogDescription>
              Adjust limits while the group cart is still open. Per-person cap cannot be lower than the highest current participant subtotal.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveSettings} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="settings-cap">Per-person cap (৳, leave blank for no limit)</Label>
              <Input
                id="settings-cap"
                type="number"
                min={1}
                max={100000}
                value={settingsCap}
                onChange={(e) => setSettingsCap(e.target.value)}
                placeholder="No limit"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="settings-max">Max participants (2–20)</Label>
              <Input
                id="settings-max"
                type="number"
                min={2}
                max={20}
                value={settingsMax}
                onChange={(e) => setSettingsMax(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="settings-deadline">Update deadline (optional)</Label>
              <select
                id="settings-deadline"
                value={settingsDeadlineMinutes}
                onChange={(e) => setSettingsDeadlineMinutes(e.target.value)}
                className="h-10 w-full rounded-xl border border-input bg-background px-3 text-sm"
              >
                <option value="">Keep current deadline</option>
                <option value="clear">Remove deadline</option>
                <option value="15">15 minutes from now</option>
                <option value="30">30 minutes from now</option>
                <option value="60">1 hour from now</option>
                <option value="120">2 hours from now</option>
              </select>
            </div>

            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setSettingsOpen(false)}
                disabled={savingSettings}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="brand"
                loading={savingSettings}
                loadingText="Saving…"
              >
                Save Changes
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default GroupOrderRoomPage;
