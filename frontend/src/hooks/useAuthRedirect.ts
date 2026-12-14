import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import type { AuthUser } from "@/services/authService";

const PENDING_REDIRECT_KEY = "foodrush_pending_redirect";

const AUTH_LOOP_PREFIXES = [
  "/login",
  "/register",
  "/vendor/register",
  "/rider/register",
  "/verify-email",
  "/forgot-password",
  "/reset-password",
  "/auth/google/callback",
];

/**
 * Strictly validates an internal relative redirect path to prevent open redirects.
 * Rejects protocol-relative URLs (`//evil.com`), absolute URLs (`https://...`),
 * backslashes, control characters, and auth loop paths.
 */
export function sanitizeRedirectPath(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return null;
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
  if (trimmed.includes("\\") || trimmed.includes("://")) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  const lower = trimmed.toLowerCase();
  if (AUTH_LOOP_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}?`) || lower.startsWith(`${prefix}/`))) {
    return null;
  }
  return trimmed;
}

export function setPendingRedirect(path?: string | null): void {
  const safe = sanitizeRedirectPath(path);
  try {
    if (safe && safe !== "/") {
      sessionStorage.setItem(PENDING_REDIRECT_KEY, safe);
    }
  } catch {
    /* sessionStorage unavailable */
  }
}

export function getPendingRedirect(): string | null {
  try {
    return sanitizeRedirectPath(sessionStorage.getItem(PENDING_REDIRECT_KEY));
  } catch {
    return null;
  }
}

export function clearPendingRedirect(): void {
  try {
    sessionStorage.removeItem(PENDING_REDIRECT_KEY);
  } catch {
    /* sessionStorage unavailable */
  }
}

export function consumePendingRedirect(): string | null {
  const path = getPendingRedirect();
  clearPendingRedirect();
  return path;
}

/**
 * Extract a safe redirect path from URL `?redirect=` / `?next=`, router location state,
 * or persisted `sessionStorage`.
 */
export function resolveRequestedRedirect(
  search: string,
  state?: unknown,
): string | null {
  const params = new URLSearchParams(search);
  const fromQuery =
    sanitizeRedirectPath(params.get("redirect")) ||
    sanitizeRedirectPath(params.get("next"));
  if (fromQuery) return fromQuery;

  if (state && typeof state === "object" && "from" in state) {
    const fromVal = (state as { from?: unknown }).from;
    if (typeof fromVal === "string") {
      const safe = sanitizeRedirectPath(fromVal);
      if (safe) return safe;
    } else if (
      fromVal &&
      typeof fromVal === "object" &&
      "pathname" in fromVal &&
      typeof (fromVal as { pathname: unknown }).pathname === "string"
    ) {
      const loc = fromVal as { pathname: string; search?: string; hash?: string };
      const combined = `${loc.pathname}${loc.search || ""}${loc.hash || ""}`;
      const safe = sanitizeRedirectPath(combined);
      if (safe) return safe;
    }
  }

  return getPendingRedirect();
}

/**
 * Single source of truth for "where does a user go after authenticating".
 *
 * Respects pending customer redirect paths (e.g. group order invite links):
 * - If the user still needs onboarding, routes to onboarding while preserving
 *   the pending redirect in sessionStorage so OnboardingPage completes it afterwards.
 * - If onboarding is complete (and the user is a customer), navigates to the
 *   safe internal target and clears the stored redirect.
 */
export function getPostAuthPath(
  user: Pick<AuthUser, "role" | "onboardingCompleted">,
  requestedRedirect?: string | null,
): string {
  const isAdminOrSupport = user.role === "admin" || user.role === "support";
  const safeTarget = sanitizeRedirectPath(requestedRedirect) || getPendingRedirect();

  const base =
    user.role === "vendor"
      ? "/vendor"
      : isAdminOrSupport
        ? "/admin"
        : user.role === "driver"
          ? "/rider"
          : "/";

  if (!isAdminOrSupport && !user.onboardingCompleted) {
    if (safeTarget && user.role === "customer") {
      setPendingRedirect(safeTarget);
    }
    if (user.role === "driver") return "/rider/onboarding";
    if (user.role === "vendor") return "/vendor/onboarding";
    return "/onboarding";
  }

  if (user.role === "customer" && safeTarget && safeTarget !== "/") {
    clearPendingRedirect();
    return safeTarget;
  }

  clearPendingRedirect();
  return base;
}

/**
 * Bounce already-authenticated users away from auth pages (login/register/…).
 * Preserves safe requested redirect destinations (e.g. /group/join/:code).
 */
export function useRedirectIfAuthenticated(): void {
  const { isAuthenticated, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (isAuthenticated && user) {
      const requested = resolveRequestedRedirect(location.search, location.state);
      navigate(getPostAuthPath(user, requested), { replace: true });
    }
  }, [isAuthenticated, user, navigate, location.search, location.state]);
}
