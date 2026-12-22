/**
 * Phase 4 — Cross-Browser Playwright E2E Verification for SMS Simulator + Checkout Payment
 *
 * Proves the complete live flow using TWO separate browser contexts:
 *  - Context B (Mobile 390x844): Opens the SMS Simulator, verifies disclaimer & wrong-code
 *    rejection, connects with alternate phone format `8801712345678` + access code.
 *  - Context A (Desktop 1280x800): Logs into FoodRush, adds a dish to cart, checks out with
 *    bKash using local format `01712345678`, triggering a live OTP over Socket.IO.
 *  - Context B receives the OTP live (no page reload!) with lock-screen notification, sender,
 *    amount, expiry countdown, and Copy button.
 *  - Context A enters that OTP, completes payment, and verifies order is PAID.
 *
 * Uses an isolated ephemeral MongoDB database (`food-delivery-playwright-sms-e2e`) and
 * ephemeral ports (2099 / 5193 / 5195) so existing databases & dev servers are untouched.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const mongoose = require(path.resolve('backend/node_modules/mongoose'));
const bcrypt = require(path.resolve('backend/node_modules/bcryptjs'));

const BACKEND_PORT = 2099;
const FRONTEND_PORT = 5193;
const SIM_PORT = 5195;

const API_URL = `http://127.0.0.1:${BACKEND_PORT}`;
const APP_URL = `http://127.0.0.1:${FRONTEND_PORT}`;
const SIM_URL = `http://127.0.0.1:${SIM_PORT}`;
const ACCESS_CODE = 'e2e-sim-code-2026';
const TEST_DB_URI = 'mongodb://127.0.0.1:27017/food-delivery-playwright-sms-e2e';

const CUSTOMER_EMAIL = 'sms-e2e-customer@example.com';
const CUSTOMER_PASSWORD = 'Password123!';
const WALLET_LOCAL = '01712345678';
const WALLET_880 = '8801712345678';
const WALLET_CANONICAL = '+8801712345678';

async function waitForUrl(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function seedEphemeralDb() {
  await mongoose.connect(TEST_DB_URI);
  await mongoose.connection.dropDatabase();

  const db = mongoose.connection.db;
  const now = new Date();
  const passwordHash = await bcrypt.hash(CUSTOMER_PASSWORD, 10);

  const customerId = new mongoose.Types.ObjectId();
  const vendorId = new mongoose.Types.ObjectId();
  const restaurantId = new mongoose.Types.ObjectId();
  const itemId = new mongoose.Types.ObjectId();

  await db.collection('users').insertMany([
    {
      _id: customerId,
      email: CUSTOMER_EMAIL,
      password: passwordHash,
      role: 'customer',
      firstName: 'Sim',
      lastName: 'Customer',
      phoneNumber: WALLET_CANONICAL,
      isEmailVerified: true,
      isActive: true,
      isPhoneVerified: true,
      isSuspended: false,
      isBanned: false,
      onboardingCompleted: true,
      failedLoginAttempts: 0,
      refreshToken: [],
      addresses: [
        {
          _id: new mongoose.Types.ObjectId(),
          type: 'home',
          street: 'House 10, Road 5',
          area: 'Dhanmondi',
          district: 'Dhaka',
          coordinates: { latitude: 23.7465, longitude: 90.376 },
          isDefault: true,
        },
      ],
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: vendorId,
      email: 'sms-e2e-vendor@example.com',
      password: passwordHash,
      role: 'vendor',
      firstName: 'Sim',
      lastName: 'Vendor',
      phoneNumber: '+8801812345678',
      isEmailVerified: true,
      isActive: true,
      isPhoneVerified: true,
      isSuspended: false,
      isBanned: false,
      onboardingCompleted: true,
      failedLoginAttempts: 0,
      refreshToken: [],
      addresses: [],
      createdAt: now,
      updatedAt: now,
    },
  ]);

  await db.collection('customerprofiles').insertOne({
    userId: customerId,
    dietaryPreferences: [],
    favoriteRestaurants: [],
    paymentMethods: [],
    walletBalance: 0,
    appliedRefundIds: [],
    loyaltyPoints: 0,
    tier: 'bronze',
    totalOrders: 0,
    totalSpent: 0,
    averageOrderValue: 0,
    notifications: { email: true, sms: true, push: true, orderUpdates: true, promotions: false },
    createdAt: now,
    updatedAt: now,
  });

  const allDays = [
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'saturday',
    'sunday',
  ].map((day) => ({
    day,
    openTime: '00:00',
    closeTime: '23:59',
    isClosed: false,
  }));

  await db.collection('restaurants').insertOne({
    _id: restaurantId,
    vendorId,
    name: 'SMS Simulator Kitchen',
    slug: 'sms-simulator-kitchen',
    description: 'E2E test restaurant for SMS Simulator checkout verification.',
    cuisine: ['Bangladeshi'],
    address: {
      street: 'Road 7, Dhanmondi',
      area: 'Dhanmondi',
      district: 'Dhaka',
      coordinates: { latitude: 23.7501, longitude: 90.3782 },
    },
    location: { type: 'Point', coordinates: [90.3782, 23.7501] },
    contactInfo: { phone: '+8801812345678', email: 'sms-e2e-vendor@example.com' },
    operatingHours: allDays,
    status: 'approved',
    isActive: true,
    isOpen: true,
    deliveryFee: 40,
    minimumOrder: 50,
    estimatedDeliveryTime: 25,
    deliveryRadius: 15,
    rating: 4.8,
    totalReviews: 12,
    totalOrders: 50,
    createdAt: now,
    updatedAt: now,
  });

  await db.collection('menuitems').insertOne({
    _id: itemId,
    restaurantId,
    name: 'Kacchi Biryani Half',
    description: 'Traditional spiced basmati rice with tender mutton.',
    category: 'Main Course',
    price: 380,
    images: [],
    isAvailable: true,
    isVegetarian: false,
    isVegan: false,
    isGlutenFree: false,
    preparationTime: 20,
    rating: 4.9,
    totalOrders: 40,
    addons: [],
    variants: [],
    createdAt: now,
    updatedAt: now,
  });

  await db.collection('deliverysettings').insertOne({
    singletonKey: 'default',
    minFee: 25,
    includedKm: 2,
    includedDistanceFee: 30,
    perKmRate: 12,
    maxFee: 180,
    maxDeliveryDistanceKm: 25,
    detourFactor: 1.35,
    averageSpeedKmh: 20,
    createdAt: now,
    updatedAt: now,
  });

  return { customerId: customerId.toString(), restaurantId: restaurantId.toString(), itemId: itemId.toString() };
}

function spawnProc(name, command, args, cwd, envOverrides) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...envOverrides },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (chunk) => {
    const line = chunk.toString().trim();
    if (line && process.env.DEBUG_E2E) {
      console.error(`[${name}:err] ${line}`);
    }
  });
  return child;
}

async function run() {
  const children = [];
  let browser;

  try {
    console.log('1. Seeding isolated ephemeral E2E database...');
    const seeded = await seedEphemeralDb();

    console.log('2. Starting backend (2099), frontend (5193), and sms-simulator (5195)...');
    children.push(
      spawnProc('backend', 'node', ['dist/index.js'], path.resolve('backend'), {
        NODE_ENV: 'development',
        PORT: String(BACKEND_PORT),
        MONGODB_URI: TEST_DB_URI,
        JWT_ACCESS_SECRET: 'e2e-jwt-access-secret-key-min-32-chars-123456',
        JWT_REFRESH_SECRET: 'e2e-jwt-refresh-secret-key-min-32-chars-123456',
        FRONTEND_URL: APP_URL,
        SMS_SIMULATOR_URL: SIM_URL,
        CORS_ALLOWED_ORIGINS: `${APP_URL},${SIM_URL}`,
        SMS_SIMULATOR_ENABLED: 'true',
        SMS_SIMULATOR_ACCESS_CODE: ACCESS_CODE,
        PAYMENT_OTP_HMAC_SECRET: 'e2e-otp-hmac-secret-key-min-32-chars',
        EMAIL_MODE: 'sandbox',
        ML_SERVICE_ENABLED: 'false',
      }),
    );

    children.push(
      spawnProc(
        'frontend',
        'npx',
        ['vite', '--host', '127.0.0.1', '--port', String(FRONTEND_PORT), '--strictPort'],
        path.resolve('frontend'),
        {
          VITE_API_BASE_URL: API_URL,
        },
      ),
    );

    children.push(
      spawnProc(
        'sms-simulator',
        'npx',
        ['vite', '--host', '127.0.0.1', '--port', String(SIM_PORT), '--strictPort'],
        path.resolve('sms-simulator'),
        {
          VITE_API_BASE_URL: API_URL,
          SMS_SIMULATOR_PORT: String(SIM_PORT),
        },
      ),
    );

    await Promise.all([
      waitForUrl(`${API_URL}/health`),
      waitForUrl(APP_URL),
      waitForUrl(SIM_URL),
    ]);
    console.log('   All 3 servers ready.');

    browser = await chromium.launch({ headless: true });

    // ── Context B: SMS Simulator on mobile viewport (390x844) ──
    console.log('3. Opening SMS Simulator in Browser B (mobile 390x844)...');
    const simContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const simPage = await simContext.newPage();
    await simPage.goto(SIM_URL, { waitUntil: 'domcontentloaded' });

    const disclaimerText = await simPage.getByTestId('simulator-disclaimer').textContent();
    assert.ok(
      disclaimerText && disclaimerText.includes('Simulator: no real SMS is sent'),
      `Expected simulator disclaimer banner, got: ${disclaimerText}`,
    );

    // Verify wrong access code fails cleanly
    await simPage.getByTestId('phone-input').fill(WALLET_880);
    await simPage.getByTestId('access-code-input').fill('wrong-access-code');
    await simPage.getByTestId('connect-button').click();
    await simPage.getByTestId('simulator-error').waitFor({ state: 'visible', timeout: 8_000 });
    console.log('   PASS: Wrong access code rejected in UI.');

    // Connect with alternate format `8801712345678` + valid access code
    await simPage.getByTestId('access-code-input').fill(ACCESS_CODE);
    await simPage.getByTestId('connect-button').click();
    await simPage.getByTestId('active-phone').waitFor({ state: 'visible', timeout: 10_000 });
    const displayedPhone = (await simPage.getByTestId('active-phone').textContent())?.trim();
    assert.equal(displayedPhone, WALLET_CANONICAL, 'Expected phone normalized to +8801712345678');
    await simPage.getByText('Live', { exact: true }).waitFor({ state: 'visible', timeout: 10_000 });
    console.log(`   PASS: SMS Simulator connected live to ${displayedPhone} via Socket.IO.`);

    // ── Context A: Customer Checkout on Desktop (1280x800) ──
    console.log('4. Logging into FoodRush in Browser A (desktop 1280x800) & checking out with bKash...');
    const appContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const appPage = await appContext.newPage();

    await appPage.goto(`${APP_URL}/login`, { waitUntil: 'domcontentloaded' });
    await appPage.getByLabel(/Email or phone/i).fill(CUSTOMER_EMAIL);
    await appPage.getByLabel(/^Password/i).fill(CUSTOMER_PASSWORD);
    await appPage.getByRole('button', { name: /^Log in$/i }).click();
    await appPage.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15_000 });

    // Add item to server cart via authenticated browser context, then navigate to /checkout
    const cartResp = await appPage.evaluate(
      async ({ apiUrl, restaurantId, itemId }) => {
        const res = await fetch(`${apiUrl}/api/cart/add`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            restaurantId,
            restaurantName: 'SMS Simulator Kitchen',
            item: {
              menuItemId: itemId,
              name: 'Kacchi Biryani Half',
              price: 380,
              quantity: 1,
            },
          }),
        });
        return { ok: res.ok, status: res.status, body: await res.json() };
      },
      { apiUrl: API_URL, restaurantId: seeded.restaurantId, itemId: seeded.itemId },
    );
    assert.equal(cartResp.ok, true, `Failed to add item to cart: ${JSON.stringify(cartResp)}`);

    await appPage.goto(`${APP_URL}/checkout`, { waitUntil: 'networkidle' });

    // Step 1: Address -> Continue to Payment
    await appPage.getByRole('button', { name: /Continue/i }).click();

    // Step 2: Select bKash and enter local-format phone `01712345678` + PIN
    await appPage.getByRole('button', { name: /bKash/i }).first().click();
    await appPage.locator('#walletNumber').fill(WALLET_LOCAL);
    const pinInput = appPage.locator('#walletPin, input[placeholder*="PIN" i], input[type="password"]').first();
    if (await pinInput.isVisible().catch(() => false)) {
      await pinInput.fill('1234');
    }

    // Continue to Review & Place Order
    await appPage.getByRole('button', { name: /Continue|Review/i }).click();
    await appPage.getByRole('button', { name: /Place Order|Confirm/i }).click();

    // Wait for OTP verification modal to open
    await appPage.getByText(/Two-Factor Authentication/i).waitFor({ state: 'visible', timeout: 20_000 });
    console.log('   PASS: Checkout created order & opened OTP verification modal.');

    // ── Context B: Read Live OTP Arriving Over Socket.IO (No Reload!) ──
    console.log('5. Reading live OTP from SMS Simulator in Browser B...');
    await simPage.getByTestId('lockscreen-notification').waitFor({ state: 'visible', timeout: 15_000 });
    const otpLocator = simPage.getByTestId('sms-otp-code').first();
    await otpLocator.waitFor({ state: 'visible', timeout: 15_000 });
    const otp = (await otpLocator.textContent())?.trim() || '';
    assert.match(otp, /^\d{6}$/, `Expected 6-digit OTP in simulator, got: "${otp}"`);

    const countdownText = (await simPage.getByTestId('sms-expiry-countdown').first().textContent())?.trim();
    assert.ok(countdownText && countdownText.includes('Expires in'), `Expected live countdown, got: ${countdownText}`);

    // Click copy button to verify interactive button works
    await simPage.getByTestId('copy-otp-button').first().click();
    console.log(`   PASS: Received live OTP ${otp} over Socket.IO (${countdownText}).`);

    // ── Context A: Enter OTP & Complete Payment ──
    console.log('6. Entering OTP in Browser A and completing payment...');
    const otpInputs = appPage.locator('input[inputmode="numeric"][maxlength="1"]');
    assert.equal(await otpInputs.count(), 6, 'Expected 6 single-digit OTP input boxes');
    for (let i = 0; i < 6; i++) {
      await otpInputs.nth(i).fill(otp[i]);
    }

    const verifyRespPromise = appPage.waitForResponse(
      (res) => res.url().includes('/api/payments/session/verify-otp') && res.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await appPage.getByRole('button', { name: /Verify & Complete Payment/i }).click();
    const verifyResp = await verifyRespPromise;
    assert.equal(verifyResp.status(), 200, `Expected verify-otp 200, got ${verifyResp.status()}`);
    await appPage.getByText(/Payment Successful/i).first().waitFor({
      state: 'visible',
      timeout: 20_000,
    });

    // Verify in MongoDB that the order is PAID and NO PaymentSession holds plaintext `otp`
    const orders = await mongoose.connection.db.collection('orders').find({}).toArray();
    assert.equal(orders.length, 1, 'Expected 1 placed order');
    assert.equal(orders[0].paymentStatus, 'paid', `Expected paymentStatus=paid, got ${orders[0].paymentStatus}`);

    const sessions = await mongoose.connection.db.collection('paymentsessions').find({}).toArray();
    assert.ok(sessions.length >= 1, 'Expected at least 1 PaymentSession');
    for (const s of sessions) {
      assert.equal('otp' in s, false, 'Plaintext otp must NEVER be persisted in MongoDB');
    }

    console.log(
      `   PASS: Payment verified & order ${orders[0].orderNumber} marked PAID (zero plaintext OTPs in MongoDB)!`,
    );

    await simContext.close();
    await appContext.close();
  } finally {
    if (browser) await browser.close().catch(() => {});
    for (const child of children) {
      if (!child.killed) child.kill('SIGTERM');
    }
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    }
  }
}

run()
  .then(() => {
    console.log('\nSMS Simulator Playwright E2E: ALL CHECKS PASSED!');
    process.exit(0);
  })
  .catch((err) => {
    console.error('\nSMS Simulator Playwright E2E FAILED:', err);
    process.exit(1);
  });
