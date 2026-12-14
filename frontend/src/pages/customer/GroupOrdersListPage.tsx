import React, { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChevronRight,
  Clock,
  Crown,
  KeyRound,
  Store,
  Users,
} from "lucide-react";
import { JoinGroupOrderDialog } from "@/components/group/JoinGroupOrderDialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/EmptyState";
import { Link } from "@/components/ui/Link";
import { PageHeader } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/StatusBadge";
import groupOrderService from "@/services/groupOrderService";
import type { GroupCartListItem } from "@/types/groupOrder";
import { formatCurrency, formatDateTime } from "@/utils/format";

const ACTIVE_STATUSES = new Set(["OPEN", "LOCKED", "AWAITING_PAYMENT"]);

const GroupOrdersListPage: React.FC = () => {
  const navigate = useNavigate();
  const [groups, setGroups] = useState<GroupCartListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [joinOpen, setJoinOpen] = useState(false);

  const loadGroups = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await groupOrderService.listMyGroupCarts();
    if (res.success && res.data) {
      setGroups(res.data.groups);
    } else {
      setError(res.message || "Failed to load your group orders.");
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

  const activeGroups = groups.filter((g) => ACTIVE_STATUSES.has(g.status));
  const pastGroups = groups.filter((g) => !ACTIVE_STATUSES.has(g.status));

  const renderGroupCard = (g: GroupCartListItem) => (
    <Link key={g._id} to={`/group/${g.inviteCode}`}>
      <Card className="p-4 transition-shadow hover:shadow-md cursor-pointer">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {g.restaurantLogo ? (
              <img
                src={g.restaurantLogo}
                alt={g.restaurantName}
                className="h-11 w-11 shrink-0 rounded-xl object-cover border border-border"
              />
            ) : (
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-orange-100 text-orange-600">
                <Store className="h-5 w-5" aria-hidden="true" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="truncate text-sm font-bold text-foreground">
                  {g.restaurantName}
                </p>
                {g.isHost && (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-600/20">
                    <Crown className="h-2.5 w-2.5" aria-hidden="true" />
                    Host
                  </span>
                )}
              </div>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
                <span className="font-mono font-semibold text-foreground">
                  {g.inviteCode}
                </span>
                <span>
                  {g.participantCount}/{g.maxParticipants} people · {g.itemCount}{" "}
                  {g.itemCount === 1 ? "item" : "items"}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  {formatDateTime(g.createdAt)}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <StatusBadge status={g.status} size="sm" />
            <span className="text-sm font-bold text-foreground tabular-nums">
              {formatCurrency(g.grandTotal ?? g.subtotal)}
            </span>
            <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          </div>
        </div>
      </Card>
    </Link>
  );

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 space-y-6">
      <PageHeader
        title="Order Together"
        description="Start a shared cart from any restaurant, invite friends, and split the bill or pay together."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setJoinOpen(true)}
            >
              <KeyRound className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Join with Code
            </Button>
            <Button type="button" variant="brand" size="sm" asChild>
              <Link to="/restaurants">Browse Restaurants</Link>
            </Button>
          </div>
        }
      />

      {loading ? (
        <div className="space-y-3" role="status" aria-label="Loading group orders">
          {Array.from({ length: 3 }).map((_, i) => (
            <Card key={i} className="p-4">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 flex-1">
                  <Skeleton className="h-11 w-11 rounded-xl" />
                  <div className="space-y-2 flex-1">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-56" />
                  </div>
                </div>
                <Skeleton className="h-6 w-24 rounded-full" />
              </div>
            </Card>
          ))}
        </div>
      ) : error ? (
        <ErrorState
          title="Could not load group orders"
          description={error}
          onRetry={loadGroups}
        />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No group orders yet"
          description="Open any restaurant page and tap Order Together to create a shared cart, or enter an invite code from a friend."
          action={{
            label: "Browse Restaurants",
            onClick: () => navigate("/restaurants"),
          }}
          secondaryAction={{
            label: "Join with Code",
            onClick: () => setJoinOpen(true),
          }}
        />
      ) : (
        <div className="space-y-6">
          {activeGroups.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wide text-muted-foreground">
                Active Group Orders ({activeGroups.length})
              </h2>
              <div className="space-y-2.5">{activeGroups.map(renderGroupCard)}</div>
            </section>
          )}

          {pastGroups.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wide text-muted-foreground">
                Past Group Orders ({pastGroups.length})
              </h2>
              <div className="space-y-2.5">{pastGroups.map(renderGroupCard)}</div>
            </section>
          )}
        </div>
      )}

      <JoinGroupOrderDialog open={joinOpen} onOpenChange={setJoinOpen} />
    </div>
  );
};

export default GroupOrdersListPage;
