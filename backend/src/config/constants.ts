/**
 * Application-wide constants, enumerations, and configuration values.
 */

// ── User Roles ─────────────────────────────────────────────────
export enum UserRole {
  CUSTOMER = "customer",
  VENDOR = "vendor",
  DRIVER = "driver",
  ADMIN = "admin",
  SUPPORT = "support",
}

// ── Admin Tiers ────────────────────────────────────────────────
// super_admin: full destructive access, financial controls
// admin: operational management, no financial destructive actions
// support: read + limited write, customer-facing resolution only
export enum AdminTier {
  SUPER_ADMIN = "super_admin",
  ADMIN = "admin",
  SUPPORT = "support",
}

// ── Address Types ──────────────────────────────────────────────
export enum AddressType {
  HOME = "home",
  WORK = "work",
  OTHER = "other",
}

// ── Payment Method Types ───────────────────────────────────────
export enum PaymentMethodType {
  CARD = "card",
  UPI = "upi",
  WALLET = "wallet",
}

// ── Customer Tiers ─────────────────────────────────────────────
export enum CustomerTier {
  BRONZE = "bronze",
  SILVER = "silver",
  GOLD = "gold",
  PLATINUM = "platinum",
}

// ── Vehicle Types (Driver) ─────────────────────────────────────
export enum VehicleType {
  BICYCLE = "bicycle",
  MOTORCYCLE = "motorcycle",
  CAR = "car",
  VAN = "van",
}

// ── Account Suspension ─────────────────────────────────────────
export enum AccountStatus {
  ACTIVE = "active",
  SUSPENDED = "suspended",
  BANNED = "banned",
}

// ── Auth Constants ─────────────────────────────────────────────
export const AUTH = {
  BCRYPT_ROUNDS: parseInt(process.env.BCRYPT_ROUNDS || "12", 10),
  MAX_LOGIN_ATTEMPTS: parseInt(process.env.MAX_LOGIN_ATTEMPTS || "5", 10),
  ACCOUNT_LOCK_DURATION_MIN: parseInt(
    process.env.ACCOUNT_LOCK_DURATION || "15",
    10,
  ),
  ACCESS_TOKEN_EXPIRY: process.env.JWT_ACCESS_EXPIRY || "15m",
  REFRESH_TOKEN_EXPIRY: process.env.JWT_REFRESH_EXPIRY || "7d",
  PASSWORD_RESET_EXPIRY_MIN: parseInt(
    process.env.PASSWORD_RESET_EXPIRY || "15",
    10,
  ),
  EMAIL_VERIFICATION_EXPIRY_HR: parseInt(
    process.env.EMAIL_VERIFICATION_EXPIRY || "24",
    10,
  ),
} as const;

// ── Rate Limit Constants ───────────────────────────────────────
export const RATE_LIMITS = {
  LOGIN: { windowMs: 15 * 60 * 1000, max: process.env.NODE_ENV === 'production' ? 5 : 500 },
  REGISTER: { windowMs: 60 * 60 * 1000, max: process.env.NODE_ENV === 'production' ? 3 : 500 },
  GOOGLE_OAUTH: { windowMs: 10 * 60 * 1000, max: 50 },
  GOOGLE_OAUTH_CALLBACK: { windowMs: 10 * 60 * 1000, max: 50 },
  PASSWORD_RESET: { windowMs: 60 * 60 * 1000, max: process.env.NODE_ENV === 'production' ? 3 : 50 },
  GROUP_JOIN: {
    windowMs: 15 * 60 * 1000,
    max: parseInt(process.env.GROUP_JOIN_RATE_LIMIT_MAX || (process.env.NODE_ENV === 'production' ? '15' : '120'), 10),
  },
  GENERAL_API: { windowMs: 15 * 60 * 1000, max: 2000 },
} as const;

// ── Group Ordering ("Order Together") Constants ─────────────────
export const GROUP_ORDER = {
  INVITE_CODE_LENGTH: 6,
  // Unambiguous uppercase alphanumeric characters (excludes 0, O, 1, I)
  INVITE_ALPHABET: "23456789ABCDEFGHJKLMNPQRSTUVWXYZ",
  DEFAULT_MAX_PARTICIPANTS: 12,
  MIN_PARTICIPANTS: 2,
  MAX_PARTICIPANTS_LIMIT: 20,
  MAX_DEADLINE_SECONDS: 24 * 60 * 60, // 24 hours
  TAX_RATE: 0.05,
  SHARE_PAYMENT_LOCK_MS: 4 * 60 * 1000, // 4 min lock while OTP/payment in flight
  FINALIZING_LOCK_STALE_MS: 60 * 1000, // 60s lease before sweeper recovers
  SPLIT_BILL_ONLINE_METHODS: ["card", "bkash", "nagad", "rocket", "upay"] as const,
  HOST_PAYS_METHODS: ["card", "bkash", "nagad", "rocket", "upay", "cash_on_delivery"] as const,
} as const;

/** Dynamic env-configurable getters so tests can shorten deadlines & payment windows at runtime. */
export const getGroupPaymentWindowSeconds = (): number => {
  const secOverride = process.env.GROUP_PAYMENT_WINDOW_SECONDS;
  if (secOverride !== undefined && secOverride !== "") {
    const parsed = Number(secOverride);
    if (Number.isFinite(parsed) && parsed >= 1) return Math.round(parsed);
  }
  const minOverride = process.env.GROUP_PAYMENT_WINDOW_MINUTES;
  if (minOverride !== undefined && minOverride !== "") {
    const parsed = Number(minOverride);
    if (Number.isFinite(parsed) && parsed > 0) return Math.max(1, Math.round(parsed * 60));
  }
  return 15 * 60; // 15 minutes default
};

export const getGroupMinDeadlineSeconds = (): number => {
  const secOverride = process.env.GROUP_MIN_DEADLINE_SECONDS;
  if (secOverride !== undefined && secOverride !== "") {
    const parsed = Number(secOverride);
    if (Number.isFinite(parsed) && parsed >= 1) return Math.round(parsed);
  }
  const minOverride = process.env.GROUP_MIN_DEADLINE_MINUTES;
  if (minOverride !== undefined && minOverride !== "") {
    const parsed = Number(minOverride);
    if (Number.isFinite(parsed) && parsed > 0) return Math.max(1, Math.round(parsed * 60));
  }
  return 5 * 60; // 5 minutes default
};
