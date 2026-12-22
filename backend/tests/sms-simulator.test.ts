/**
 * SMS Simulator, Payment OTP Hashing & Routing Test Suite
 *
 * Tests:
 * 1. Bangladesh phone normalization (01XXXXXXXXX, 8801XXXXXXXXX, +8801XXXXXXXXX)
 * 2. Message TTL expiry & automatic pruning
 * 3. Disabled mode (SMS_SIMULATOR_ENABLED=false)
 * 4. Access code verification (wrong/missing -> 401, valid -> 200) + rate limiting (429)
 * 5. Zero plaintext OTP persisted in MongoDB PaymentSession (HMAC-SHA256 otpHash only)
 * 6. Approved routing rules including legacy saved wallet last4 match vs mismatch hint
 * 7. Auth & password-reset tokens never leak into the SMS simulator
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import mongoose from 'mongoose';
import 'dotenv/config';

import { PaymentMethodType, UserRole } from '../src/config/constants';
import CustomerProfile from '../src/models/CustomerProfile';
import PaymentSession from '../src/models/PaymentSession';
import User from '../src/models/User';
import { createSmsSimulatorRouter } from '../src/routes/sms-simulator.routes';
import { paymentProvider } from '../src/services/payment/payment.provider';
import {
  normalizeSimulatorPhone,
  smsSimulatorService,
} from '../src/services/sms-simulator/sms-simulator.service';

const TEST_MONGO_URI =
  process.env.TEST_SMS_SIM_MONGODB_URI ||
  'mongodb://localhost:27017/food-delivery-sms-sim-test';

function assertLocalTestDb(uri: string) {
  const parsed = new URL(uri);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname)) {
    throw new Error(`Refusing to run tests against non-local DB host: ${parsed.hostname}`);
  }
}

async function startTestServer(routerOpts?: { rateLimitMax?: number; rateLimitWindowMs?: number }) {
  const app = express();
  app.use('/api/sms-simulator', createSmsSimulatorRouter(routerOpts));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let savedEnabled: string | undefined;
let savedAccessCode: string | undefined;

before(async () => {
  savedEnabled = process.env.SMS_SIMULATOR_ENABLED;
  savedAccessCode = process.env.SMS_SIMULATOR_ACCESS_CODE;
  assertLocalTestDb(TEST_MONGO_URI);
  await mongoose.connect(TEST_MONGO_URI);
});

after(async () => {
  smsSimulatorService.clearAll();
  if (savedEnabled === undefined) delete process.env.SMS_SIMULATOR_ENABLED;
  else process.env.SMS_SIMULATOR_ENABLED = savedEnabled;
  if (savedAccessCode === undefined) delete process.env.SMS_SIMULATOR_ACCESS_CODE;
  else process.env.SMS_SIMULATOR_ACCESS_CODE = savedAccessCode;

  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  smsSimulatorService.clearAll();
  process.env.SMS_SIMULATOR_ENABLED = 'true';
  process.env.SMS_SIMULATOR_ACCESS_CODE = 'sim-secret-code-99';
  await Promise.all([
    User.deleteMany({}),
    CustomerProfile.deleteMany({}),
    PaymentSession.deleteMany({}),
  ]);
});

test('phone normalization matches 01XXXXXXXXX, 8801XXXXXXXXX, and +8801XXXXXXXXX identically', async () => {
  assert.equal(normalizeSimulatorPhone('01712345678'), '+8801712345678');
  assert.equal(normalizeSimulatorPhone('8801712345678'), '+8801712345678');
  assert.equal(normalizeSimulatorPhone('+8801712345678'), '+8801712345678');
  assert.equal(normalizeSimulatorPhone('01712-345-678'), '+8801712345678');
  assert.equal(normalizeSimulatorPhone('01212345678'), null); // invalid operator prefix 012
  assert.equal(normalizeSimulatorPhone('12345'), null);

  smsSimulatorService.pushPaymentOtp({
    phoneNumber: '01712345678',
    sender: 'bKash',
    text: 'bKash verification code: 654321 for FoodRush payment of ৳450.00.',
    otp: '654321',
    amount: 450,
    currency: 'BDT',
    method: 'bkash',
    sessionId: 'sess_norm_1',
    expiresAt: new Date(Date.now() + 180_000),
  });

  const m1 = smsSimulatorService.getMessagesForPhone('01712345678');
  const m2 = smsSimulatorService.getMessagesForPhone('8801712345678');
  const m3 = smsSimulatorService.getMessagesForPhone('+8801712345678');

  assert.equal(m1.length, 1);
  assert.equal(m2.length, 1);
  assert.equal(m3.length, 1);
  assert.equal(m1[0].otp, '654321');
  assert.equal(m2[0].id, m1[0].id);
  assert.equal(m3[0].id, m1[0].id);
  assert.equal(m1[0].phoneNumber, '+8801712345678');
});

test('messages expire cleanly at OTP TTL and are pruned from memory', async () => {
  const now = Date.now();
  smsSimulatorService.pushPaymentOtp({
    phoneNumber: '01811223344',
    sender: 'Nagad',
    text: 'Nagad OTP: 112233',
    otp: '112233',
    amount: 300,
    currency: 'BDT',
    method: 'nagad',
    sessionId: 'sess_ttl_1',
    expiresAt: new Date(now + 2_000),
  });

  // Active before TTL
  assert.equal(smsSimulatorService.getMessagesForPhone('01811223344', now + 500).length, 1);
  // Expired after TTL
  assert.equal(smsSimulatorService.getMessagesForPhone('01811223344', now + 3_000).length, 0);
});

test('HTTP API enforces disabled mode, access code, phone validation, and rate limits', async () => {
  const { baseUrl, close } = await startTestServer({ rateLimitMax: 4, rateLimitWindowMs: 60_000 });
  try {
    // 1. Disabled mode
    process.env.SMS_SIMULATOR_ENABLED = 'false';
    const pushedWhenDisabled = smsSimulatorService.pushPaymentOtp({
      phoneNumber: '01712345678',
      sender: 'bKash',
      text: 'OTP: 999999',
      otp: '999999',
      amount: 100,
      currency: 'BDT',
      method: 'bkash',
      sessionId: 'sess_disabled',
      expiresAt: new Date(Date.now() + 60_000),
    });
    assert.equal(pushedWhenDisabled, null);

    const statusDisabled = await fetch(`${baseUrl}/api/sms-simulator/status`);
    assert.equal(statusDisabled.status, 200);
    const statusBody = (await statusDisabled.json()) as { data: { enabled: boolean } };
    assert.equal(statusBody.data.enabled, false);

    const reqDisabled = await fetch(
      `${baseUrl}/api/sms-simulator/messages?phone=01712345678`,
      { headers: { 'X-Simulator-Access-Code': 'sim-secret-code-99' } },
    );
    assert.equal(reqDisabled.status, 403);

    // Re-enable for auth/lookup/rate-limit checks
    process.env.SMS_SIMULATOR_ENABLED = 'true';
    smsSimulatorService.pushPaymentOtp({
      phoneNumber: '01712345678',
      sender: 'bKash',
      text: 'bKash OTP: 778899',
      otp: '778899',
      amount: 550,
      currency: 'BDT',
      method: 'bkash',
      sessionId: 'sess_http_1',
      expiresAt: new Date(Date.now() + 180_000),
    });

    // 2. Wrong access code -> 401
    const wrongCode = await fetch(
      `${baseUrl}/api/sms-simulator/messages?phone=01712345678`,
      { headers: { 'X-Simulator-Access-Code': 'wrong-code' } },
    );
    assert.equal(wrongCode.status, 401);

    // 3. Invalid phone with valid access code -> 400
    const badPhone = await fetch(
      `${baseUrl}/api/sms-simulator/messages?phone=invalid-phone`,
      { headers: { 'X-Simulator-Access-Code': 'sim-secret-code-99' } },
    );
    assert.equal(badPhone.status, 400);

    // 4. Valid access code + 8801 format -> 200 with OTP
    const okRes = await fetch(
      `${baseUrl}/api/sms-simulator/messages?phone=8801712345678`,
      { headers: { 'X-Simulator-Access-Code': 'sim-secret-code-99' } },
    );
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      data: { phoneNumber: string; notice: string; messages: Array<{ otp: string }> };
    };
    assert.equal(okBody.data.phoneNumber, '+8801712345678');
    assert.equal(okBody.data.notice, 'Simulator: no real SMS is sent');
    assert.equal(okBody.data.messages[0].otp, '778899');

    // 5. Rate limit triggers 429 after 4 requests (requests above already consumed 4 hits!)
    const rateLimited = await fetch(
      `${baseUrl}/api/sms-simulator/messages?phone=01712345678`,
      { headers: { 'X-Simulator-Access-Code': 'sim-secret-code-99' } },
    );
    assert.equal(rateLimited.status, 429);
  } finally {
    await close();
  }
});

test('PaymentSession never stores plaintext OTP in MongoDB and verifies via HMAC-SHA256 hash', async () => {
  const user = await User.create({
    email: 'otp-hash-test@example.com',
    password: 'Password123!',
    firstName: 'Hash',
    lastName: 'Tester',
    role: UserRole.CUSTOMER,
    phoneNumber: '+8801711112222',
    isEmailVerified: true,
    isActive: true,
  });

  const res = await paymentProvider.createSession({
    userId: user._id,
    userRole: UserRole.CUSTOMER,
    purpose: 'wallet_topup',
    amount: 250,
    method: 'bkash',
    walletDetails: { walletNumber: '01911223344' },
  });

  // Inspect raw MongoDB document directly
  const rawDoc = await mongoose.connection
    .collection('paymentsessions')
    .findOne({ sessionId: res.sessionId });
  assert.ok(rawDoc, 'Session should exist in MongoDB');
  assert.equal('otp' in rawDoc, false, 'Plaintext otp field must NEVER exist in MongoDB');
  assert.ok(typeof rawDoc.otpHash === 'string' && rawDoc.otpHash.length === 64, 'Expected SHA-256 hex otpHash');

  // Read OTP from in-memory SMS simulator via +880 format
  const msgs = smsSimulatorService.getMessagesForPhone('+8801911223344');
  assert.equal(msgs.length, 1);
  const otp = msgs[0].otp;
  assert.match(otp, /^\d{6}$/);

  // Wrong OTP rejected
  await assert.rejects(
    () => paymentProvider.verifyOtp(res.sessionId, otp === '000000' ? '111111' : '000000'),
    /Incorrect OTP/,
  );

  // Correct OTP accepted and clears otpHash
  const verified = await paymentProvider.verifyOtp(res.sessionId, otp);
  assert.equal(verified.success, true);
  assert.equal(verified.status, 'processing');

  const afterDoc = await PaymentSession.findOne({ sessionId: res.sessionId });
  assert.equal(afterDoc?.otpHash, undefined, 'otpHash should be cleared once verified');
});

test('legacy saved wallet routes to account phone ONLY if last4 matches, else skips push with re-add hint', async () => {
  const user = await User.create({
    email: 'legacy-wallet@example.com',
    password: 'Password123!',
    firstName: 'Legacy',
    lastName: 'User',
    role: UserRole.CUSTOMER,
    phoneNumber: '+8801712345678', // last4 = 5678
    isEmailVerified: true,
    isActive: true,
  });

  const profile = await CustomerProfile.create({
    userId: user._id,
    paymentMethods: [
      {
        type: PaymentMethodType.WALLET,
        provider: 'BKASH',
        token: 'tok_legacy_match',
        last4: '5678', // matches account phone last4 -> allowed
        isDefault: true,
      },
      {
        type: PaymentMethodType.WALLET,
        provider: 'NAGAD',
        token: 'tok_legacy_mismatch',
        last4: '9999', // does NOT match account phone last4 -> skip simulator push & return hint
        isDefault: false,
      },
    ],
  });

  const matchingPmId = profile.paymentMethods[0]._id!.toString();
  const mismatchPmId = profile.paymentMethods[1]._id!.toString();

  // Case 1: Legacy saved wallet with matching last4 -> pushes to account phone
  const matchSession = await paymentProvider.createSession({
    userId: user._id,
    userRole: UserRole.CUSTOMER,
    purpose: 'wallet_topup',
    amount: 150,
    method: 'bkash',
    savedPaymentMethodId: matchingPmId,
  });
  assert.equal(matchSession.simulatorHint, undefined);
  const matchMsgs = smsSimulatorService.getMessagesForPhone('01712345678');
  assert.equal(matchMsgs.length, 1);
  assert.equal(matchMsgs[0].sessionId, matchSession.sessionId);

  // Case 2: Legacy saved wallet with mismatched last4 -> skips push and asks user to re-add wallet
  smsSimulatorService.clearAll();
  const mismatchSession = await paymentProvider.createSession({
    userId: user._id,
    userRole: UserRole.CUSTOMER,
    purpose: 'wallet_topup',
    amount: 200,
    method: 'nagad',
    savedPaymentMethodId: mismatchPmId,
  });
  assert.ok(
    mismatchSession.simulatorHint && mismatchSession.simulatorHint.toLowerCase().includes('re-add'),
    'Expected simulatorHint asking user to remove and re-add wallet',
  );
  assert.equal(
    smsSimulatorService.getMessagesForPhone('01712345678').length,
    0,
    'Must NOT push OTP to account phone when legacy wallet last4 does not match',
  );
});

test('auth verification and password-reset flows are strictly isolated from SMS simulator', async () => {
  const user = await User.create({
    email: 'auth-isolation@example.com',
    password: 'Password123!',
    firstName: 'Auth',
    lastName: 'Isolation',
    role: UserRole.CUSTOMER,
    phoneNumber: '+8801755667788',
    isEmailVerified: false,
    isActive: true,
  });

  user.generateEmailVerificationToken();
  user.generatePasswordResetToken();
  await user.save();

  assert.equal(smsSimulatorService.getMessagesForPhone('01755667788').length, 0);

  // Static guard: auth controller must never import or call smsSimulatorService
  const authControllerSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/controllers/auth.controller.ts'),
    'utf8',
  );
  assert.equal(
    /smsSimulatorService|sms-simulator/i.test(authControllerSrc),
    false,
    'auth.controller.ts must never expose auth or password-reset tokens to sms-simulator',
  );
});
