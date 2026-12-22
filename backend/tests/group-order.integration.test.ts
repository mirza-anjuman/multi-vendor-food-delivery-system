/**
 * Integration, Concurrency Race, and Crash-Recovery Test Suite for "Order Together".
 *
 * Connects ONLY to a dedicated local test database (`food-delivery-group-test`).
 * Aborts immediately if the configured MongoDB host is not local.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose, { Types } from "mongoose";
import "dotenv/config";

import { UserRole } from "../src/config/constants";
import Campaign, { CampaignType } from "../src/models/Campaign";
import Cart from "../src/models/Cart";
import Coupon, { CouponType } from "../src/models/Coupon";
import CustomerProfile from "../src/models/CustomerProfile";
import DeliverySettings from "../src/models/DeliverySettings";
import GroupCart, { GroupCartStatus } from "../src/models/GroupCart";
import GroupPaymentShare, { GroupShareStatus } from "../src/models/GroupPaymentShare";
import MenuItem from "../src/models/MenuItem";
import Order, { OrderStatus, PaymentStatus } from "../src/models/Order";
import PaymentSession from "../src/models/PaymentSession";
import PaymentTransaction from "../src/models/PaymentTransaction";
import Restaurant from "../src/models/Restaurant";
import User from "../src/models/User";
import { paymentProvider } from "../src/services/payment/payment.provider";
import { smsSimulatorService } from "../src/services/sms-simulator/sms-simulator.service";
import {
  ActorUser,
  addItemToGroupCart,
  cancelGroupCart,
  createGroupCart,
  getGroupCartViewForUser,
  handleGroupSharePaymentSucceeded,
  initiateGroupSharePayment,
  joinGroupCart,
  lockGroupCart,
  recoverGroupCart,
  refundAllPaidSharesForGroup,
  refundPlacedGroupOrder,
  removeGroupItem,
  removeParticipantByHost,
  runGroupOrderSweep,
  setParticipantReady,
  startGroupCheckout,
  tryFinalizeGroupOrder,
  unlockGroupCart,
  updateGroupItem,
  updateGroupSettings,
} from "../src/services/group-order/group-cart.service";
import { checkGroupOrderIntegrity } from "../src/services/group-order/group-integrity.service";
import { fromPaisa } from "../src/services/group-order/group-pricing.service";

const TEST_MONGO_URI =
  process.env.TEST_MONGODB_URI || "mongodb://localhost:27017/food-delivery-group-test";

function assertLocalTestDb(uri: string): void {
  if (!/^mongodb:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[a-zA-Z0-9_-]*test/i.test(uri)) {
    throw new Error(`Refusing to run integration tests against non-local/non-test URI: ${uri}`);
  }
}

const SYLHET_ADDR = {
  street: "House 42, Zindabazar Road",
  apartment: "Apt 4B",
  area: "Zindabazar",
  district: "Sylhet",
  coordinates: { latitude: 24.8965, longitude: 91.871 },
};

let host: ActorUser;
let guest1: ActorUser;
let guest2: ActorUser;
let guest3: ActorUser;
let restaurantId: Types.ObjectId;
let itemBurgerId: Types.ObjectId; // ৳250
let itemBiryaniId: Types.ObjectId; // ৳350
let itemDrinkId: Types.ObjectId; // ৳100

async function makeCustomer(email: string, firstName: string, lastName: string, phone: string): Promise<ActorUser> {
  const user = await User.create({
    email,
    password: "Password@1234",
    firstName,
    lastName,
    phoneNumber: phone,
    role: UserRole.CUSTOMER,
    isEmailVerified: true,
    isActive: true,
    onboardingCompleted: true,
  });
  await CustomerProfile.create({ userId: user._id });
  return {
    _id: user._id as Types.ObjectId,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phoneNumber: user.phoneNumber,
    profileImage: user.profileImage,
    role: user.role,
  };
}

/** Helper to complete a mock bKash share payment end-to-end (initiate -> OTP -> process -> group hook). */
function getSimulatedOtpOrFail(sessionId: string, phone: string): string {
  const msgs = smsSimulatorService.getMessagesForPhone(phone);
  const match = msgs.find((m) => m.sessionId === sessionId);
  assert.ok(match?.otp, `Expected 6-digit OTP in in-memory SMS simulator for session ${sessionId}`);
  return match.otp;
}

async function payShareFully(
  inviteCode: string,
  shareId: string,
  payer: ActorUser,
  walletNumber = "01712345678",
) {
  const sess = await initiateGroupSharePayment({
    inviteCode,
    shareId,
    payer,
    method: "bkash",
    walletDetails: { walletNumber, pin: "1234" },
  });
  const dbSession = await PaymentSession.findOne({ sessionId: sess.sessionId });
  assert.ok(dbSession?.otpHash, "Expected hashed OTP to be persisted on session");
  assert.equal((dbSession as any).otp, undefined, "Plaintext OTP must never be stored in MongoDB");
  const otp = getSimulatedOtpOrFail(sess.sessionId, walletNumber);
  await paymentProvider.verifyOtp(sess.sessionId, otp);
  const exec = await paymentProvider.processPayment({
    sessionId: sess.sessionId,
    otp,
  });
  const hook = await handleGroupSharePaymentSucceeded({
    groupCartId: dbSession.groupCartId!,
    groupShareId: dbSession.groupShareId!,
    payerUserId: payer._id,
    paymentMethod: dbSession.method,
    transactionId: exec.transactionId,
    amount: exec.amount,
  });
  return { sess, exec, hook };
}

before(async () => {
  process.env.SMS_SIMULATOR_ENABLED = "true";
  process.env.SMS_SIMULATOR_ACCESS_CODE = "test-group-order-sim-code";
  assertLocalTestDb(TEST_MONGO_URI);
  process.env.GROUP_MIN_DEADLINE_SECONDS = "1";
  process.env.GROUP_PAYMENT_WINDOW_SECONDS = "60";
  await mongoose.connect(TEST_MONGO_URI);
  await Promise.all([
    GroupCart.syncIndexes(),
    GroupPaymentShare.syncIndexes(),
    Order.syncIndexes(),
    PaymentSession.syncIndexes(),
    PaymentTransaction.syncIndexes(),
  ]);
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all([
    GroupCart.syncIndexes(),
    GroupPaymentShare.syncIndexes(),
    Order.syncIndexes(),
  ]);

  await DeliverySettings.getSettings();

  host = await makeCustomer("host@test.com", "Alice", "Host", "+8801711000001");
  guest1 = await makeCustomer("guest1@test.com", "Bob", "Guest", "+8801711000002");
  guest2 = await makeCustomer("guest2@test.com", "Carol", "Guest", "+8801711000003");
  guest3 = await makeCustomer("guest3@test.com", "Dave", "Guest", "+8801711000004");

  const rest = await Restaurant.create({
    name: "Sylhet Spice Kitchen",
    slug: `sylhet-spice-${Date.now()}`,
    description: "Authentic Sylheti cuisine for group orders",
    address: {
      street: "Amberkhana Point",
      area: "Amberkhana",
      district: "Sylhet",
      coordinates: { lat: 24.9048, lng: 91.8687 },
    },
    location: { type: "Point", coordinates: [91.8687, 24.9048] },
    locationVerified: true,
    contactInfo: { phone: "+8801711999999", email: "kitchen@test.com" },
    cuisineType: ["Bangladeshi"],
    images: { logo: "/logo.png", coverPhoto: "/cover.png" },
    isActive: true,
    approvalStatus: "approved",
    isTemporarilyClosed: false,
    deliveryFee: 30,
  });
  restaurantId = rest._id as Types.ObjectId;

  const [burger, biryani, drink] = await MenuItem.insertMany([
    {
      restaurantId,
      name: "Classic Beef Burger",
      description: "Juicy grilled beef patty with cheddar",
      price: 250,
      isAvailable: true,
      stockStatus: "available",
    },
    {
      restaurantId,
      name: "Kacchi Biryani",
      description: "Fragrant basmati rice with tender mutton",
      price: 350,
      isAvailable: true,
      stockStatus: "available",
    },
    {
      restaurantId,
      name: "Borhani",
      description: "Traditional spiced yogurt drink",
      price: 100,
      isAvailable: true,
      stockStatus: "available",
    },
  ]);
  itemBurgerId = burger._id as Types.ObjectId;
  itemBiryaniId = biryani._id as Types.ObjectId;
  itemDrinkId = drink._id as Types.ObjectId;
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

// ── 1. Core Lifecycle, Personal Cart Copy, Cap, Ready, Privacy ───

test("Full Split-Bill lifecycle: copy from personal cart (leaves personal cart intact), cap, ready reset, privacy redaction, and exact share sum", async () => {
  // Seed host's personal cart
  await Cart.create({
    userId: host._id,
    expiresAt: new Date(Date.now() + 86400_000),
    items: [
      {
        key: `${restaurantId}:${itemBiryaniId}`,
        restaurantId,
        restaurantName: "Sylhet Spice Kitchen",
        menuItemId: itemBiryaniId,
        name: "Kacchi Biryani",
        price: 350,
        quantity: 1,
        variants: [],
        addons: [],
      },
    ],
  });

  // Create group with copyFromPersonalCart=true & cap ৳400
  const group = await createGroupCart({
    host,
    restaurantId: restaurantId.toString(),
    perPersonCap: 400,
    copyFromPersonalCart: true,
  });
  assert.equal(group.items.length, 1);
  assert.equal(group.items[0].lineTotalPaisa, 35000);

  // Personal cart MUST remain untouched
  const personalAfter = await Cart.findOne({ userId: host._id });
  assert.equal(personalAfter?.items.length, 1);

  // Guests join
  await joinGroupCart(group.inviteCode, guest1);
  await joinGroupCart(group.inviteCode, guest2);
  await joinGroupCart(group.inviteCode, guest3); // will add 0 items

  // Guest 1 adds burger (৳250) and marks Ready
  const afterAdd = await addItemToGroupCart({
    inviteCode: group.inviteCode,
    user: guest1,
    menuItemId: itemBurgerId.toString(),
    quantity: 1,
  });
  await setParticipantReady(group.inviteCode, guest1, true);

  // Guest 1 tries to exceed ৳400 cap (+ ৳250 = ৳500) -> rejected
  await assert.rejects(
    () =>
      addItemToGroupCart({
        inviteCode: group.inviteCode,
        user: guest1,
        menuItemId: itemBurgerId.toString(),
        quantity: 1,
      }),
    /cap/i,
  );

  // Guest 1 edits own item (adds ৳100 drink -> ৳350 <= ৳400) -> resets Ready to false!
  await addItemToGroupCart({
    inviteCode: group.inviteCode,
    user: guest1,
    menuItemId: itemDrinkId.toString(),
    quantity: 1,
  });
  const afterEdit = await GroupCart.findById(group._id);
  const g1Row = afterEdit?.participants.find((p) => p.userId.toString() === guest1._id.toString());
  assert.equal(g1Row?.isReady, false);

  // Guest 2 adds ৳100 drink; tries to remove Guest 1's item -> 403 Forbidden
  await addItemToGroupCart({
    inviteCode: group.inviteCode,
    user: guest2,
    menuItemId: itemDrinkId.toString(),
    quantity: 1,
  });
  const g1Item = afterAdd.items.find((i) => i.addedByUserId.toString() === guest1._id.toString())!;
  await assert.rejects(
    () => removeGroupItem({ inviteCode: group.inviteCode, user: guest2, itemId: g1Item._id.toString() }),
    /own items/i,
  );

  // Host tries to lower cap below highest current participant subtotal (৳350) -> rejected!
  await assert.rejects(
    () =>
      updateGroupSettings({
        inviteCode: group.inviteCode,
        host,
        perPersonCap: 300,
      }),
    /highest current participant subtotal/i,
  );

  // Lock & unlock before payment works
  await lockGroupCart(group.inviteCode, host);
  await unlockGroupCart(group.inviteCode, host);
  await lockGroupCart(group.inviteCode, host);

  // Start Split Bill checkout: COD must be rejected!
  await assert.rejects(
    () =>
      startGroupCheckout({
        inviteCode: group.inviteCode,
        host,
        deliveryAddress: SYLHET_ADDR,
        paymentMode: "split_bill",
        hostPaymentMethod: "cash_on_delivery",
      }),
    /Cash on delivery is not available/i,
  );

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "split_bill",
  });
  assert.equal(started.groupCart.status, GroupCartStatus.AWAITING_PAYMENT);
  assert.equal(started.order, null, "Kitchen must NOT receive order before all shares are paid");

  // Unlock after payment started must fail
  await assert.rejects(() => unlockGroupCart(group.inviteCode, host), /unlock/i);

  // Dave (0 items) owes ৳0 (waived)
  const daveShare = started.shares.find((s) => s.participantUserId.toString() === guest3._id.toString())!;
  assert.equal(daveShare.totalPaisa, 0);
  assert.equal(daveShare.status, GroupShareStatus.WAIVED);

  // Privacy check: guest1 cannot see host's full street/apartment/coordinates
  const guestView = await getGroupCartViewForUser(group.inviteCode, guest1);
  assert.equal((guestView.groupCart.deliveryAddress as Record<string, unknown>)?.street, undefined);
  assert.equal((guestView.groupCart.deliveryAddress as Record<string, unknown>)?.coordinates, undefined);
  assert.equal(guestView.groupCart.deliveryAddress?.area, "Zindabazar");

  // Pay all 3 non-zero shares (Host pays own, Guest1 pays own, Host covers Guest2's share!)
  const hostShare = started.shares.find((s) => s.participantUserId.toString() === host._id.toString())!;
  const g1Share = started.shares.find((s) => s.participantUserId.toString() === guest1._id.toString())!;
  const g2Share = started.shares.find((s) => s.participantUserId.toString() === guest2._id.toString())!;

  // Guest1 tries to pay Guest2's share -> Forbidden
  await assert.rejects(
    () =>
      initiateGroupSharePayment({
        inviteCode: group.inviteCode,
        shareId: g2Share._id.toString(),
        payer: guest1,
        method: "bkash",
        walletDetails: { walletNumber: "01712345678" },
      }),
    /only pay your own share/i,
  );

  // Host pays own share
  const r1 = await payShareFully(group.inviteCode, hostShare._id.toString(), host);
  assert.equal(r1.hook.order, null);

  // Guest1 cannot see Host's paymentMethod or transactionId
  const guestViewMid = await getGroupCartViewForUser(group.inviteCode, guest1);
  const hostShareFromGuest = guestViewMid.shares.find((s) => s.participantUserId === host._id.toString());
  assert.equal(hostShareFromGuest?.paymentMethod, undefined);
  assert.equal(hostShareFromGuest?.transactionId, undefined);

  // Guest1 pays own share
  const r2 = await payShareFully(group.inviteCode, g1Share._id.toString(), guest1);
  assert.equal(r2.hook.order, null);

  // Host covers Guest2's unpaid share -> triggers exact single Order creation!
  const r3 = await payShareFully(group.inviteCode, g2Share._id.toString(), host);
  assert.ok(r3.hook.order, "Order must be created once final share is paid");
  assert.equal(r3.hook.groupCart?.status, GroupCartStatus.PLACED);

  // Shares sum equals exact Order total
  const sharesSumPaisa = started.shares.reduce((s, sh) => s + sh.totalPaisa, 0);
  assert.equal(fromPaisa(sharesSumPaisa), r3.hook.order.total);

  // Integrity check passes with 0 violations
  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});

// ── 2. Coupon & Campaign Counted Once & Released on Cancel ───────

test("Coupon & Campaign usage is counted strictly once per group order and released on cancel", async () => {
  const coupon = await Coupon.create({
    code: "GRP100",
    type: CouponType.FIXED,
    value: 100,
    minOrderAmount: 200,
    validFrom: new Date(Date.now() - 60_000),
    validTo: new Date(Date.now() + 86400_000),
    usageLimit: 5,
    perUserLimit: 1,
    isActive: true,
  });

  const campaign = await Campaign.create({
    name: "Group Promo 50",
    type: CampaignType.DISCOUNT,
    rules: {
      minOrderAmount: 200,
      discountType: "fixed",
      discountValue: 50,
      applicableRestaurants: [restaurantId],
      applicableCategories: [],
      applicableCuisineTypes: [],
      userTiers: [],
      firstOrderOnly: false,
      maxRedemptions: 10,
      maxPerUser: 2,
    },
    schedule: { start: new Date(Date.now() - 60_000), end: new Date(Date.now() + 86400_000) },
    isActive: true,
    budget: { total: 5000, used: 0 },
  });

  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await joinGroupCart(group.inviteCode, guest1);
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: guest1, menuItemId: itemBurgerId.toString(), quantity: 1 });
  await lockGroupCart(group.inviteCode, host);

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "split_bill",
    couponCode: "GRP100",
  });

  // Coupon must NOT be consumed while merely AWAITING_PAYMENT
  const couponMid = await Coupon.findById(coupon._id);
  assert.equal(couponMid?.usedCount, 0);

  // Pay both shares -> Order placed -> Coupon & Campaign consumed strictly ONCE
  for (const s of started.shares) {
    await payShareFully(group.inviteCode, s._id.toString(), host);
  }

  // Re-running finalize / sweep must NOT double-count coupon or campaign
  await runGroupOrderSweep();

  const couponPlaced = await Coupon.findById(coupon._id);
  const campPlaced = await Campaign.findById(campaign._id);
  assert.equal(couponPlaced?.usedCount, 1);
  assert.equal(couponPlaced?.usedBy.length, 1);
  assert.equal(campPlaced?.redemptions.length, 1);
  assert.equal(campPlaced?.budget.used, 50);

  // Cancel the placed order -> refunds all paid shares & releases coupon/campaign ONCE
  const placedOrder = await Order.findOne({ groupCartId: group._id });
  assert.ok(placedOrder);
  placedOrder.status = OrderStatus.CANCELLED;
  await placedOrder.save();
  await refundPlacedGroupOrder(placedOrder, "Host cancelled placed order");
  // Idempotent second call must NOT decrement below 0
  await refundPlacedGroupOrder(placedOrder, "Host cancelled placed order");

  const couponAfterCancel = await Coupon.findById(coupon._id);
  const campAfterCancel = await Campaign.findById(campaign._id);
  assert.equal(couponAfterCancel?.usedCount, 0);
  assert.equal(couponAfterCancel?.usedBy.length, 0);
  assert.equal(campAfterCancel?.redemptions.length, 0);
  assert.equal(campAfterCancel?.budget.used, 0);

  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});

// ── 3. All 5 Concurrency Race Conditions ─────────────────────────

test("Race 1: Simultaneous adds exceeding per-person cap serialize cleanly without exceeding cap", async () => {
  const group = await createGroupCart({
    host,
    restaurantId: restaurantId.toString(),
    perPersonCap: 300, // allows at most 1 burger (৳250), NOT 2 (৳500)
  });

  const results = await Promise.allSettled([
    addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBurgerId.toString(), quantity: 1 }),
    addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBurgerId.toString(), quantity: 1 }),
    addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBurgerId.toString(), quantity: 1 }),
  ]);

  const succeeded = results.filter((r) => r.status === "fulfilled");
  const failed = results.filter((r) => r.status === "rejected");
  assert.equal(succeeded.length, 1, "Exactly one add must succeed under ৳300 cap");
  assert.equal(failed.length, 2, "The two racing adds exceeding cap must be rejected");

  const finalGroup = await GroupCart.findById(group._id);
  const hostSubtotal = finalGroup!.items.reduce((s, i) => s + i.lineTotalPaisa, 0);
  assert.equal(hostSubtotal, 25000);
});

test("Race 2: Item add racing host Lock is strictly serialized", async () => {
  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await joinGroupCart(group.inviteCode, guest1);
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });

  const [addRes, lockRes] = await Promise.allSettled([
    addItemToGroupCart({ inviteCode: group.inviteCode, user: guest1, menuItemId: itemBurgerId.toString(), quantity: 1 }),
    lockGroupCart(group.inviteCode, host),
  ]);

  assert.equal(lockRes.status, "fulfilled", "Lock must succeed");
  const finalGroup = await GroupCart.findById(group._id);
  assert.equal(finalGroup?.status, GroupCartStatus.LOCKED);

  // Either guest's add committed BEFORE lock (items.length === 2), or it was rejected cleanly (items.length === 1)
  if (addRes.status === "fulfilled") {
    assert.equal(finalGroup?.items.length, 2);
  } else {
    assert.equal(finalGroup?.items.length, 1);
  }
});

test("Race 3 & 4: Double-click pay & two people (guest + host) paying the same share simultaneously", async () => {
  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await joinGroupCart(group.inviteCode, guest1);
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: guest1, menuItemId: itemBurgerId.toString(), quantity: 1 });
  await lockGroupCart(group.inviteCode, host);

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "split_bill",
  });
  const g1Share = started.shares.find((s) => s.participantUserId.toString() === guest1._id.toString())!;

  // Race 4: Guest1 and Host simultaneously try to pay Guest1's share -> strictly ONE claim succeeds!
  const twoPayers = await Promise.allSettled([
    initiateGroupSharePayment({
      inviteCode: group.inviteCode,
      shareId: g1Share._id.toString(),
      payer: guest1,
      method: "bkash",
      walletDetails: { walletNumber: "01712345678" },
    }),
    initiateGroupSharePayment({
      inviteCode: group.inviteCode,
      shareId: g1Share._id.toString(),
      payer: host,
      method: "bkash",
      walletDetails: { walletNumber: "01799999999" },
    }),
  ]);
  const winners = twoPayers.filter((r) => r.status === "fulfilled");
  const losers = twoPayers.filter((r) => r.status === "rejected");
  assert.equal(winners.length, 1, "Only one payer can hold the share payment lock");
  assert.equal(losers.length, 1, "Second concurrent payer must receive conflict");

  // Race 3: Double-click pay with SAME idempotencyKey returns the exact same sessionId!
  const hostShare = started.shares.find((s) => s.participantUserId.toString() === host._id.toString())!;
  const idemKey = `idem_${Date.now()}`;
  const firstClick = await initiateGroupSharePayment({
    inviteCode: group.inviteCode,
    shareId: hostShare._id.toString(),
    payer: host,
    method: "bkash",
    walletDetails: { walletNumber: "01712345678" },
    idempotencyKey: idemKey,
  });
  const secondClick = await initiateGroupSharePayment({
    inviteCode: group.inviteCode,
    shareId: hostShare._id.toString(),
    payer: host,
    method: "bkash",
    walletDetails: { walletNumber: "01712345678" },
    idempotencyKey: idemKey,
  });
  assert.equal(firstClick.sessionId, secondClick.sessionId);
});

test("Race 5 & Late OTP: Last payment racing expiry / succeeding after cancel is automatically refunded", async () => {
  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await joinGroupCart(group.inviteCode, guest1);
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: guest1, menuItemId: itemBurgerId.toString(), quantity: 1 });
  await lockGroupCart(group.inviteCode, host);

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "split_bill",
  });
  const hostShare = started.shares.find((s) => s.participantUserId.toString() === host._id.toString())!;
  const g1Share = started.shares.find((s) => s.participantUserId.toString() === guest1._id.toString())!;

  // Host pays first
  await payShareFully(group.inviteCode, hostShare._id.toString(), host);

  // Guest1 initiates payment session & gets OTP BEFORE cancel
  const g1Sess = await initiateGroupSharePayment({
    inviteCode: group.inviteCode,
    shareId: g1Share._id.toString(),
    payer: guest1,
    method: "bkash",
    walletDetails: { walletNumber: "01712345678" },
  });
  const dbSess = await PaymentSession.findOne({ sessionId: g1Sess.sessionId });
  assert.ok(dbSess?.otpHash);
  const g1Otp = getSimulatedOtpOrFail(g1Sess.sessionId, "01712345678");

  // Host cancels group BEFORE Guest1 submits OTP -> Host's paid share is refunded
  await cancelGroupCart(group.inviteCode, host, "Changed our minds");

  // Guest1 submits OTP AFTER cancel -> payment provider processes, then group hook AUTOMATICALLY REFUNDS it!
  await paymentProvider.verifyOtp(g1Sess.sessionId, g1Otp);
  const exec = await paymentProvider.processPayment({ sessionId: g1Sess.sessionId, otp: g1Otp });
  const hook = await handleGroupSharePaymentSucceeded({
    groupCartId: dbSess.groupCartId!,
    groupShareId: dbSess.groupShareId!,
    payerUserId: guest1._id,
    paymentMethod: dbSess.method,
    transactionId: exec.transactionId,
    amount: exec.amount,
  });

  assert.equal(hook.refundedAutomatically, true);
  assert.equal(hook.order, null);

  // Verify BOTH transactions are refunded and NO order was created
  const txns = await PaymentTransaction.find({ groupCartId: group._id });
  assert.equal(txns.length, 2);
  for (const t of txns) {
    assert.equal(t.status, "refunded");
    assert.equal(t.refundedAmount, t.amount);
  }
  assert.equal(await Order.countDocuments({ groupCartId: group._id }), 0);

  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});

// ── 4. Crash-Simulation Tests Between Every Write + Recovery + Integrity Check ──

test("Crash 1 (Bidirectional Release): Crash AFTER all shares marked PAID, BEFORE Order created -> sweeper creates Order", async () => {
  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await joinGroupCart(group.inviteCode, guest1);
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: guest1, menuItemId: itemBurgerId.toString(), quantity: 1 });
  await lockGroupCart(group.inviteCode, host);

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "split_bill",
  });

  // Simulate both shares being paid and process CRASHING right before tryFinalizeGroupOrder runs
  for (const s of started.shares) {
    const sess = await initiateGroupSharePayment({
      inviteCode: group.inviteCode,
      shareId: s._id.toString(),
      payer: host,
      method: "bkash",
      walletDetails: { walletNumber: "01712345678" },
    });
    const dbSess = (await PaymentSession.findOne({ sessionId: sess.sessionId }))!;
    assert.ok(dbSess.otpHash);
    const otp = getSimulatedOtpOrFail(sess.sessionId, "01712345678");
    await paymentProvider.verifyOtp(sess.sessionId, otp);
    const exec = await paymentProvider.processPayment({ sessionId: sess.sessionId, otp });
    await GroupPaymentShare.updateOne(
      { _id: s._id },
      {
        $set: {
          status: GroupShareStatus.PAID,
          paidByUserId: host._id,
          paidByName: "Alice Host",
          paymentMethod: "bkash",
          transactionId: exec.transactionId,
          paidAt: new Date(),
        },
      },
    );
  }
  // Even if paymentDeadlineAt also passed during outage, all shares were already paid!
  await GroupCart.updateOne(
    { _id: group._id },
    { $set: { paymentDeadlineAt: new Date(Date.now() - 10_000) } },
  );

  assert.equal(await Order.countDocuments({ groupCartId: group._id }), 0);

  // Run recovery sweeper -> MUST create the Order (NOT refund!)
  await runGroupOrderSweep();

  const recoveredGroup = await GroupCart.findById(group._id);
  const orders = await Order.find({ groupCartId: group._id });
  assert.equal(recoveredGroup?.status, GroupCartStatus.PLACED);
  assert.equal(orders.length, 1);
  assert.equal(recoveredGroup?.orderId?.toString(), orders[0]._id.toString());

  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});

test("Crash 2 (Mid-Release): Crash AFTER Order created, BEFORE GroupCart flipped to PLACED -> sweeper reconciles without duplicate Order", async () => {
  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });
  await lockGroupCart(group.inviteCode, host);

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "host_pays",
  });
  const res = await payShareFully(group.inviteCode, started.shares[0]._id.toString(), host);
  const createdOrder = res.hook.order!;

  // Simulate crash right after Order.create by rolling GroupCart back to AWAITING_PAYMENT + clearing orderId & txn link
  await GroupCart.updateOne(
    { _id: group._id },
    {
      $set: { status: GroupCartStatus.AWAITING_PAYMENT, finalizingLockAt: new Date(Date.now() - 120_000) },
      $unset: { orderId: "", placedAt: "" },
    },
  );
  await PaymentTransaction.updateMany({ groupCartId: group._id }, { $unset: { orderId: "" } });

  // Run recovery sweeper -> MUST reconcile GroupCart to PLACED with the SAME Order (count === 1)
  await runGroupOrderSweep();

  const recovered = await GroupCart.findById(group._id);
  const orders = await Order.find({ groupCartId: group._id });
  assert.equal(recovered?.status, GroupCartStatus.PLACED);
  assert.equal(orders.length, 1);
  assert.equal(recovered?.orderId?.toString(), createdOrder._id.toString());

  const linkedTxns = await PaymentTransaction.find({ groupCartId: group._id });
  assert.equal(linkedTxns[0].orderId?.toString(), createdOrder._id.toString());

  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});

test("Crash 3 (Mid-Refund & Transient Failure Retry): Crash after GroupCart EXPIRED before refunds, and crash between PaymentTransaction refund & Share update", async () => {
  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await joinGroupCart(group.inviteCode, guest1);
  await joinGroupCart(group.inviteCode, guest2);
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: guest1, menuItemId: itemBurgerId.toString(), quantity: 1 });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: guest2, menuItemId: itemDrinkId.toString(), quantity: 1 });
  await lockGroupCart(group.inviteCode, host);

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "split_bill",
  });
  const hostShare = started.shares.find((s) => s.participantUserId.toString() === host._id.toString())!;
  const g1Share = started.shares.find((s) => s.participantUserId.toString() === guest1._id.toString())!;

  // Host & Guest1 pay; Guest2 never pays
  const pHost = await payShareFully(group.inviteCode, hostShare._id.toString(), host);
  await payShareFully(group.inviteCode, g1Share._id.toString(), guest1);

  // Simulate crash AFTER GroupCart flipped to EXPIRED, AND after host's PaymentTransaction was refunded
  // but BEFORE host's GroupPaymentShare was marked refunded and BEFORE guest1 was refunded!
  await GroupCart.updateOne(
    { _id: group._id },
    { $set: { status: GroupCartStatus.EXPIRED, expiredAt: new Date() } },
  );
  await paymentProvider.refund(pHost.exec.transactionId, fromPaisa(hostShare.totalPaisa), "Simulated partial crash refund");

  // Integrity check MUST fail right now because paid unrefunded shares exist on EXPIRED group!
  const beforeRecovery = await checkGroupOrderIntegrity();
  assert.equal(beforeRecovery.ok, false);
  assert.ok(
    beforeRecovery.violations.some((v) => v.code === "TERMINAL_GROUP_WITH_UNREFUNDED_PAYMENT"),
  );

  // Simulate transient paymentProvider.refund failure on first sweep, then success on second sweep
  const origRefund = paymentProvider.refund.bind(paymentProvider);
  let failOnce = true;
  paymentProvider.refund = async (txnId, amt, reason) => {
    if (failOnce) {
      failOnce = false;
      throw new Error("Simulated transient gateway error");
    }
    return origRefund(txnId, amt, reason);
  };

  try {
    await runGroupOrderSweep(); // retries host (already refunded -> idempotent no-op -> share marked refunded), fails guest1 once
    const midG1Share = await GroupPaymentShare.findById(g1Share._id);
    assert.equal(midG1Share?.status, GroupShareStatus.PAID);
    assert.equal(midG1Share?.refundAttempts, 1);

    await runGroupOrderSweep(); // second sweep succeeds for guest1!
  } finally {
    paymentProvider.refund = origRefund;
  }

  // Verify BOTH shares & BOTH PaymentTransactions are cleanly refunded (no double-refund)
  const finalShares = await GroupPaymentShare.find({ groupCartId: group._id });
  const finalTxns = await PaymentTransaction.find({ groupCartId: group._id });
  for (const t of finalTxns) {
    assert.equal(t.status, "refunded");
    assert.equal(t.refundedAmount, t.amount);
  }
  assert.equal(finalShares.filter((s) => s.status === GroupShareStatus.REFUNDED).length, 2);

  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});

test("Crash 4 (Orphaned Late PaymentTransaction): Crash after PaymentTransaction created on CANCELLED group before share update -> sweeper refunds", async () => {
  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });
  await lockGroupCart(group.inviteCode, host);

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "host_pays",
  });
  const share = started.shares[0];

  // Initiate & process payment at provider level, then simulate crash BEFORE handleGroupSharePaymentSucceeded runs
  const sess = await initiateGroupSharePayment({
    inviteCode: group.inviteCode,
    shareId: share._id.toString(),
    payer: host,
    method: "bkash",
    walletDetails: { walletNumber: "01712345678" },
  });
  const dbSess = (await PaymentSession.findOne({ sessionId: sess.sessionId }))!;
  assert.ok(dbSess.otpHash);
  const otp = getSimulatedOtpOrFail(sess.sessionId, "01712345678");
  await paymentProvider.verifyOtp(sess.sessionId, otp);
  await paymentProvider.processPayment({ sessionId: sess.sessionId, otp });

  // Group gets cancelled while share was still PROCESSING (no transactionId written to share!)
  await GroupCart.updateOne(
    { _id: group._id },
    { $set: { status: GroupCartStatus.CANCELLED, cancelReason: "Cancelled during crash", cancelledAt: new Date() } },
  );

  // Integrity check catches unrefunded PaymentTransaction on CANCELLED group
  const preReport = await checkGroupOrderIntegrity();
  assert.equal(preReport.ok, false);

  // Recovery sweeper discovers the PaymentTransaction and refunds it!
  await runGroupOrderSweep();

  const txns = await PaymentTransaction.find({ groupCartId: group._id });
  assert.equal(txns[0].status, "refunded");
  const finalShare = await GroupPaymentShare.findById(share._id);
  assert.equal(finalShare?.status, GroupShareStatus.REFUNDED);

  const postReport = await checkGroupOrderIntegrity();
  assert.equal(postReport.ok, true, JSON.stringify(postReport.violations));
});

test("Crash 5 (Availability Failure on Release): Item goes out of stock before final release -> cancels, refunds all paid shares, no Order", async () => {
  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await joinGroupCart(group.inviteCode, guest1);
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: guest1, menuItemId: itemBurgerId.toString(), quantity: 1 });
  await lockGroupCart(group.inviteCode, host);

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "split_bill",
  });
  const hostShare = started.shares.find((s) => s.participantUserId.toString() === host._id.toString())!;
  const g1Share = started.shares.find((s) => s.participantUserId.toString() === guest1._id.toString())!;

  await payShareFully(group.inviteCode, hostShare._id.toString(), host);

  // Burger goes out of stock while Guest1 is paying!
  await MenuItem.updateOne({ _id: itemBurgerId }, { $set: { stockStatus: "out_of_stock" } });

  const lastPay = await payShareFully(group.inviteCode, g1Share._id.toString(), guest1);
  assert.equal(lastPay.hook.order, null);
  assert.equal(lastPay.hook.refundedAutomatically, true);
  assert.match(lastPay.hook.refundReason || "", /out of stock/i);
  assert.equal(lastPay.hook.groupCart?.status, GroupCartStatus.CANCELLED);

  assert.equal(await Order.countDocuments({ groupCartId: group._id }), 0);
  const txns = await PaymentTransaction.find({ groupCartId: group._id });
  assert.equal(txns.length, 2);
  for (const t of txns) {
    assert.equal(t.status, "refunded");
  }

  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});

test("Deadline auto-lock (with items) and auto-expiry (empty) survive restart via sweeper", async () => {
  // 1. Group with items past deadline -> LOCKED by deadline
  const gWithItems = await createGroupCart({
    host,
    restaurantId: restaurantId.toString(),
    deadlineAt: new Date(Date.now() + 2000).toISOString(),
  });
  await addItemToGroupCart({
    inviteCode: gWithItems.inviteCode,
    user: host,
    menuItemId: itemDrinkId.toString(),
    quantity: 1,
  });

  // 2. Empty group past deadline -> EXPIRED
  const gEmpty = await createGroupCart({
    host,
    restaurantId: restaurantId.toString(),
    deadlineAt: new Date(Date.now() + 2000).toISOString(),
  });

  // Simulate time advancing past deadline (and server restarting)
  await GroupCart.updateMany(
    { _id: { $in: [gWithItems._id, gEmpty._id] } },
    { $set: { deadlineAt: new Date(Date.now() - 5000) } },
  );

  await runGroupOrderSweep();

  const locked = await GroupCart.findById(gWithItems._id);
  const expired = await GroupCart.findById(gEmpty._id);
  assert.equal(locked?.status, GroupCartStatus.LOCKED);
  assert.equal(locked?.lockedBy, "deadline");
  assert.equal(expired?.status, GroupCartStatus.EXPIRED);

  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});

test("Host Pays All (COD): places immediately without unpaid online shares and passes integrity check", async () => {
  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await joinGroupCart(group.inviteCode, guest1);
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: guest1, menuItemId: itemBurgerId.toString(), quantity: 1 });
  await lockGroupCart(group.inviteCode, host);

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "host_pays",
    hostPaymentMethod: "cash_on_delivery",
  });

  assert.equal(started.groupCart.status, GroupCartStatus.PLACED);
  assert.ok(started.order);
  assert.equal(started.order.paymentMethod, "cash_on_delivery");
  assert.equal(started.order.paymentStatus, PaymentStatus.PENDING);
  assert.equal(started.shares.length, 0);

  const hostView = await getGroupCartViewForUser(group.inviteCode, host);
  assert.equal(hostView.participantBreakdowns.length, 2);
  const sumPaisa = hostView.participantBreakdowns.reduce((s, b) => s + b.totalPaisa, 0);
  assert.equal(fromPaisa(sumPaisa), started.order.total);

  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});

test("Crash 2b (Post-PLACED): Crash AFTER GroupCart flipped to PLACED, BEFORE PaymentTransaction.orderId linked & Coupon consumed -> sweeper reconciles once", async () => {
  const coupon = await Coupon.create({
    code: "CRASH50",
    type: CouponType.FIXED,
    value: 50,
    minOrderAmount: 100,
    validFrom: new Date(Date.now() - 60_000),
    validTo: new Date(Date.now() + 86400_000),
    usageLimit: 5,
    perUserLimit: 1,
    isActive: true,
  });

  const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await addItemToGroupCart({ inviteCode: group.inviteCode, user: host, menuItemId: itemBiryaniId.toString(), quantity: 1 });
  await lockGroupCart(group.inviteCode, host);

  const started = await startGroupCheckout({
    inviteCode: group.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "host_pays",
    couponCode: "CRASH50",
  });
  const res = await payShareFully(group.inviteCode, started.shares[0]._id.toString(), host);
  const ord = res.hook.order!;

  // Simulate crash right after GroupCart -> PLACED by rolling back txn.orderId + coupon consumption
  await PaymentTransaction.updateMany({ groupCartId: group._id }, { $unset: { orderId: "" } });
  await Coupon.updateOne({ _id: coupon._id }, { $set: { usedCount: 0, usedBy: [] } });
  await GroupCart.updateOne({ _id: group._id }, { $set: { couponConsumed: false } });

  await runGroupOrderSweep();

  const linkedTxn = await PaymentTransaction.findOne({ groupCartId: group._id });
  const finalCoupon = await Coupon.findById(coupon._id);
  const finalGroup = await GroupCart.findById(group._id);
  assert.equal(linkedTxn?.orderId?.toString(), ord._id.toString());
  assert.equal(finalCoupon?.usedCount, 1);
  assert.equal(finalGroup?.couponConsumed, true);

  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});

// ── 5. Repeated Concurrent Final-Share-Payment vs. Expiry Sweep Stress Test ──

test("Concurrent stress (15x): final share payment racing expiry sweep always ends as either 1 PLACED order or EXPIRED with every paid share refunded", async () => {
  const ITERATIONS = 15;
  let placedOutcomes = 0;
  let expiredOutcomes = 0;

  for (let iter = 0; iter < ITERATIONS; iter++) {
    const group = await createGroupCart({ host, restaurantId: restaurantId.toString() });
    await joinGroupCart(group.inviteCode, guest1);
    await addItemToGroupCart({
      inviteCode: group.inviteCode,
      user: host,
      menuItemId: itemBiryaniId.toString(),
      quantity: 1,
    });
    await addItemToGroupCart({
      inviteCode: group.inviteCode,
      user: guest1,
      menuItemId: itemBurgerId.toString(),
      quantity: 1,
    });
    await lockGroupCart(group.inviteCode, host);

    const started = await startGroupCheckout({
      inviteCode: group.inviteCode,
      host,
      deliveryAddress: SYLHET_ADDR,
      paymentMode: "split_bill",
    });

    const hostShare = started.shares.find(
      (s) => s.participantUserId.toString() === host._id.toString(),
    )!;
    const guestShare = started.shares.find(
      (s) => s.participantUserId.toString() === guest1._id.toString(),
    )!;

    // Host completes payment first
    await payShareFully(group.inviteCode, hostShare._id.toString(), host);

    // Guest prepares payment session & completes OTP/provider execution right on the expiry boundary
    const guestSess = await initiateGroupSharePayment({
      inviteCode: group.inviteCode,
      shareId: guestShare._id.toString(),
      payer: guest1,
      method: "bkash",
      walletDetails: { walletNumber: "01712345678" },
    });
    const dbSess = (await PaymentSession.findOne({ sessionId: guestSess.sessionId }))!;
    assert.ok(dbSess.otpHash);
    const guestOtp = getSimulatedOtpOrFail(guestSess.sessionId, "01712345678");
    await paymentProvider.verifyOtp(guestSess.sessionId, guestOtp);
    const exec = await paymentProvider.processPayment({
      sessionId: guestSess.sessionId,
      otp: guestOtp,
    });

    // Alternate boundary timing across iterations (slightly past, exact, or right at deadline)
    // so both winner orders (payment wins vs. sweep wins) are genuinely exercised under contention.
    const offsetMs = iter % 3 === 0 ? -5 : iter % 3 === 1 ? 0 : 10;
    await GroupCart.updateOne(
      { _id: group._id },
      { $set: { paymentDeadlineAt: new Date(Date.now() + offsetMs) } },
    );

    const payPromise = handleGroupSharePaymentSucceeded({
      groupCartId: dbSess.groupCartId!,
      groupShareId: dbSess.groupShareId!,
      payerUserId: guest1._id,
      paymentMethod: dbSess.method,
      transactionId: exec.transactionId,
      amount: exec.amount,
    });
    const sweepPromise = runGroupOrderSweep();

    await Promise.all([payPromise, sweepPromise]);
    // Run one post-race recovery sweep to settle any trailing async refund/reconcile
    await runGroupOrderSweep();

    const finalGroup = (await GroupCart.findById(group._id))!;
    const finalOrders = await Order.find({ groupCartId: group._id });
    const finalShares = await GroupPaymentShare.find({ groupCartId: group._id });
    const finalTxns = await PaymentTransaction.find({ groupCartId: group._id });

    if (finalGroup.status === GroupCartStatus.PLACED) {
      placedOutcomes++;
      assert.equal(finalOrders.length, 1, `Iter ${iter}: PLACED must have exactly 1 Order`);
      for (const s of finalShares) {
        if (s.totalPaisa > 0) {
          assert.equal(s.status, GroupShareStatus.PAID, `Iter ${iter}: PLACED share must be PAID`);
        }
      }
      assert.equal(finalTxns.filter((t) => t.status === "success").length, 2);
    } else {
      expiredOutcomes++;
      assert.ok(
        finalGroup.status === GroupCartStatus.EXPIRED ||
          finalGroup.status === GroupCartStatus.CANCELLED,
        `Iter ${iter}: unexpected terminal status ${finalGroup.status}`,
      );
      assert.equal(finalOrders.length, 0, `Iter ${iter}: EXPIRED/CANCELLED must have 0 Orders`);
      for (const s of finalShares) {
        assert.notEqual(s.status, GroupShareStatus.PAID, `Iter ${iter}: no PAID unrefunded share allowed`);
      }
      for (const t of finalTxns) {
        assert.equal(t.status, "refunded", `Iter ${iter}: every txn must be refunded`);
        assert.equal(t.refundedAmount, t.amount);
      }
    }
  }

  assert.equal(placedOutcomes + expiredOutcomes, ITERATIONS);
  assert.ok(expiredOutcomes > 0, "Expected at least one expiry-won race outcome");

  const report = await checkGroupOrderIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  assert.equal(report.checkedGroups, ITERATIONS);
  assert.equal(report.checkedShares, ITERATIONS * 2);
  assert.equal(report.checkedOrders, placedOutcomes);
});

// ── 6. Negative-Proof Integrity Tests: Corrupt Each of the 7 Invariants ──

test("Integrity checker negative proofs: flags every single one of the 7 corrupted invariants", async () => {
  // Build a clean baseline with 1 PLACED Split-Bill group (2 shares, 1 order) + 1 OPEN group
  const placedGroup = await createGroupCart({ host, restaurantId: restaurantId.toString() });
  await joinGroupCart(placedGroup.inviteCode, guest1);
  await addItemToGroupCart({
    inviteCode: placedGroup.inviteCode,
    user: host,
    menuItemId: itemBiryaniId.toString(),
    quantity: 1,
  });
  await addItemToGroupCart({
    inviteCode: placedGroup.inviteCode,
    user: guest1,
    menuItemId: itemBurgerId.toString(),
    quantity: 1,
  });
  await lockGroupCart(placedGroup.inviteCode, host);
  const started = await startGroupCheckout({
    inviteCode: placedGroup.inviteCode,
    host,
    deliveryAddress: SYLHET_ADDR,
    paymentMode: "split_bill",
  });
  for (const s of started.shares) {
    await payShareFully(placedGroup.inviteCode, s._id.toString(), host);
  }
  const openGroup = await createGroupCart({ host, restaurantId: restaurantId.toString() });

  // Clean baseline verification & counts
  const cleanReport = await checkGroupOrderIntegrity();
  assert.equal(cleanReport.ok, true, JSON.stringify(cleanReport.violations));
  assert.equal(cleanReport.checkedGroups, 2);
  assert.equal(cleanReport.checkedShares, 2);
  assert.equal(cleanReport.checkedOrders, 1);

  const share0 = (await GroupPaymentShare.findOne({ groupCartId: placedGroup._id }))!;
  const placedOrder = (await Order.findOne({ groupCartId: placedGroup._id }))!;

  // Invariant 1: SHARES_SUM_MISMATCH
  const origTotalPaisa = share0.totalPaisa;
  await GroupPaymentShare.updateOne({ _id: share0._id }, { $set: { totalPaisa: origTotalPaisa + 1 } });
  let rep = await checkGroupOrderIntegrity();
  assert.ok(rep.violations.some((v) => v.code === "SHARES_SUM_MISMATCH"), "Expected SHARES_SUM_MISMATCH");
  await GroupPaymentShare.updateOne({ _id: share0._id }, { $set: { totalPaisa: origTotalPaisa } });

  // Invariant 2: PLACED_WITHOUT_EXACTLY_ONE_ORDER
  await GroupCart.updateOne({ _id: placedGroup._id }, { $unset: { orderId: "" } });
  rep = await checkGroupOrderIntegrity();
  assert.ok(
    rep.violations.some((v) => v.code === "PLACED_WITHOUT_EXACTLY_ONE_ORDER"),
    "Expected PLACED_WITHOUT_EXACTLY_ONE_ORDER",
  );
  await GroupCart.updateOne({ _id: placedGroup._id }, { $set: { orderId: placedOrder._id } });

  // Invariant 3: ORDER_RELEASED_WITH_UNPAID_SHARE
  await GroupPaymentShare.updateOne({ _id: share0._id }, { $set: { status: GroupShareStatus.UNPAID } });
  rep = await checkGroupOrderIntegrity();
  assert.ok(
    rep.violations.some((v) => v.code === "ORDER_RELEASED_WITH_UNPAID_SHARE"),
    "Expected ORDER_RELEASED_WITH_UNPAID_SHARE",
  );
  await GroupPaymentShare.updateOne({ _id: share0._id }, { $set: { status: GroupShareStatus.PAID } });

  // Invariant 4: TERMINAL_GROUP_WITH_UNREFUNDED_PAYMENT
  await GroupCart.updateOne({ _id: placedGroup._id }, { $set: { status: GroupCartStatus.EXPIRED } });
  rep = await checkGroupOrderIntegrity();
  assert.ok(
    rep.violations.some((v) => v.code === "TERMINAL_GROUP_WITH_UNREFUNDED_PAYMENT"),
    "Expected TERMINAL_GROUP_WITH_UNREFUNDED_PAYMENT",
  );
  await GroupCart.updateOne({ _id: placedGroup._id }, { $set: { status: GroupCartStatus.PLACED } });

  // Invariant 5: DUPLICATE_SHARE_PAYMENT (2 unrefunded successful transactions on one share)
  const dupTxn = await PaymentTransaction.create({
    transactionId: `TXN-DUP-${Date.now()}`,
    groupCartId: placedGroup._id,
    groupShareId: share0._id,
    payerId: host._id,
    payerRole: "customer",
    purpose: "group_order_payment",
    amount: fromPaisa(share0.totalPaisa),
    currency: "BDT",
    paymentMethod: "bkash",
    status: "success",
    gatewayRef: "GW-DUP",
  });
  rep = await checkGroupOrderIntegrity();
  assert.ok(rep.violations.some((v) => v.code === "DUPLICATE_SHARE_PAYMENT"), "Expected DUPLICATE_SHARE_PAYMENT");
  await PaymentTransaction.deleteOne({ _id: dupTxn._id });

  // Invariant 6: DUPLICATE_ACTIVE_INVITE_CODE (drop partial index briefly in test DB to insert corrupt duplicate, then restore)
  await GroupCart.collection.dropIndex("unique_active_invite_code");
  const dupGroup = await GroupCart.collection.insertOne({
    inviteCode: openGroup.inviteCode,
    hostId: host._id,
    restaurantId,
    restaurantName: "Sylhet Spice Kitchen",
    status: GroupCartStatus.OPEN,
    version: 1,
    maxParticipants: 12,
    paymentWindowSeconds: 900,
    participants: [],
    items: [],
    couponConsumed: false,
    couponReleased: false,
    campaignsConsumed: false,
    campaignsReleased: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  rep = await checkGroupOrderIntegrity();
  assert.ok(
    rep.violations.some((v) => v.code === "DUPLICATE_ACTIVE_INVITE_CODE"),
    "Expected DUPLICATE_ACTIVE_INVITE_CODE",
  );
  await GroupCart.collection.deleteOne({ _id: dupGroup.insertedId });
  await GroupCart.syncIndexes();

  // Invariant 7: ORPHANED_REFERENCE (share pointing to a non-existent GroupCart)
  const fakeGroupId = new Types.ObjectId();
  const orphanShare = await GroupPaymentShare.create({
    groupCartId: fakeGroupId,
    participantUserId: guest2._id,
    participantName: "Carol Guest",
    itemsSubtotalPaisa: 10000,
    discountPaisa: 0,
    taxPaisa: 500,
    deliveryFeePaisa: 1000,
    tipPaisa: 0,
    totalPaisa: 11500,
    status: GroupShareStatus.UNPAID,
  });
  rep = await checkGroupOrderIntegrity();
  assert.ok(rep.violations.some((v) => v.code === "ORPHANED_REFERENCE"), "Expected ORPHANED_REFERENCE");
  await GroupPaymentShare.deleteOne({ _id: orphanShare._id });

  // Final clean check back to 0 violations
  const finalClean = await checkGroupOrderIntegrity();
  assert.equal(finalClean.ok, true, JSON.stringify(finalClean.violations));
});
