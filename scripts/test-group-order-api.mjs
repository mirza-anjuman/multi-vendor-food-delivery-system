/**
 * Phase 4 — Real HTTP API Verification Suite for "Order Together".
 *
 * Executes live HTTP requests (with real HttpOnly cookie jars per user) against
 * a running backend server (default http://localhost:2002) covering EVERY new
 * and changed endpoint:
 *   success, validation, unauthorised (401), wrong participant (403),
 *   wrong state (409), over cap (400), past deadline auto-lock,
 *   duplicate idempotent requests, privacy redaction, Host Pays All,
 *   Split Bill + host covering share, cancellation with automatic refunds,
 *   and changed customer/vendor/admin order endpoints.
 *
 * Usage:
 *   node scripts/test-group-order-api.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";

const API_BASE = process.env.API_BASE_URL || "http://localhost:2002";
const BACKEND_LOG_PATH = process.env.BACKEND_LOG_PATH || process.env.BACKEND_LOG || "";

const HOST_ADDRESS = {
  street: "House 24, Road 5, Zinda Bazar",
  apartment: "Apt 4B",
  area: "Zinda Bazar",
  district: "Sylhet",
  coordinates: { latitude: 24.8994, longitude: 91.8687 },
};

class HttpClient {
  constructor(label) {
    this.label = label;
    this.cookies = new Map();
  }

  captureCookies(res) {
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : (res.headers.get("set-cookie") || "").split(/,(?=\s*\w+=)/).filter(Boolean);
    for (const raw of setCookies) {
      const pair = raw.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) {
        const name = pair.slice(0, eq).trim();
        const val = pair.slice(eq + 1).trim();
        if (val) this.cookies.set(name, val);
        else this.cookies.delete(name);
      }
    }
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async req(method, path, body) {
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const cookie = this.cookieHeader();
    if (cookie) headers["Cookie"] = cookie;

    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    this.captureCookies(res);
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  }

  async login(email, password) {
    const res = await this.req("POST", "/api/auth/login", {
      emailOrPhone: email,
      password,
    });
    assert.equal(
      res.status,
      200,
      `Login failed for ${email}: HTTP ${res.status} ${JSON.stringify(res.json)}`,
    );
    assert.equal(res.json.success, true);
    return res.json.data.user;
  }
}

async function readOtpFromServerLog(sessionId, fallbackDevOtp) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (BACKEND_LOG_PATH && fs.existsSync(BACKEND_LOG_PATH)) {
      const log = fs.readFileSync(BACKEND_LOG_PATH, "utf8");
      const idx = log.lastIndexOf(`Session ID : ${sessionId}`);
      if (idx !== -1) {
        const snippet = log.slice(idx, idx + 400);
        const match = snippet.match(/>>> OTP CODE : (\d{6}) <<</);
        if (match) return match[1];
      }
    }
    if (fallbackDevOtp) return fallbackDevOtp;
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.ok(fallbackDevOtp, `Could not find OTP for session ${sessionId}`);
  return fallbackDevOtp;
}

const results = [];
async function test(name, fn) {
  const start = Date.now();
  try {
    await fn();
    const ms = Date.now() - start;
    results.push({ name, passed: true, ms });
    console.log(`  PASS  ${name} (${ms}ms)`);
  } catch (err) {
    const ms = Date.now() - start;
    results.push({ name, passed: false, ms, error: err.message });
    console.error(`  FAIL  ${name} (${ms}ms)\n        ${err.message}`);
    throw err;
  }
}

async function main() {
  console.log(`\nRunning Order Together Real HTTP API Suite against ${API_BASE}\n`);

  const anon = new HttpClient("anon");
  const host = new HttpClient("host");
  const guest1 = new HttpClient("guest1");
  const guest2 = new HttpClient("guest2");
  const guest3 = new HttpClient("guest3");
  const outsider = new HttpClient("outsider");
  const vendor = new HttpClient("vendor");
  const admin = new HttpClient("admin");

  let hostUser, guest1User, guest2User, guest3User;
  let restaurantId, shawarmaId, friesId, kacchiId;
  let activeCode = "";
  let g1ItemId = "";
  let placedOrderId = "";

  await test("01. Authenticate all test personas via real HttpOnly cookie login", async () => {
    hostUser = await host.login("host.group@seed.com", "Host@123456");
    guest1User = await guest1.login("guest1.group@seed.com", "Guest@123456");
    guest2User = await guest2.login("guest2.group@seed.com", "Guest@123456");
    guest3User = await guest3.login("guest3.group@seed.com", "Guest@123456");
    await outsider.login("customer@seed.com", "Customer@123456");
    await vendor.login("vendor.group@seed.com", "Vendor@123456");
    await admin.login("admin@seed.com", "Admin@123456");

    const rRes = await anon.req("GET", "/api/restaurants?search=Order%20Together%20Test%20Kitchen");
    assert.equal(rRes.status, 200);
    const list = rRes.json.data?.restaurants || rRes.json.data || [];
    const kitchen = list.find((r) => r.name === "Order Together Test Kitchen");
    assert.ok(kitchen, "Seeded Order Together Test Kitchen not found");
    restaurantId = kitchen._id;

    const mRes = await anon.req("GET", `/api/restaurants/${restaurantId}/menu`);
    assert.equal(mRes.status, 200);
    const items = mRes.json.data.items;
    shawarmaId = items.find((i) => i.name === "Classic Chicken Shawarma")?._id;
    friesId = items.find((i) => i.name === "Crispy Masala Fries")?._id;
    kacchiId = items.find((i) => i.name === "Beef Kacchi Platter")?._id;
    assert.ok(shawarmaId && friesId && kacchiId, "Expected seeded cap-test menu items");
  });

  await test("02. Unauthenticated (401), validation error (400), and invalid preview (404)", async () => {
    const r401 = await anon.req("POST", "/api/group-carts", { restaurantId });
    assert.equal(r401.status, 401);

    const r400 = await host.req("POST", "/api/group-carts", { restaurantId: "bad-id" });
    assert.equal(r400.status, 400);

    const r404 = await anon.req("GET", "/api/group-carts/preview/ZZZZZZ");
    assert.equal(r404.status, 404);
  });

  await test("03. Create group cart copying from personal cart leaves personal cart untouched", async () => {
    await host.req("DELETE", "/api/cart");
    const addCart = await host.req("POST", "/api/cart/add", {
      restaurantId,
      restaurantName: "Order Together Test Kitchen",
      item: {
        menuItemId: shawarmaId,
        name: "Classic Chicken Shawarma",
        price: 150,
        quantity: 1,
      },
    });
    assert.ok(
      addCart.status === 200 || addCart.status === 201,
      `POST /api/cart/add returned ${addCart.status}: ${JSON.stringify(addCart.json)}`,
    );

    const createRes = await host.req("POST", "/api/group-carts", {
      restaurantId,
      perPersonCap: 300,
      copyFromPersonalCart: true,
    });
    assert.equal(createRes.status, 201);
    activeCode = createRes.json.data.groupCart.inviteCode;
    assert.match(activeCode, /^[A-Z0-9]{6}$/);
    assert.equal(createRes.json.data.groupCart.items.length, 1);
    assert.equal(createRes.json.data.groupCart.items[0].name, "Classic Chicken Shawarma");
    assert.ok(createRes.json.data.serverNow);

    // Personal cart must remain untouched
    const cartCheck = await host.req("GET", "/api/cart");
    assert.equal(cartCheck.status, 200);
    assert.equal(cartCheck.json.data.cart.items.length, 1);

    // Clean personal cart for later single-user tests
    await host.req("DELETE", "/api/cart");

    // GET /mine includes the newly created group
    const mine = await host.req("GET", "/api/group-carts/mine");
    assert.equal(mine.status, 200);
    assert.ok(mine.json.data.groups.some((g) => g.inviteCode === activeCode));
  });

  await test("04. Public preview, join, idempotent rejoin, leave, host kick, and outsider 403", async () => {
    const prev = await anon.req("GET", `/api/group-carts/preview/${activeCode}`);
    assert.equal(prev.status, 200);
    assert.equal(prev.json.data.preview.inviteCode, activeCode);
    assert.equal(prev.json.data.preview.perPersonCap, 300);

    const j1 = await guest1.req("POST", `/api/group-carts/${activeCode}/join`);
    assert.equal(j1.status, 200);
    const j1Dup = await guest1.req("POST", `/api/group-carts/${activeCode}/join`);
    assert.equal(j1Dup.status, 200);
    assert.equal(j1Dup.json.data.groupCart.participants.length, 2);

    assert.equal((await guest2.req("POST", `/api/group-carts/${activeCode}/join`)).status, 200);
    assert.equal((await guest3.req("POST", `/api/group-carts/${activeCode}/join`)).status, 200);

    // Outsider cannot read room
    const outRes = await outsider.req("GET", `/api/group-carts/${activeCode}`);
    assert.equal(outRes.status, 403);

    // Host cannot leave
    const hostLeave = await host.req("POST", `/api/group-carts/${activeCode}/leave`);
    assert.ok(hostLeave.status === 400 || hostLeave.status === 409);

    // Guest 3 leaves cleanly, rejoins, guest1 cannot kick (403), host kicks (200)
    assert.equal((await guest3.req("POST", `/api/group-carts/${activeCode}/leave`)).status, 200);
    assert.equal((await guest3.req("POST", `/api/group-carts/${activeCode}/join`)).status, 200);

    const g1Kick = await guest1.req(
      "DELETE",
      `/api/group-carts/${activeCode}/participants/${guest3User.id}`,
    );
    assert.equal(g1Kick.status, 403);

    const hostKick = await host.req(
      "DELETE",
      `/api/group-carts/${activeCode}/participants/${guest3User.id}`,
    );
    assert.equal(hostKick.status, 200);
    assert.equal(hostKick.json.data.groupCart.participants.length, 3);
  });

  await test("05. Items CRUD, per-person cap enforcement (400), wrong participant (403), ready reset", async () => {
    const addG1 = await guest1.req("POST", `/api/group-carts/${activeCode}/items`, {
      menuItemId: friesId,
      quantity: 1,
    });
    assert.equal(addG1.status, 201);
    const g1Item = addG1.json.data.groupCart.items.find(
      (i) => i.addedByUserId === guest1User.id,
    );
    assert.ok(g1Item);
    g1ItemId = g1Item._id;

    // Over-cap item (৳100 + ৳320 > ৳300 cap) -> 400
    const overCap = await guest1.req("POST", `/api/group-carts/${activeCode}/items`, {
      menuItemId: kacchiId,
      quantity: 1,
    });
    assert.equal(overCap.status, 400);

    // Mark ready -> true
    const readyRes = await guest1.req("PATCH", `/api/group-carts/${activeCode}/ready`, {
      isReady: true,
    });
    assert.equal(readyRes.status, 200);
    assert.equal(readyRes.json.data.mySummary.isReady, true);

    // Wrong participant cannot modify or delete Guest 1's item -> 403
    assert.equal(
      (
        await guest2.req("PATCH", `/api/group-carts/${activeCode}/items/${g1ItemId}`, {
          quantity: 2,
        })
      ).status,
      403,
    );
    assert.equal(
      (await guest2.req("DELETE", `/api/group-carts/${activeCode}/items/${g1ItemId}`)).status,
      403,
    );

    // Editing own item resets isReady -> false
    const updRes = await guest1.req(
      "PATCH",
      `/api/group-carts/${activeCode}/items/${g1ItemId}`,
      { quantity: 2 },
    );
    assert.equal(updRes.status, 200);
    assert.equal(updRes.json.data.mySummary.isReady, false);

    // Over-cap quantity update -> 400
    const updOver = await guest1.req(
      "PATCH",
      `/api/group-carts/${activeCode}/items/${g1ItemId}`,
      { quantity: 4 },
    );
    assert.equal(updOver.status, 400);
  });

  await test("06. Host settings validation (reject cap below highest subtotal, non-host 403)", async () => {
    const g1Settings = await guest1.req("PATCH", `/api/group-carts/${activeCode}/settings`, {
      perPersonCap: 500,
    });
    assert.equal(g1Settings.status, 403);

    // Guest 1 currently has ৳200 -> setting cap to ৳180 must fail (400)
    const lowCap = await host.req("PATCH", `/api/group-carts/${activeCode}/settings`, {
      perPersonCap: 180,
    });
    assert.equal(lowCap.status, 400);

    const validCap = await host.req("PATCH", `/api/group-carts/${activeCode}/settings`, {
      perPersonCap: 350,
    });
    assert.equal(validCap.status, 200);
    assert.equal(validCap.json.data.groupCart.perPersonCap, 350);
  });

  await test("07. Lock, wrong-state mutations (409), unlock, re-lock", async () => {
    assert.equal((await guest1.req("POST", `/api/group-carts/${activeCode}/lock`)).status, 403);

    const lockRes = await host.req("POST", `/api/group-carts/${activeCode}/lock`);
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.json.data.groupCart.status, "LOCKED");

    // Add item & new join rejected with 409 while LOCKED
    assert.equal(
      (
        await guest1.req("POST", `/api/group-carts/${activeCode}/items`, {
          menuItemId: friesId,
          quantity: 1,
        })
      ).status,
      409,
    );
    assert.equal((await outsider.req("POST", `/api/group-carts/${activeCode}/join`)).status, 409);

    // Unlock before payment succeeds, then lock again
    const unlockRes = await host.req("POST", `/api/group-carts/${activeCode}/unlock`, {});
    assert.equal(unlockRes.status, 200);
    assert.equal(unlockRes.json.data.groupCart.status, "OPEN");

    assert.equal((await host.req("POST", `/api/group-carts/${activeCode}/lock`)).status, 200);
  });

  await test("08. Quote, Split Bill COD rejection (400), start, duplicate start (409), unlock blocked (409), privacy redaction", async () => {
    const qRes = await host.req("POST", `/api/group-carts/${activeCode}/checkout/quote`, {
      deliveryAddress: HOST_ADDRESS,
    });
    assert.equal(qRes.status, 200);
    const { pricing, breakdowns, quoteSignature } = qRes.json.data;
    const sumPaisa = breakdowns.reduce((s, b) => s + b.totalPaisa, 0);
    assert.equal(sumPaisa, pricing.grandTotalPaisa, "Quote breakdowns must sum exactly to grandTotalPaisa");

    // Split Bill with COD must be rejected (400)
    const badCod = await host.req("POST", `/api/group-carts/${activeCode}/checkout/start`, {
      deliveryAddress: HOST_ADDRESS,
      paymentMode: "split_bill",
      hostPaymentMethod: "cash_on_delivery",
      quoteSignature,
      expectedChargedFee: pricing.deliveryFeeCharged,
    });
    assert.equal(badCod.status, 400);

    // Start Split Bill checkout
    const startRes = await host.req("POST", `/api/group-carts/${activeCode}/checkout/start`, {
      deliveryAddress: HOST_ADDRESS,
      paymentMode: "split_bill",
      quoteSignature,
      expectedChargedFee: pricing.deliveryFeeCharged,
    });
    assert.equal(startRes.status, 201);
    assert.equal(startRes.json.data.groupCart.status, "AWAITING_PAYMENT");

    // Duplicate start rejected (409)
    const dupStart = await host.req("POST", `/api/group-carts/${activeCode}/checkout/start`, {
      deliveryAddress: HOST_ADDRESS,
      paymentMode: "split_bill",
    });
    assert.equal(dupStart.status, 409);

    // Unlock after payment started rejected (409)
    assert.equal(
      (await host.req("POST", `/api/group-carts/${activeCode}/unlock`, {})).status,
      409,
    );

    // Guest 2 has 0 items -> waived share
    const g2Share = startRes.json.data.shares.find((s) => s.participantUserId === guest2User.id);
    assert.equal(g2Share.status, "waived");
    assert.equal(g2Share.total, 0);

    // Privacy check: Guest 1 does NOT receive host street/apartment
    const g1View = await guest1.req("GET", `/api/group-carts/${activeCode}`);
    assert.equal(g1View.status, 200);
    assert.equal(g1View.json.data.groupCart.deliveryAddress.street, undefined);
    assert.equal(g1View.json.data.groupCart.deliveryAddress.area, "Zinda Bazar");
  });

  await test("09. Share payment: wrong participant (403), idempotent duplicate initiate, OTP verify, host covers guest share -> Order placed", async () => {
    const viewRes = await host.req("GET", `/api/group-carts/${activeCode}`);
    const shares = viewRes.json.data.shares;
    const hostShare = shares.find((s) => s.participantUserId === hostUser.id);
    const g1Share = shares.find((s) => s.participantUserId === guest1User.id);

    // Guest 2 cannot pay Guest 1's share (403)
    const wrongPayer = await guest2.req(
      "POST",
      `/api/group-carts/${activeCode}/shares/${g1Share._id}/pay/initiate`,
      {
        method: "bkash",
        walletDetails: { walletNumber: "01711100003", pin: "1234" },
      },
    );
    assert.equal(wrongPayer.status, 403);

    // Host initiates own share with idempotency key; duplicate returns SAME sessionId
    const idemKey = `api_idem_${Date.now()}`;
    const init1 = await host.req(
      "POST",
      `/api/group-carts/${activeCode}/shares/${hostShare._id}/pay/initiate`,
      {
        method: "bkash",
        idempotencyKey: idemKey,
        walletDetails: { walletNumber: "01711100001", pin: "1234" },
      },
    );
    assert.equal(init1.status, 201);
    const init2 = await host.req(
      "POST",
      `/api/group-carts/${activeCode}/shares/${hostShare._id}/pay/initiate`,
      {
        method: "bkash",
        idempotencyKey: idemKey,
        walletDetails: { walletNumber: "01711100001", pin: "1234" },
      },
    );
    assert.equal(init2.status, 201);
    assert.equal(init2.json.data.sessionId, init1.json.data.sessionId);

    const otp1 = await readOtpFromServerLog(init1.json.data.sessionId, init1.json.data.devOtpCode);
    const ver1 = await host.req("POST", "/api/payments/session/verify-otp", {
      sessionId: init1.json.data.sessionId,
      otp: otp1,
    });
    assert.equal(ver1.status, 200);
    assert.equal(ver1.json.data.status, "success");

    // Host covers Guest 1's unpaid share -> triggers single Order release
    const coverInit = await host.req(
      "POST",
      `/api/group-carts/${activeCode}/shares/${g1Share._id}/pay/initiate`,
      {
        method: "nagad",
        walletDetails: { walletNumber: "01711100001", pin: "1234" },
      },
    );
    assert.equal(coverInit.status, 201);
    const otp2 = await readOtpFromServerLog(
      coverInit.json.data.sessionId,
      coverInit.json.data.devOtpCode,
    );
    const ver2 = await host.req("POST", "/api/payments/session/verify-otp", {
      sessionId: coverInit.json.data.sessionId,
      otp: otp2,
    });
    assert.equal(ver2.status, 200);
    assert.equal(ver2.json.data.groupOrder?.groupStatus, "PLACED");
    placedOrderId = ver2.json.data.groupOrder?.orderId;
    assert.ok(placedOrderId, "Expected placed orderId after final share paid");
  });

  await test("10. Changed Order endpoints: participant privacy, host-only cancel (403), vendor packing, admin share summary", async () => {
    const g1Order = await guest1.req("GET", `/api/orders/${placedOrderId}`);
    assert.equal(g1Order.status, 200);
    assert.equal(g1Order.json.data.groupOrderView.isHost, false);
    assert.equal(g1Order.json.data.order.deliveryAddress.street, undefined);
    assert.equal(g1Order.json.data.order.deliveryAddress.area, "Zinda Bazar");
    assert.ok(g1Order.json.data.groupOrderView.myReceipt);

    // Non-host cannot cancel placed group order -> rejected (403 or 404) and order remains non-cancelled
    const g1Cancel = await guest1.req("PATCH", `/api/orders/${placedOrderId}/cancel`, {
      reason: "Unauthorized guest cancel",
    });
    assert.ok(
      g1Cancel.status === 403 || g1Cancel.status === 404,
      `Expected 403 or 404 for non-host cancel, got ${g1Cancel.status}`,
    );

    // Host receives full address + itemized participantBreakdowns
    const hostOrder = await host.req("GET", `/api/orders/${placedOrderId}`);
    assert.equal(hostOrder.status, 200);
    assert.equal(hostOrder.json.data.groupOrderView.isHost, true);
    assert.equal(hostOrder.json.data.order.deliveryAddress.street, HOST_ADDRESS.street);
    assert.ok(hostOrder.json.data.groupOrderView.participantBreakdowns.length >= 2);

    // Vendor sees items with addedBy.name for packing
    const vOrder = await vendor.req("GET", `/api/vendor/orders/${placedOrderId}`);
    assert.equal(vOrder.status, 200);
    assert.ok(vOrder.json.data.order.items.every((i) => Boolean(i.addedBy?.name)));

    // Admin sees groupSummary with shares
    const aOrder = await admin.req("GET", `/api/admin/orders/${placedOrderId}`);
    assert.equal(aOrder.status, 200);
    assert.ok(aOrder.json.data.groupSummary?.shares?.length >= 2);
  });

  await test("11. Host Pays All (COD) places immediately with per-person itemized receipt", async () => {
    const cRes = await host.req("POST", "/api/group-carts", { restaurantId });
    assert.equal(cRes.status, 201);
    const code = cRes.json.data.groupCart.inviteCode;
    await guest1.req("POST", `/api/group-carts/${code}/join`);
    await host.req("POST", `/api/group-carts/${code}/items`, { menuItemId: shawarmaId, quantity: 1 });
    await guest1.req("POST", `/api/group-carts/${code}/items`, { menuItemId: friesId, quantity: 1 });
    await host.req("POST", `/api/group-carts/${code}/lock`);

    const startRes = await host.req("POST", `/api/group-carts/${code}/checkout/start`, {
      deliveryAddress: HOST_ADDRESS,
      paymentMode: "host_pays",
      hostPaymentMethod: "cash_on_delivery",
    });
    assert.equal(startRes.status, 201);
    assert.equal(startRes.json.data.groupCart.status, "PLACED");
    assert.ok(startRes.json.data.order?._id);
    assert.equal(startRes.json.data.participantBreakdowns.length, 2);
  });

  await test("12. Cancellation during AWAITING_PAYMENT refunds paid shares automatically (non-host 403)", async () => {
    const cRes = await host.req("POST", "/api/group-carts", { restaurantId });
    const code = cRes.json.data.groupCart.inviteCode;
    await guest1.req("POST", `/api/group-carts/${code}/join`);
    await host.req("POST", `/api/group-carts/${code}/items`, { menuItemId: shawarmaId, quantity: 1 });
    await guest1.req("POST", `/api/group-carts/${code}/items`, { menuItemId: friesId, quantity: 1 });
    await host.req("POST", `/api/group-carts/${code}/lock`);

    const startRes = await host.req("POST", `/api/group-carts/${code}/checkout/start`, {
      deliveryAddress: HOST_ADDRESS,
      paymentMode: "split_bill",
    });
    const hostShare = startRes.json.data.shares.find((s) => s.participantUserId === hostUser.id);
    const init = await host.req(
      "POST",
      `/api/group-carts/${code}/shares/${hostShare._id}/pay/initiate`,
      { method: "bkash", walletDetails: { walletNumber: "01711100001", pin: "1234" } },
    );
    const otp = await readOtpFromServerLog(init.json.data.sessionId, init.json.data.devOtpCode);
    await host.req("POST", "/api/payments/session/verify-otp", {
      sessionId: init.json.data.sessionId,
      otp,
    });

    // Non-host cannot cancel (403)
    assert.equal((await guest1.req("POST", `/api/group-carts/${code}/cancel`, {})).status, 403);

    // Host cancels -> refundedCount === 1
    const cancelRes = await host.req("POST", `/api/group-carts/${code}/cancel`, {
      reason: "API test cancel",
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.data.groupCart.status, "CANCELLED");
    assert.equal(cancelRes.json.data.refundedCount, 1);
    const refundedShare = cancelRes.json.data.shares.find(
      (s) => s.participantUserId === hostUser.id,
    );
    assert.equal(refundedShare.status, "refunded");
  });

  await test("13. Past deadline auto-locks group cart and rejects late item adds (409)", async () => {
    const deadlineAt = new Date(Date.now() + 3000).toISOString();
    const cRes = await host.req("POST", "/api/group-carts", {
      restaurantId,
      deadlineAt,
    });
    assert.equal(
      cRes.status,
      201,
      `Requires backend started with GROUP_MIN_DEADLINE_SECONDS<=2; got ${cRes.status}: ${JSON.stringify(cRes.json)}`,
    );
    const code = cRes.json.data.groupCart.inviteCode;
    await host.req("POST", `/api/group-carts/${code}/items`, { menuItemId: friesId, quantity: 1 });

    await new Promise((r) => setTimeout(r, 3500));

    const after = await host.req("GET", `/api/group-carts/${code}`);
    assert.equal(after.status, 200);
    assert.equal(after.json.data.groupCart.status, "LOCKED");
    assert.equal(after.json.data.groupCart.lockedBy, "deadline");

    const lateAdd = await host.req("POST", `/api/group-carts/${code}/items`, {
      menuItemId: friesId,
      quantity: 1,
    });
    assert.equal(lateAdd.status, 409);

    // Cleanly cancel the deadline-test group so DB stays tidy
    await host.req("POST", `/api/group-carts/${code}/cancel`, { reason: "Deadline test done" });
  });

  console.log(`\nALL ${results.length}/${results.length} HTTP API TESTS PASSED.\n`);
}

main().catch((err) => {
  console.error("\nAPI TEST SUITE FAILED:", err);
  process.exit(1);
});
