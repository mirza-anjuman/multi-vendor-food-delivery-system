import { Link, useLocation } from "react-router-dom";

import { sanitizeRedirectPath } from "@/hooks/useAuthRedirect";
import { cn } from "@/utils/cn";

interface AuthTabsProps {
  active: "login" | "register";
}

const TABS = [
  { key: "login", label: "Log in", to: "/login" },
  { key: "register", label: "Sign up", to: "/register" },
] as const;

/**
 * Segmented Log in / Sign up switcher shared by the login and customer
 * register pages. Pill style instead of the old underline tabs.
 */
export function AuthTabs({ active }: AuthTabsProps) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const redirect = sanitizeRedirectPath(params.get("redirect"));
  const suffix = redirect ? `?redirect=${encodeURIComponent(redirect)}` : "";

  return (
    <div className="mb-6 grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
      {TABS.map((tab) => {
        const isActive = tab.key === active;
        return (
          <Link
            key={tab.key}
            to={`${tab.to}${suffix}`}
            state={location.state}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "rounded-lg py-2 text-center text-sm font-semibold transition-all",
              isActive
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}
