/**
 * Table Reservation Capacity, Availability & Booking Lifecycle Tests.
 *
 * Uses a dedicated local test database (`food-delivery-reservation-test`).
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import 'dotenv/config';

import { UserRole } from '../src/config/constants';
import Reservation from '../src/models/Reservation';
import Restaurant from '../src/models/Restaurant';
import User from '../src/models/User';
import {
  calculateAvailability,
  createReservationWithCapacityCheck,
  getOnlineCapacity,
} from '../src/services/reservation.service';

const TEST_MONGO_URI =
  process.env.TEST_RESERVATION_MONGODB_URI ||
  'mongodb://localhost:27017/food-delivery-reservation-test';

function assertLocalTestDb(uri: string) {
  const parsed = new URL(uri);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname)) {
    throw new Error(`Refusing to run tests against non-local DB host: ${parsed.hostname}`);
  }
}

function futureDateStr(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

let customerId: Types.ObjectId;
let restaurantId: Types.ObjectId;

before(async () => {
  assertLocalTestDb(TEST_MONGO_URI);
  await mongoose.connect(TEST_MONGO_URI);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Restaurant.deleteMany({}),
    Reservation.deleteMany({}),
  ]);

  await User.create({
    email: 'res-vendor@example.com',
    password: 'Password123!',
    firstName: 'Res',
    lastName: 'Vendor',
    role: UserRole.VENDOR,
    isEmailVerified: true,
    isActive: true,
  });

  const customer = await User.create({
    email: 'res-customer@example.com',
    password: 'Password123!',
    firstName: 'Res',
    lastName: 'Customer',
    role: UserRole.CUSTOMER,
    phoneNumber: '+8801712345678',
    isEmailVerified: true,
    isActive: true,
  });
  customerId = customer._id;

  const days = [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ] as const;
  const restaurant = await Restaurant.create({
    name: 'Reservation Test Bistro',
    slug: 'reservation-test-bistro',
    description: 'Fine dining test fixture for reservation capacity checks.',
    cuisineType: ['Bangladeshi'],
    address: {
      street: '10 Gulshan Ave',
      area: 'Gulshan',
      district: 'Dhaka',
      coordinates: { lat: 23.7925, lng: 90.4078 },
    },
    location: { type: 'Point', coordinates: [90.4078, 23.7925] },
    contactInfo: {
      phone: '+8801712345678',
      email: 'res-vendor@example.com',
    },
    images: {
      logo: 'https://example.com/logo.png',
      coverPhoto: 'https://example.com/cover.png',
    },
    operatingHours: days.map((day) => ({
      day,
      openTime: '11:00',
      closeTime: '23:00',
      isOpen: true,
    })),
    isActive: true,
    reservationSettings: {
      isEnabled: true,
      totalSeats: 20,
      tables: [],
      walkInAllocationType: 'percentage',
      walkInAllocationValue: 25, // 25% of 20 = 5 seats held for walk-ins -> 15 online seats
      minPartySize: 2,
      maxPartySize: 8,
      slotDurationMinutes: 90,
      slotIntervalMinutes: 30,
      maxAdvanceDays: 14,
      minLeadTimeHours: 2,
      closedDates: [{ date: futureDateStr(5), reason: 'Private Event' }],
      autoConfirm: true,
      cancellationWindowHours: 2,
      noShowGracePeriodMinutes: 15,
      depositRequired: true,
      depositAmountPerGuest: 150,
    },
  });
  restaurantId = restaurant._id;
});

test('getOnlineCapacity deducts percentage (ceil) and fixed walk-in holds accurately', () => {
  assert.equal(
    getOnlineCapacity({
      isEnabled: true,
      totalSeats: 20,
      tables: [],
      walkInAllocationType: 'percentage',
      walkInAllocationValue: 25,
      minPartySize: 1,
      maxPartySize: 10,
      slotDurationMinutes: 90,
      slotIntervalMinutes: 30,
      maxAdvanceDays: 30,
      minLeadTimeHours: 2,
      closedDates: [],
      autoConfirm: true,
      cancellationWindowHours: 2,
      noShowGracePeriodMinutes: 15,
      depositRequired: false,
      depositAmountPerGuest: 0,
    }),
    15,
  );

  // Percentage ceil: 20% of 21 = 4.2 -> 5 walk-in seats -> 16 online
  assert.equal(
    getOnlineCapacity({
      isEnabled: true,
      totalSeats: 21,
      tables: [],
      walkInAllocationType: 'percentage',
      walkInAllocationValue: 20,
      minPartySize: 1,
      maxPartySize: 10,
      slotDurationMinutes: 90,
      slotIntervalMinutes: 30,
      maxAdvanceDays: 30,
      minLeadTimeHours: 2,
      closedDates: [],
      autoConfirm: true,
      cancellationWindowHours: 2,
      noShowGracePeriodMinutes: 15,
      depositRequired: false,
      depositAmountPerGuest: 0,
    }),
    16,
  );

  // Fixed seats clamped at 0 when walk-in exceeds total
  assert.equal(
    getOnlineCapacity({
      isEnabled: true,
      totalSeats: 10,
      tables: [],
      walkInAllocationType: 'fixed_seats',
      walkInAllocationValue: 15,
      minPartySize: 1,
      maxPartySize: 10,
      slotDurationMinutes: 90,
      slotIntervalMinutes: 30,
      maxAdvanceDays: 30,
      minLeadTimeHours: 2,
      closedDates: [],
      autoConfirm: true,
      cancellationWindowHours: 2,
      noShowGracePeriodMinutes: 15,
      depositRequired: false,
      depositAmountPerGuest: 0,
    }),
    0,
  );
});

test('calculateAvailability respects closed date overrides, party bounds, and deposit math', async () => {
  const closedDate = futureDateStr(5);
  const closedRes = await calculateAvailability(restaurantId, closedDate, 4);
  assert.equal(closedRes.onlineCapacity, 15);
  assert.equal(closedRes.slots.length, 1);
  assert.equal(closedRes.slots[0].available, false);
  assert.match(closedRes.slots[0].reason || '', /Private Event/);

  const normalDate = futureDateStr(2);
  // Party size below min (1 < 2)
  const tooSmall = await calculateAvailability(restaurantId, normalDate, 1);
  assert.equal(tooSmall.slots[0].available, false);
  assert.match(tooSmall.slots[0].reason || '', /Minimum party size/);

  // Valid party size 4 -> deposit = 4 * 150 = 600
  const valid = await calculateAvailability(restaurantId, normalDate, 4);
  assert.equal(valid.depositRequired, true);
  assert.equal(valid.depositAmount, 600);
  const slot1800 = valid.slots.find((s) => s.time24 === '18:00');
  assert.ok(slot1800, 'Expected 18:00 slot to exist');
  assert.equal(slot1800.available, true);
  assert.equal(slot1800.seatsLeft, 15);
});

test('createReservationWithCapacityCheck deducts overlapping seats and blocks overbooking', async () => {
  const date = futureDateStr(3);

  // Booking 1: 8 guests at 18:00 (18:00 - 19:30) -> 7 seats remain
  const r1 = await createReservationWithCapacityCheck({
    restaurantId: restaurantId.toString(),
    customerId,
    guestInfo: { name: 'Guest One', phone: '01712345678', email: 'g1@example.com' },
    partySize: 8,
    date,
    time: '18:00',
    source: 'online',
  });
  assert.equal(r1.guestInfo.phone, '+8801712345678');
  assert.equal(r1.deposit.required, true);
  assert.equal(r1.deposit.amount, 8 * 150);
  assert.equal(r1.status, 'pending'); // deposit required -> pending until paid

  // Booking 2: 6 guests overlapping at 18:30 (18:30 - 20:00) -> 1 seat remains during 18:30-19:30
  await createReservationWithCapacityCheck({
    restaurantId: restaurantId.toString(),
    customerId,
    guestInfo: { name: 'Guest Two', phone: '01812345678' },
    partySize: 6,
    date,
    time: '18:30',
    source: 'online',
  });

  // Check availability at 18:30 for party of 2 -> should be unavailable (only 1 seat left)
  const avail = await calculateAvailability(restaurantId, date, 2);
  const slot1830 = avail.slots.find((s) => s.time24 === '18:30');
  assert.ok(slot1830);
  assert.equal(slot1830.available, false);
  assert.equal(slot1830.seatsLeft, 1);

  // Attempting to book 2 guests at 18:30 must fail with capacity conflict
  await assert.rejects(
    () =>
      createReservationWithCapacityCheck({
        restaurantId: restaurantId.toString(),
        customerId,
        guestInfo: { name: 'Guest Three', phone: '01912345678' },
        partySize: 2,
        date,
        time: '18:30',
        source: 'online',
      }),
    /seat|capacity|available/i,
  );
});
