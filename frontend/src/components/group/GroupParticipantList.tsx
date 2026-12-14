import React from "react";
import { Crown, UserMinus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type { GroupCartStatus, GroupParticipant } from "@/types/groupOrder";
import { formatCurrency } from "@/utils/format";

export interface GroupParticipantListProps {
  participants: GroupParticipant[];
  maxParticipants: number;
  currentUserId: string;
  viewerIsHost: boolean;
  status: GroupCartStatus;
  perPersonCap?: number;
  removingUserId?: string | null;
  onRemoveParticipant?: (participant: GroupParticipant) => void;
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export const GroupParticipantList: React.FC<GroupParticipantListProps> = ({
  participants,
  maxParticipants,
  currentUserId,
  viewerIsHost,
  status,
  perPersonCap,
  removingUserId,
  onRemoveParticipant,
}) => {
  const readyCount = participants.filter((p) => p.isReady).length;

  return (
    <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-orange-600" aria-hidden="true" />
          <h2 className="text-sm font-bold text-foreground">
            Participants ({participants.length}/{maxParticipants})
          </h2>
        </div>
        {status === "OPEN" && (
          <span className="text-xs font-medium text-muted-foreground">
            {readyCount}/{participants.length} ready
          </span>
        )}
      </div>

      <ul className="divide-y divide-border/70">
        {participants.map((p) => {
          const isMe = p.userId === currentUserId;
          const canKick =
            viewerIsHost && status === "OPEN" && !p.isHost && Boolean(onRemoveParticipant);

          return (
            <li
              key={p.userId}
              className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1 last:pb-1"
            >
              <div className="flex min-w-0 items-center gap-3">
                {p.avatar ? (
                  <img
                    src={p.avatar}
                    alt={p.name}
                    className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-border"
                  />
                ) : (
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-orange-100 text-xs font-bold text-orange-700">
                    {initialsOf(p.name)}
                  </span>
                )}

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-foreground">
                      {p.name}
                      {isMe && (
                        <span className="ml-1 text-xs font-normal text-muted-foreground">
                          (You)
                        </span>
                      )}
                    </span>
                    {p.isHost && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-600/20">
                        <Crown className="h-3 w-3" aria-hidden="true" />
                        Host
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Items: <span className="font-medium text-foreground">{formatCurrency(p.itemsSubtotal)}</span>
                    {perPersonCap !== undefined && (
                      <span> / {formatCurrency(perPersonCap)} cap</span>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {status === "OPEN" && (
                  <StatusBadge
                    status={p.isReady ? "ready_status" : "adding_items"}
                    size="sm"
                  />
                )}
                {canKick && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-[36px] text-red-600 hover:bg-red-50 hover:text-red-700"
                    loading={removingUserId === p.userId}
                    onClick={() => onRemoveParticipant?.(p)}
                    aria-label={`Remove ${p.name} from group order`}
                  >
                    <UserMinus className="h-4 w-4" aria-hidden="true" />
                    <span className="sr-only sm:not-sr-only sm:ml-1 text-xs">Remove</span>
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default GroupParticipantList;
