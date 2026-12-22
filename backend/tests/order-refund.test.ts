/**
 * Order Cancellation & Exactly-Once Refund Integration Tests.
 *
 * Uses a dedicated local test database (`food-delivery-refund-test`).
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose, { Types } from "mongoose";
import "dotenv/config";

import { UserRole } from "../src/config/constants";
import Cart from "../src/models/Cart";
import CustomerProfile from "../src/models/CustomerProfile";
import DeliverySettings from "../src/models/DeliverySettings";
import MenuItem from "../src/models/MenuItem";
import Order, { OrderStatus, PaymentStatus } from "../src/models/Order";
import PaymentSession from "../src/models/PaymentSession";
import PaymentTransaction from "../src/models/PaymentTransaction";
import Restaurant from "../src/models/Restaurant";
import User from "../src/models/User";
import VendorProfile from "../src/models/VendorProfile";
import WalletTransaction from "../src/models/WalletTransaction";
import { paymentProvider } from "../src/services/payment/payment.provider";
import { smsSimulatorService } from "../src/services/sms-simulator/sms-simulator.service";
import { refundCancelledOrder } from "../src/services/payment/order-refund.service";
import {
  cancelOrder as customerCancelOrder,
  createOrderFromCart,
} from "../src/controllers/order.controller";
import { updateVendorOrderStatus } from "../src/controllers/vendor-order.controller";
import { cancelOrder as adminCancelOrder } from "../src/controllers/admin.orders.controller";

const TEST_MONGO_URI =
  process.env.TEST_REFUND_MONGODB_URI ||
  "mongodb://localhost:27017/food-delivery-refund-test";

function assertLocalTestDb(uri: string): void {
  if (!/^mongodb:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[a-zA-Z0-9_-]*test/i.test(uri)) {
    throw new Error(`Refusing to run refund tests against non-local/non-test URI: ${uri}`);
  }
}

let customerId: Types.ObjectId;
let vendorUserId: Types.ObjectId;
let adminUserId: Types.ObjectId;
let restaurantId: Types.ObjectId;
let menuItemId: Types.ObjectId;

function makeMockRes() {
  const state: { statusCode: number; body: unknown } = { statusCode: 200, body: null };
  const res = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      state.body = payload;
      return res;
    },
  };
  return { res: res as unknown as import("express").Response, state };
}

async function createRegularOrder(params: {
  paymentMethod: "bkash" | "card" | "wallet" | "cash_on_delivery";
  total?: number;
  pay?: boolean;
}) {
  const total = params.total ?? 420;
  const order = await Order.create({
    orderNumber: `ORD-REF-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    customerId,
    restaurantId,
    items: [
      {
        menuItemId,
        name: "Classic Beef Burger",
        price: total - 20,
        quantity: 1,
        itemTotal: total - 20,
      },
    ],
    deliveryAddress: {
      street: "House 12, Zindabazar",
      area: "Zindabazar",
      district: "Sylhet",
      coordinates: { latitude: 24.8965, longitude: 91.871 },
    },
    paymentMethod: params.paymentMethod,
    paymentStatus: PaymentStatus.PENDING,
    subtotal: total - 20,
    tax: 0,
    deliveryFee: 20,
    deliveryFeeOriginal: 20,
    deliveryFeeDiscount: 0,
    deliveryFeeCharged: 20,
    discount: 0,
    tipAmount: 0,
    total,
    status: OrderStatus.PENDING,
    statusHistory: [{ status: OrderStatus.PENDING, timestamp: new Date() }],
  });

  if (params.pay && params.paymentMethod !== "cash_on_delivery") {
    const sessionRes = await paymentProvider.createSession({
      userId: customerId,
      userRole: UserRole.CUSTOMER,
      orderId: order._id,
      purpose: "order_payment",
      amount: total,
      method: params.paymentMethod,
      walletDetails:
        params.paymentMethod === "bkash"
          ? { walletNumber: "01712345678" }
          : undefined,
    });

    let otp: string | undefined;
    if (sessionRes.requiresOtp) {
      const sess = await PaymentSession.findOne({ sessionId: sessionRes.sessionId });
      assert.ok(sess?.otpHash, "Expected hashed OTP on PaymentSession");
      assert.equal((sess as any).otp, undefined, "Plaintext OTP must never be stored in MongoDB");
      const simMsg = smsSimulatorService
        .getMessagesForPhone("01712345678")
        .find((m) => m.sessionId === sessionRes.sessionId);
      otp = simMsg?.otp;
      assert.ok(otp, "Expected OTP in SMS simulator in-memory inbox");
      await paymentProvider.verifyOtp(sessionRes.sessionId, otp);
    }

    await paymentProvider.processPayment({
      sessionId: sessionRes.sessionId,
      otp,
    });
  }

  const fresh = await Order.findById(order._id);
  assert.ok(fresh);
  return fresh;
}

before(async () => {
  process.env.SMS_SIMULATOR_ENABLED = "true";
  process.env.SMS_SIMULATOR_ACCESS_CODE = "test-refund-sim-code";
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

  const customer = await User.create({
    email: "customer.refund@test.com",
    password: "Password@123",
    firstName: "Nadia",
    lastName: "Tester",
    role: UserRole.CUSTOMER,
    phoneNumber: "+8801711111111",
    isEmailVerified: true,
    isActive: true,
  });
  customerId = customer._id;
  await CustomerProfile.create({ userId: customerId, walletBalance: 1000 });

  const vendor = await User.create({
    email: "vendor.refund@test.com",
    password: "Password@123",
    firstName: "Tariq",
    lastName: "Vendor",
    role: UserRole.VENDOR,
    phoneNumber: "+8801722222222",
    isEmailVerified: true,
    isActive: true,
  });
  vendorUserId = vendor._id;

  const admin = await User.create({
    email: "admin.refund@test.com",
    password: "Password@123",
    firstName: "System",
    lastName: "Admin",
    role: UserRole.ADMIN,
    phoneNumber: "+8801733333333",
    isEmailVerified: true,
    isActive: true,
  });
  adminUserId = admin._id;

  const restaurant = await Restaurant.create({
    name: "Refund Kitchen",
    slug: `refund-kitchen-${Date.now()}`,
    description: "Test restaurant for refund guarantees",
    address: {
      street: "Zindabazar",
      area: "Zindabazar",
      district: "Sylhet",
      coordinates: { lat: 24.8965, lng: 91.871 },
    },
    location: { type: "Point", coordinates: [91.871, 24.8965] },
    contactInfo: { phone: "+8801744444444", email: "kitchen@test.com" },
    images: { logo: "https://example.com/l.png", coverPhoto: "https://example.com/c.png" },
    isActive: true,
    approvalStatus: "approved",
  });
  restaurantId = restaurant._id;

  await VendorProfile.create({
    userId: vendorUserId,
    businessName: "Refund Kitchen LLC",
    businessLicense: "LIC-TEST-001",
    taxId: "TIN-TEST-001",
    restaurantIds: [restaurantId],
  });

  const item = await MenuItem.create({
    restaurantId,
    name: "Classic Beef Burger",
    description: "Juicy burger",
    price: 400,
    isAvailable: true,
    stockStatus: "available",
  });
  menuItemId = item._id;
});

test("cancelling a paid bKash regular order refunds transaction and session exactly once", async () => {
  const order = await createRegularOrder({ paymentMethod: "bkash", total: 420, pay: true });
  assert.equal(order.paymentStatus, PaymentStatus.PAID);
  assert.ok(order.transactionId);

  const first = await refundCancelledOrder(order, "Customer changed mind");
  assert.equal(first.refunded, true);
  assert.equal(first.alreadyRefunded, false);
  assert.equal(first.refundedAmount, 420);

  const txn = await PaymentTransaction.findOne({ transactionId: order.transactionId });
  assert.equal(txn?.status, "refunded");
  assert.equal(txn?.refundedAmount, 420);

  const sess = await PaymentSession.findOne({ transactionId: order.transactionId });
  assert.equal(sess?.status, "refunded");

  const updatedOrder = await Order.findById(order._id);
  assert.equal(updatedOrder?.paymentStatus, PaymentStatus.REFUNDED);
  assert.equal(updatedOrder?.refundLineItems.length, 1);

  // Second call must be a no-op
  const second = await refundCancelledOrder(updatedOrder!, "Retry cancel");
  assert.equal(second.refunded, false);
  assert.equal(second.alreadyRefunded, true);
  assert.equal(second.refundedAmount, 0);
});

test("10x concurrent refund calls on a paid wallet order credit wallet balance exactly once", async () => {
  const order = await createRegularOrder({ paymentMethod: "wallet", total: 350, pay: true });

  const afterPayProfile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(afterPayProfile?.walletBalance, 650);

  // Fire 10 parallel refund attempts on fresh order copies
  const results = await Promise.all(
    Array.from({ length: 10 }, async () => {
      const freshOrder = await Order.findById(order._id);
      return refundCancelledOrder(freshOrder!, "Concurrent cancel test");
    }),
  );

  const winners = results.filter((r) => r.refunded);
  assert.equal(winners.length, 1, "Exactly one concurrent caller must execute the refund");
  assert.equal(winners[0].refundedAmount, 350);

  const finalProfile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(finalProfile?.walletBalance, 1000, "Wallet balance must be restored exactly once");

  const refundTxns = await WalletTransaction.find({ userId: customerId, type: "refund" });
  assert.equal(refundTxns.length, 1, "Exactly one wallet refund ledger entry must exist");

  const payTxn = await PaymentTransaction.findOne({ transactionId: order.transactionId });
  assert.equal(payTxn?.status, "refunded");
  assert.equal(payTxn?.refundedAmount, 350);
});

test("cancelling a COD unpaid order does not trigger any refund", async () => {
  const order = await createRegularOrder({ paymentMethod: "cash_on_delivery", total: 300, pay: false });
  assert.equal(order.paymentStatus, PaymentStatus.PENDING);

  const res = await refundCancelledOrder(order, "Cancelled COD");
  assert.equal(res.refunded, false);
  assert.equal(res.refundedAmount, 0);

  const updated = await Order.findById(order._id);
  assert.equal(updated?.paymentStatus, PaymentStatus.PENDING);
});

test("customer cancelOrder controller refunds paid order and rejects concurrent duplicate cancel", async () => {
  const order = await createRegularOrder({ paymentMethod: "wallet", total: 250, pay: true });

  const runCancel = () =>
    new Promise<{ statusCode: number; error?: Error }>((resolve) => {
      const { res, state } = makeMockRes();
      const req = {
        params: { orderId: order._id.toString() },
        body: { reason: "Ordered wrong dish" },
        user: { _id: customerId, role: UserRole.CUSTOMER },
      } as unknown as import("express").Request;

      customerCancelOrder(req, res, (err?: unknown) => {
        resolve({ statusCode: 400, error: err as Error });
      }).then(() => {
        if (state.body) resolve({ statusCode: state.statusCode });
      });
    });

  const [r1, r2] = await Promise.all([runCancel(), runCancel()]);
  const successes = [r1, r2].filter((r) => !r.error && r.statusCode === 200);
  const failures = [r1, r2].filter((r) => Boolean(r.error));

  assert.equal(successes.length, 1);
  assert.equal(failures.length, 1);

  const finalOrder = await Order.findById(order._id);
  assert.equal(finalOrder?.status, OrderStatus.CANCELLED);
  assert.equal(finalOrder?.paymentStatus, PaymentStatus.REFUNDED);

  const profile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(profile?.walletBalance, 1000);
});

test("vendor cancellation controller refunds paid regular order automatically", async () => {
  const order = await createRegularOrder({ paymentMethod: "wallet", total: 200, pay: true });

  const { res, state } = makeMockRes();
  let caughtErr: unknown = null;
  const req = {
    params: { orderId: order._id.toString() },
    body: { status: OrderStatus.CANCELLED, note: "Kitchen out of ingredients" },
    user: { _id: vendorUserId, role: UserRole.VENDOR },
  } as unknown as import("express").Request;

  await updateVendorOrderStatus(req, res, (err?: unknown) => {
    caughtErr = err;
  });

  assert.equal(caughtErr, null);
  assert.equal(state.statusCode, 200);

  const finalOrder = await Order.findById(order._id);
  assert.equal(finalOrder?.status, OrderStatus.CANCELLED);
  assert.equal(finalOrder?.paymentStatus, PaymentStatus.REFUNDED);

  const profile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(profile?.walletBalance, 1000);
});

test("admin cancelOrder controller refunds paid regular order automatically", async () => {
  const order = await createRegularOrder({ paymentMethod: "wallet", total: 180, pay: true });

  const { res, state } = makeMockRes();
  let caughtErr: unknown = null;
  const req = {
    params: { id: order._id.toString() },
    body: { reason: "Fraudulent duplicate" },
    user: { _id: adminUserId, role: UserRole.ADMIN },
  } as unknown as import("express").Request;

  await adminCancelOrder(req, res, (err?: unknown) => {
    caughtErr = err;
  });

  assert.equal(caughtErr, null);
  assert.equal(state.statusCode, 200);

  const finalOrder = await Order.findById(order._id);
  assert.equal(finalOrder?.status, OrderStatus.CANCELLED);
  assert.equal(finalOrder?.paymentStatus, PaymentStatus.REFUNDED);

  const profile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(profile?.walletBalance, 1000);
});

test("crash recovery (Crash Point 1): crash between claiming refund and crediting wallet recovers exactly once under concurrent retries", async () => {
  const order = await createRegularOrder({ paymentMethod: "wallet", total: 310, pay: true });
  assert.ok(order.transactionId);

  let profile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(profile?.walletBalance, 690);

  // Simulate process crash immediately after claimRefund() — BEFORE completePendingWalletCredits()
  const claim = await paymentProvider.claimRefund(
    order.transactionId,
    310,
    "Cancelled before crash",
  );
  assert.equal(claim.walletCreditPending, true);

  let txn = await PaymentTransaction.findOne({ transactionId: order.transactionId });
  assert.equal(txn?.status, "refunded");
  assert.equal(txn?.refundEntries?.[0]?.walletCreditPending, true);
  profile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(profile?.walletBalance, 690);

  // Simulate restart recovery + concurrent refund retries racing simultaneously
  const [rec1, rec2, retried] = await Promise.all([
    paymentProvider.recoverPendingRefunds(),
    paymentProvider.recoverPendingRefunds(),
    refundCancelledOrder(order, "Retry after restart"),
  ]);
  assert.ok(rec1.recoveredTransactions + rec2.recoveredTransactions >= 1);
  assert.equal(retried.alreadyRefunded, true);

  // Wallet credited EXACTLY ONCE (690 + 310 = 1000), ledger has 1 entry, pending flag cleared
  profile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(profile?.walletBalance, 1000);
  assert.ok(profile?.appliedRefundIds?.includes(claim.refundId));

  const walletTxns = await WalletTransaction.find({ userId: customerId, type: "refund" });
  assert.equal(walletTxns.length, 1);
  assert.equal(walletTxns[0].refundId, claim.refundId);

  txn = await PaymentTransaction.findOne({ transactionId: order.transactionId });
  assert.equal(txn?.refundEntries?.[0]?.walletCreditPending, false);
  assert.ok(txn?.refundEntries?.[0]?.walletCreditedAt);

  const finalOrder = await Order.findById(order._id);
  assert.equal(finalOrder?.paymentStatus, PaymentStatus.REFUNDED);
});

test("crash recovery (Crash Point 2): crash after crediting wallet but before ledger/flag clear never double-credits", async () => {
  const order = await createRegularOrder({ paymentMethod: "wallet", total: 240, pay: true });
  assert.ok(order.transactionId);

  const claim = await paymentProvider.claimRefund(order.transactionId, 240, "Crash point 2");

  // Simulate CustomerProfile atomic credit succeeding right before process crashes
  await CustomerProfile.findOneAndUpdate(
    { userId: customerId, appliedRefundIds: { $ne: claim.refundId } },
    { $inc: { walletBalance: 240 }, $push: { appliedRefundIds: claim.refundId } },
  );

  let profile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(profile?.walletBalance, 1000);
  assert.equal(await WalletTransaction.countDocuments({ userId: customerId, type: "refund" }), 0);

  await paymentProvider.recoverPendingRefunds();

  // Wallet balance MUST STILL BE 1000 (no double credit!), ledger created once, pending flag cleared
  profile = await CustomerProfile.findOne({ userId: customerId });
  assert.equal(profile?.walletBalance, 1000);
  assert.equal(await WalletTransaction.countDocuments({ userId: customerId, type: "refund" }), 1);

  const txn = await PaymentTransaction.findOne({ transactionId: order.transactionId });
  assert.equal(txn?.refundEntries?.[0]?.walletCreditPending, false);
});

test("checkout createOrderFromCart creates a genuine multi-item order (items.length === 2)", async () => {
  await DeliverySettings.create({
    minFee: 10,
    includedKm: 2,
    includedDistanceFee: 20,
    perKmRate: 8,
    maxFee: 200,
    maxDeliveryDistanceKm: 15,
    detourFactor: 1.3,
  });

  const fries = await MenuItem.create({
    restaurantId,
    name: "Crispy French Fries",
    description: "Golden fries",
    price: 120,
    isAvailable: true,
    stockStatus: "available",
  });

  await Cart.create({
    userId: customerId,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    items: [
      {
        key: `${restaurantId.toString()}::${menuItemId.toString()}`,
        restaurantId,
        restaurantName: "Refund Kitchen",
        menuItemId,
        name: "Classic Beef Burger",
        price: 400,
        quantity: 1,
        variants: [],
        addons: [],
      },
      {
        key: `${restaurantId.toString()}::${fries._id.toString()}`,
        restaurantId,
        restaurantName: "Refund Kitchen",
        menuItemId: fries._id,
        name: "Crispy French Fries",
        price: 120,
        quantity: 2,
        variants: [],
        addons: [],
      },
    ],
  });

  const customerUser = await User.findById(customerId);
  assert.ok(customerUser);

  const { res, state } = makeMockRes();
  let caughtErr: unknown = null;
  const req = {
    body: {
      deliveryAddress: {
        street: "House 12, Zindabazar",
        area: "Zindabazar",
        district: "Sylhet",
        coordinates: { latitude: 24.8965, longitude: 91.871 },
      },
      paymentMethod: "cash_on_delivery",
    },
    user: customerUser,
  } as unknown as import("express").Request;

  await createOrderFromCart(req, res, (err?: unknown) => {
    caughtErr = err;
  });

  assert.equal(caughtErr, null);
  assert.equal(state.statusCode, 201);

  const createdOrders = await Order.find({ customerId });
  assert.equal(createdOrders.length, 1);
  assert.equal(createdOrders[0].items.length, 2, "Checkout must persist all items in a single multi-item order");
  assert.equal(createdOrders[0].subtotal, 400 + 120 * 2);
});
