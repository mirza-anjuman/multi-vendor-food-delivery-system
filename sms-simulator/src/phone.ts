const STRICT_CANONICAL_BD_PHONE = /^\+8801[3-9]\d{8}$/;

/**
 * Normalizes Bangladesh phone numbers in any of:
 *   01XXXXXXXXX
 *   8801XXXXXXXXX
 *   +8801XXXXXXXXX
 * to canonical +8801XXXXXXXXX. Returns null if invalid.
 */
export function normalizeBdPhone(raw: string): string | null {
  const cleaned = raw.trim().replace(/[\s\-()]/g, '');
  let normalized = cleaned;
  if (normalized.startsWith('8801')) {
    normalized = `+${normalized}`;
  } else if (normalized.startsWith('01')) {
    normalized = `+880${normalized.slice(1)}`;
  }
  return STRICT_CANONICAL_BD_PHONE.test(normalized) ? normalized : null;
}

export function formatCurrency(amount: number, currency = 'BDT'): string {
  const symbol = currency === 'BDT' ? '৳' : `${currency} `;
  return `${symbol}${amount.toLocaleString('en-BD', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatCountdown(expiresAtIso: string, nowMs: number): {
  expired: boolean;
  label: string;
} {
  const remainingMs = Date.parse(expiresAtIso) - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return { expired: true, label: 'Expired' };
  }
  const totalSec = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return {
    expired: false,
    label: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
  };
}
