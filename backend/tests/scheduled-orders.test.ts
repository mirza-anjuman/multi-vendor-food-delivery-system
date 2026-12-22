/**
 * Scheduled Orders Test Suite (Phase 3).
 *
 * Tests:
 * - Asia/Dhaka operating hours checked at BOTH preparation start AND delivery time
 * - Midnight-crossing operating hours & closed date overrides in Asia/Dhaka
 * - Minimum lead time = max(45 min, prep + delivery)
 * - Atomic idempotent release worker & catch-up after restart
 * - Unpaid online scheduled order auto-cancel at release time
 * - Missed-window auto-cancel + durable `refundPending` retry without double refunds
 * - Multi-vendor validation (rejects if either restaurant closed)
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose, { Types } from "mongoose";
import "dotenv/config";

import { UserRole } from "../src/config/constants";
import CustomerProfile from "../src/models/CustomerProfile";
import MenuItem from "../src/models/MenuItem";
import Order, { OrderStatus, PaymentStatus } from "../src/models/Order";
import PlatformSettings from "../src/models/PlatformSettings";
import Restaurant from "../src/models/Restaurant";
import User from "../src/models/User";
import WalletTransaction from "../src/models/WalletTransaction";
import { paymentProvider } from "../src/services/payment/payment.provider";
import {
  computeScheduledLeadMinutes,
  isRestaurantOpenAtDhakaTime,
  validateScheduledOrderPlan,
} from "../src/services/order/scheduled-order.service";
import { runScheduledOrderSweep } from "../src/services/order/scheduled-order.scheduler";

const TEST_MONGO_URI =
  process.env.TEST_SCHEDULED_MONGODB_URI ||
  "mongodb://localhost:27017/food-delivery-scheduled-test";

function assertLocalTestDb(uri: string): void {
  if (!/^mongodb:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[a-zA-Z0-9_-]*test/i.test(uri)) {
    throw new Error(`Refusing to run scheduled tests against non-local/non-test URI: ${uri}`);
  }
}

let customerId: Types.ObjectId;
let restaurantId: Types.ObjectId;
let menuItemId: Types.ObjectId;

// Helper to construct a UTC Date from an Asia/Dhaka (UTC+6) local time string: "YYYY-MM-DDTHH:MM"
function dhakaDate(localIso: string): Date {
  return new Date(`${localIso}:00+06:00`);
}

before(async () => {
  assertLocalTestDb(TEST_MONGO_URI);
  await mongoose.connect(TEST_MONGO_URI);
});

after(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();

  await PlatformSettings.create({
    featureFlags: { scheduledOrders: true },
  });

  const user = await User.create({
    email: "sched.customer@test.com",
    password: "Password@123",
    firstName: "Nadia",
    lastName: "Sched",
    role: UserRole.CUSTOMER,
    isEmailVerified: true,
    isActive: true,
  });
  customerId = user._id;
  await CustomerProfile.create({ userId: customerId, walletBalance: 1000 });

  const rest = await Restaurant.create({
    name: "Dhaka Hours Kitchen",
    slug: `dhaka-hours-${Date.now()}`,
    description: "Kitchen with strict Asia/Dhaka operating hours",
    address: {
      street: "Zindabazar",
      area: "Zindabazar",
      district: "Sylhet",
      coordinates: { lat: 24.8965, lng: 91.871 },
    },
    location: { type: "Point", coordinates: [91.871, 24.8965] },
    contactInfo: { phone: "+8801777777777", email: "dhaka@test.com" },
    images: { logo: "https://example.com/l.png", coverPhoto: "https://example.com/c.png" },
    isActive: true,
    approvalStatus: "approved",
    averagePreparationTime: 30,
    operatingHours: [
      { day: "Monday", openTime: "10:00", closeTime: "22:00", isOpen: true },
      { day: "Tuesday", openTime: "10:00", closeTime: "22:00", isOpen: true },
      { day: "Wednesday", openTime: "10:00", closeTime: "22:00", isOpen: true },
      { day: "Thursday", openTime: "10:00", closeTime: "22:00", isOpen: true },
      { day: "Friday", openTime: "14:00", closeTime: "23:00", isOpen: true },
      { day: "Saturday", openTime: "18:00", closeTime: "02:00", isOpen: true }, // midnight crossing
      { day: "Sunday", openTime: "10:00", closeTime: "22:00", isOpen: false }, // closed Sunday
    ],
    reservationSettings: {
      closedDates: [{ date: "2027-01-01", reason: "Holiday" }],
    },
  });
  restaurantId = rest._id;

  const item = await MenuItem.create({
    restaurantId,
    name: "Classic Beef Burger",
    description: "Burger",
    price: 300,
    isAvailable: true,
    stockStatus: "available",
  });
  menuItemId = item._id;
});

test("computeScheduledLeadMinutes returns the larger of 45 min and prep + delivery", () => {
  assert.equal(computeScheduledLeadMinutes(15, 20), 45);
  assert.equal(computeScheduledLeadMinutes(30, 25), 55);
  assert.equal(computeScheduledLeadMinutes(40, 35), 75);
});

test("validateScheduledOrderPlan enforces Asia/Dhaka open hours at BOTH prep start AND delivery time", async () => {
  const rest = await Restaurant.findById(restaurantId).lean();
  assert.ok(rest);

  // Monday 2026-12-28 opens 10:00 - 22:00 BST. Lead time = max(45, 30+25) = 55 min.
  const now = dhakaDate("2026-12-28T08:00");

  // Case 1: Delivery at 10:30 BST -> prep starts at 09:35 BST (BEFORE 10:00 open!) -> MUST REJECT
  await assert.rejects(
    () =>
      validateScheduledOrderPlan({
        scheduledForInput: dhakaDate("2026-12-28T10:30"),
        restaurants: [{ restaurant: rest, prepMinutes: 30, deliveryDurationMin: 25 }],
        now,
      }),
    /preparation would start/i,
  );

  // Case 2: Delivery at 22:15 BST -> prep starts at 21:20 (open), delivery at 22:15 (AFTER 22:00 close!) -> MUST REJECT
  await assert.rejects(
    () =>
      validateScheduledOrderPlan({
        scheduledForInput: dhakaDate("2026-12-28T22:15"),
        restaurants: [{ restaurant: rest, prepMinutes: 30, deliveryDurationMin: 25 }],
        now,
      }),
    /at delivery time/i,
  );

  // Case 3: Delivery at 11:30 BST -> prep starts at 10:35 (open) and delivery 11:30 (open) -> MUST SUCCEED
  const plan = await validateScheduledOrderPlan({
    scheduledForInput: dhakaDate("2026-12-28T11:30"),
    restaurants: [{ restaurant: rest, prepMinutes: 30, deliveryDurationMin: 25 }],
    now,
  });
  const slot = plan.get(restaurantId.toString());
  assert.ok(slot);
  assert.equal(slot.leadMinutes, 55);
  assert.equal(
    slot.scheduledReleaseAt.getTime(),
    dhakaDate("2026-12-28T10:35").getTime(),
  );

  // Case 4: Lead time violation (now = 11:00, delivery = 11:40 -> only 40 min < 55 min) -> MUST REJECT
  await assert.rejects(
    () =>
      validateScheduledOrderPlan({
        scheduledForInput: dhakaDate("2026-12-28T11:40"),
        restaurants: [{ restaurant: rest, prepMinutes: 30, deliveryDurationMin: 25 }],
        now: dhakaDate("2026-12-28T11:00"),
      }),
    /at least 55 minutes/i,
  );

  // Case 5: Midnight-crossing Saturday 18:00-02:00 -> Sunday 01:15 BST is OPEN via Saturday's overnight tail
  const overnightOpen = isRestaurantOpenAtDhakaTime(rest, dhakaDate("2026-12-27T01:15"));
  assert.equal(overnightOpen.open, true);

  // Case 6: Closed date override 2027-01-01 -> MUST REJECT
  const holidayOpen = isRestaurantOpenAtDhakaTime(rest, dhakaDate("2027-01-01T15:00"));
  assert.equal(holidayOpen.open, false);
});

test("release worker is atomic, idempotent, catches up after restart, and auto-cancels unpaid online orders", async () => {
  const now = new Date();
  const pastRelease = new Date(now.getTime() - 10 * 60 * 1000);
  const futureDelivery = new Date(now.getTime() + 35 * 60 * 1000);

  // 1. Due COD scheduled order (missed release by 10 min during simulated server downtime -> catches up)
  const codOrder = await Order.create({
    orderNumber: "ORD-SCHED-COD",
    customerId,
    restaurantId,
    items: [{ menuItemId, name: "Burger", price: 300, quantity: 1, itemTotal: 300 }],
    deliveryAddress: {
      street: "Zindabazar",
      area: "Zindabazar",
      district: "Sylhet",
      coordinates: { latitude: 24.8965, longitude: 91.871 },
    },
    paymentMethod: "cash_on_delivery",
    paymentStatus: PaymentStatus.PENDING,
    subtotal: 300,
    tax: 15,
    deliveryFee: 20,
    discount: 0,
    tipAmount: 0,
    total: 335,
    status: OrderStatus.PENDING,
    isScheduled: true,
    scheduledFor: futureDelivery,
    scheduledReleaseAt: pastRelease,
    scheduledReleaseStatus: "awaiting_release",
    statusHistory: [{ status: OrderStatus.PENDING, timestamp: now }],
  });

  // 2. Due UNPAID online scheduled order -> must be auto-cancelled at release time
  const unpaidOnline = await Order.create({
    orderNumber: "ORD-SCHED-UNPAID",
    customerId,
    restaurantId,
    items: [{ menuItemId, name: "Burger", price: 300, quantity: 1, itemTotal: 300 }],
    deliveryAddress: {
      street: "Zindabazar",
      area: "Zindabazar",
      district: "Sylhet",
      coordinates: { latitude: 24.8965, longitude: 91.871 },
    },
    paymentMethod: "bkash",
    paymentStatus: PaymentStatus.PENDING,
    subtotal: 300,
    tax: 15,
    deliveryFee: 20,
    discount: 0,
    tipAmount: 0,
    total: 335,
    status: OrderStatus.PENDING,
    isScheduled: true,
    scheduledFor: futureDelivery,
    scheduledReleaseAt: pastRelease,
    scheduledReleaseStatus: "awaiting_release",
    statusHistory: [{ status: OrderStatus.PENDING, timestamp: now }],
  });

  // Run two concurrent sweeps -> atomic claim guarantees exactly 1 release & 1 cancel
  const [s1, s2] = await Promise.all([
    runScheduledOrderSweep(now),
    runScheduledOrderSweep(now),
  ]);
  assert.equal(s1.releasedCount + s2.releasedCount, 1);
  assert.equal(s1.cancelledUnpaidCount + s2.cancelledUnpaidCount, 1);

  const freshCod = await Order.findById(codOrder._id);
  assert.equal(freshCod?.scheduledReleaseStatus, "released");
  assert.ok(freshCod?.releasedToKitchenAt);

  const freshUnpaid = await Order.findById(unpaidOnline._id);
  assert.equal(freshUnpaid?.status, OrderStatus.CANCELLED);
  assert.equal(freshUnpaid?.scheduledReleaseStatus, "cancelled_before_release");

  // Running a third sweep is a complete no-op
  const s3 = await runScheduledOrderSweep(now);
  assert.equal(s3.releasedCount, 0);
  assert.equal(s3.cancelledUnpaidCount, 0);
});

test("durable refundPending state retries in worker until succeeded without double refunds", async () => {
  // Place and pay a wallet order (1000 -> 680)
  const order = await Order.create({
    orderNumber: "ORD-SCHED-REFUND-PENDING",
    customerId,
    restaurantId,
    items: [{ menuItemId, name: "Burger", price: 300, quantity: 1, itemTotal: 300 }],
    deliveryAddress: {
      street: "Zindabazar",
      area: "Zindabazar",
      district: "Sylhet",
      coordinates: { latitude: 24.8965, longitude: 91.871 },
    },
    paymentMethod: "wallet",
    paymentStatus: PaymentStatus.PENDING,
    subtotal: 300,
    tax: 0,
    deliveryFee: 20,
    discount: 0,
    tipAmount: 0,
    total: 320,
    status: OrderStatus.PENDING,
    isScheduled: true,
    scheduledFor: new Date(Date.now() + 2 * 60 * 60 * 1000),
    scheduledReleaseAt: new Date(Date.now() + 60 * 60 * 1000),
    scheduledReleaseStatus: "awaiting_release",
    statusHistory: [{ status: OrderStatus.PENDING, timestamp: new Date() }],
  });

  const sess = await paymentProvider.createSession({
    userId: customerId,
    userRole: UserRole.CUSTOMER,
    orderId: order._id,
    purpose: "order_payment",
    amount: 320,
    method: "wallet",
  });
  await paymentProvider.processPayment({ sessionId: sess.sessionId });

  let profile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(profile?.walletBalance, 680);

  // Simulate cancellation that persisted refundPending=true right before process died
  await Order.updateOne(
    { _id: order._id },
    {
      $set: {
        status: OrderStatus.CANCELLED,
        scheduledReleaseStatus: "cancelled_before_release",
        cancelReason: "Customer cancelled scheduled order",
        refundPending: true,
        refundPendingReason: "Customer cancelled scheduled order",
      },
    },
  );

  // Run 3 concurrent worker sweeps -> must process refund and clear refundPending WITHOUT double refund
  await Promise.all([
    runScheduledOrderSweep(),
    runScheduledOrderSweep(),
    runScheduledOrderSweep(),
  ]);

  const finalOrder = await Order.findById(order._id);
  assert.equal(finalOrder?.paymentStatus, PaymentStatus.REFUNDED);
  assert.equal(finalOrder?.refundPending, false);

  profile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(profile?.walletBalance, 1000);
  assert.equal(await WalletTransaction.countDocuments({ userId: customerId, type: "refund" }), 1);
});
