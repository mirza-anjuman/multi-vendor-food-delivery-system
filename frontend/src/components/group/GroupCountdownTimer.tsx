import React, { useEffect, useRef, useState } from "react";
import { Clock } from "lucide-react";
import { cn } from "@/utils/cn";

export interface GroupCountdownTimerProps {
  /** ISO timestamp from server (deadlineAt or paymentDeadlineAt) */
  targetIso: string;
  /** Offset in ms = Date.parse(serverNow) - Date.now() */
  serverOffsetMs: number;
  label?: string;
  urgentThresholdSec?: number;
  onExpired?: () => void;
  className?: string;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Server-synchronized countdown timer.
 * Uses `Date.now() + serverOffsetMs` so client device clock skew cannot affect the timer.
 */
export const GroupCountdownTimer: React.FC<GroupCountdownTimerProps> = ({
  targetIso,
  serverOffsetMs,
  label = "Time left",
  urgentThresholdSec = 120,
  onExpired,
  className,
}) => {
  const targetMs = Date.parse(targetIso);
  const computeRemaining = () =>
    Number.isFinite(targetMs) ? Math.max(0, targetMs - (Date.now() + serverOffsetMs)) : 0;

  const [remainingMs, setRemainingMs] = useState<number>(computeRemaining);
  const expiredFiredRef = useRef(false);

  useEffect(() => {
    expiredFiredRef.current = false;
    const tick = () => {
      const next = Number.isFinite(targetMs)
        ? Math.max(0, targetMs - (Date.now() + serverOffsetMs))
        : 0;
      setRemainingMs(next);
      if (next === 0 && !expiredFiredRef.current) {
        expiredFiredRef.current = true;
        onExpired?.();
      }
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [targetMs, serverOffsetMs, onExpired]);

  const isUrgent = remainingMs > 0 && remainingMs <= urgentThresholdSec * 1000;
  const isEnded = remainingMs === 0;

  return (
    <div
      role="timer"
      aria-live="off"
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset tabular-nums",
        isEnded
          ? "bg-red-50 text-red-700 ring-red-600/20"
          : isUrgent
            ? "bg-amber-50 text-amber-800 ring-amber-600/25"
            : "bg-orange-50 text-orange-700 ring-orange-600/20",
        className,
      )}
    >
      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        {label}:{" "}
        <span className="font-mono">
          {isEnded ? "00:00" : formatDuration(remainingMs)}
        </span>
      </span>
    </div>
  );
};

export default GroupCountdownTimer;
