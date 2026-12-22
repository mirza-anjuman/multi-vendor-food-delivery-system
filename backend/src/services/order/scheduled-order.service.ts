/**
 * Scheduled Orders Validation & Asia/Dhaka Operating Hours Service.
 *
 * Enforces:
 * - Asia/Dhaka (UTC+6) timezone for all operating-hour and closed-date checks
 * - Feature flag guard (`PlatformSettings.featureFlags.scheduledOrders`)
 * - Minimum lead time = Math.max(45, prepMinutes + deliveryDurationMin)
 * - Maximum scheduling horizon = 7 days ahead
 * - Restaurant MUST be open at BOTH preparation start (`scheduledReleaseAt`)
 *   AND target delivery time (`scheduledFor`)
 * - Multi-vendor carts validate every restaurant independently for the shared delivery time
 */
import PlatformSettings from '../../models/PlatformSettings';
import { IOperatingHours } from '../../types';
import { ValidationError } from '../../utils/errors';

export const DHAKA_TIMEZONE = 'Asia/Dhaka';
export const MIN_SCHEDULE_LEAD_MINUTES = 45;
export const MAX_SCHEDULE_ADVANCE_DAYS = 7;
export const MISSED_WINDOW_GRACE_MINUTES = 60;

const DAYS_ORDER = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export interface DhakaTimeParts {
  dayName: (typeof DAYS_ORDER)[number];
  previousDayName: (typeof DAYS_ORDER)[number];
  dateKey: string; // YYYY-MM-DD in Asia/Dhaka
  minutesOfDay: number; // 0..1439
  formatted: string;
}

export interface SchedulableRestaurantInfo {
  _id: { toString(): string };
  name: string;
  isActive?: boolean;
  approvalStatus?: string;
  isTemporarilyClosed?: boolean;
  averagePreparationTime?: number;
  operatingHours?: IOperatingHours[];
  reservationSettings?: {
    closedDates?: Array<{ date: string; reason?: string }>;
  };
}

export function getDhakaTimeParts(date: Date): DhakaTimeParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: DHAKA_TIMEZONE,
    weekday: 'long',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }

  const dayName = (map.weekday || 'Monday') as (typeof DAYS_ORDER)[number];
  const dayIdx = DAYS_ORDER.indexOf(dayName);
  const previousDayName = DAYS_ORDER[(dayIdx + 6) % 7];

  const hourRaw = parseInt(map.hour || '0', 10);
  const hour = hourRaw === 24 ? 0 : hourRaw;
  const minute = parseInt(map.minute || '0', 10);
  const dateKey = `${map.year}-${map.month}-${map.day}`;

  return {
    dayName,
    previousDayName,
    dateKey,
    minutesOfDay: hour * 60 + minute,
    formatted: `${dateKey} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} BST`,
  };
}

function parseHHMM(timeStr: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 0 || h > 24 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Checks whether a restaurant is open at a specific UTC instant evaluated in Asia/Dhaka time.
 * Supports both same-day windows (e.g. 09:00-23:00) and midnight-crossing windows (e.g. 18:00-02:00).
 */
export function isRestaurantOpenAtDhakaTime(
  restaurant: SchedulableRestaurantInfo,
  instant: Date,
): { open: boolean; reason?: string } {
  if (restaurant.isActive === false) {
    return { open: false, reason: `${restaurant.name} is currently inactive` };
  }
  if (restaurant.approvalStatus && restaurant.approvalStatus !== 'approved') {
    return { open: false, reason: `${restaurant.name} is not approved for ordering` };
  }
  if (restaurant.isTemporarilyClosed) {
    return { open: false, reason: `${restaurant.name} is temporarily closed` };
  }

  const dhaka = getDhakaTimeParts(instant);

  // Check closed date overrides
  const closedMatch = restaurant.reservationSettings?.closedDates?.find(
    (cd) => cd.date === dhaka.dateKey,
  );
  if (closedMatch) {
    return {
      open: false,
      reason: `${restaurant.name} is closed on ${dhaka.dateKey}${closedMatch.reason ? ` (${closedMatch.reason})` : ''}`,
    };
  }

  const hours = restaurant.operatingHours || [];
  if (hours.length === 0) {
    // No explicit schedule configured -> allow scheduling
    return { open: true };
  }

  const todayEntry = hours.find((h) => h.day === dhaka.dayName);
  const prevEntry = hours.find((h) => h.day === dhaka.previousDayName);

  // 1. Check today's operating window
  if (todayEntry && todayEntry.isOpen) {
    const openMin = parseHHMM(todayEntry.openTime);
    const closeMin = parseHHMM(todayEntry.closeTime);
    if (openMin !== null && closeMin !== null) {
      if (openMin === closeMin) {
        // 24-hour window (e.g., 00:00 - 00:00)
        return { open: true };
      }
      if (closeMin > openMin) {
        // Normal same-day window
        if (dhaka.minutesOfDay >= openMin && dhaka.minutesOfDay <= closeMin) {
          return { open: true };
        }
      } else {
        // Midnight-crossing window (openMin..1440 on today)
        if (dhaka.minutesOfDay >= openMin) {
          return { open: true };
        }
      }
    }
  }

  // 2. Check previous day's overnight tail (0..closeMin on today)
  if (prevEntry && prevEntry.isOpen) {
    const prevOpen = parseHHMM(prevEntry.openTime);
    const prevClose = parseHHMM(prevEntry.closeTime);
    if (prevOpen !== null && prevClose !== null && prevClose < prevOpen) {
      if (dhaka.minutesOfDay <= prevClose) {
        return { open: true };
      }
    }
  }

  const hoursText =
    todayEntry && todayEntry.isOpen
      ? `${todayEntry.openTime}–${todayEntry.closeTime} (Asia/Dhaka)`
      : `closed on ${dhaka.dayName}`;
  return {
    open: false,
    reason: `${restaurant.name} is not open at ${dhaka.formatted} (hours: ${hoursText})`,
  };
}

/**
 * Approved lead-time rule:
 * Minimum lead time is the larger of 45 minutes and computed preparation + delivery time.
 */
export function computeScheduledLeadMinutes(
  prepMinutes: number,
  deliveryDurationMin: number,
): number {
  const safePrep = Number.isFinite(prepMinutes) && prepMinutes > 0 ? Math.ceil(prepMinutes) : 20;
  const safeDelivery =
    Number.isFinite(deliveryDurationMin) && deliveryDurationMin > 0
      ? Math.ceil(deliveryDurationMin)
      : 25;
  return Math.max(MIN_SCHEDULE_LEAD_MINUTES, safePrep + safeDelivery);
}

export interface RestaurantScheduleSlot {
  restaurantId: string;
  leadMinutes: number;
  scheduledFor: Date;
  scheduledReleaseAt: Date;
}

/**
 * Validates `scheduledFor` against feature flags, min/max lead horizon, and every
 * restaurant's Asia/Dhaka operating hours at BOTH preparation start and delivery time.
 */
export async function validateScheduledOrderPlan(params: {
  scheduledForInput: string | Date;
  restaurants: Array<{
    restaurant: SchedulableRestaurantInfo;
    prepMinutes: number;
    deliveryDurationMin: number;
  }>;
  now?: Date;
  skipFeatureFlagCheck?: boolean;
}): Promise<Map<string, RestaurantScheduleSlot>> {
  const now = params.now ?? new Date();

  if (!params.skipFeatureFlagCheck) {
    const settings = await PlatformSettings.findOne().select('featureFlags.scheduledOrders').lean();
    if (!settings?.featureFlags?.scheduledOrders) {
      throw new ValidationError('Scheduled orders are currently disabled by the platform');
    }
  }

  const scheduledFor =
    params.scheduledForInput instanceof Date
      ? params.scheduledForInput
      : new Date(params.scheduledForInput);

  if (Number.isNaN(scheduledFor.getTime())) {
    throw new ValidationError('Invalid scheduled delivery date/time');
  }

  const maxAllowed = new Date(now.getTime() + MAX_SCHEDULE_ADVANCE_DAYS * 24 * 60 * 60 * 1000);
  if (scheduledFor.getTime() > maxAllowed.getTime()) {
    throw new ValidationError(
      `Scheduled delivery cannot be more than ${MAX_SCHEDULE_ADVANCE_DAYS} days in advance`,
    );
  }

  const results = new Map<string, RestaurantScheduleSlot>();

  for (const entry of params.restaurants) {
    const leadMinutes = computeScheduledLeadMinutes(
      entry.prepMinutes,
      entry.deliveryDurationMin,
    );
    const earliestAllowed = new Date(now.getTime() + leadMinutes * 60 * 1000);

    if (scheduledFor.getTime() < earliestAllowed.getTime()) {
      throw new ValidationError(
        `Scheduled time for ${entry.restaurant.name} must be at least ${leadMinutes} minutes from now (preparation + delivery lead time)`,
      );
    }

    const scheduledReleaseAt = new Date(
      scheduledFor.getTime() - leadMinutes * 60 * 1000,
    );

    // Rule: Restaurant MUST be open at preparation start AND at delivery time (Asia/Dhaka)
    const openAtPrepStart = isRestaurantOpenAtDhakaTime(
      entry.restaurant,
      scheduledReleaseAt,
    );
    if (!openAtPrepStart.open) {
      throw new ValidationError(
        `Cannot schedule order: kitchen preparation would start while ${openAtPrepStart.reason}`,
      );
    }

    const openAtDelivery = isRestaurantOpenAtDhakaTime(
      entry.restaurant,
      scheduledFor,
    );
    if (!openAtDelivery.open) {
      throw new ValidationError(
        `Cannot schedule order: at delivery time ${openAtDelivery.reason}`,
      );
    }

    results.set(entry.restaurant._id.toString(), {
      restaurantId: entry.restaurant._id.toString(),
      leadMinutes,
      scheduledFor,
      scheduledReleaseAt,
    });
  }

  return results;
}
