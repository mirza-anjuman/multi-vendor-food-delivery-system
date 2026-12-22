/**
 * Backend <-> ML Service Communication, Circuit Breaker & Fallback Tests.
 *
 * Uses a dedicated local test database (`food-delivery-ml-test`) and a local
 * ephemeral HTTP stub server to verify X-ML-API-Key authentication, caching,
 * circuit-breaker tripping, and automatic fallback when ML is stopped.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import cookieParser from "cookie-parser";
import express from "express";
import mongoose, { Types } from "mongoose";
import "dotenv/config";

import { UserRole } from "../src/config/constants";
import MenuItem from "../src/models/MenuItem";
import Restaurant from "../src/models/Restaurant";
import User from "../src/models/User";
import recommendationRoutes from "../src/routes/recommendation.routes";
import { mlClient, MlCircuitBreaker } from "../src/services/ml/ml-client.service";
import {
  getCheckoutRecommendations,
  getForYouRecommendations,
  getHybridDishPairings,
} from "../src/services/ml/recommendation.service";

const TEST_MONGO_URI =
  process.env.TEST_ML_MONGODB_URI ||
  "mongodb://localhost:27017/food-delivery-ml-test";

function assertLocalTestDb(uri: string): void {
  if (!/^mongodb:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[a-zA-Z0-9_-]*test/i.test(uri)) {
    throw new Error(`Refusing to run ML tests against non-local/non-test URI: ${uri}`);
  }
}

let restaurantId: Types.ObjectId;
let burgerId: Types.ObjectId;
let friesId: Types.ObjectId;
let colaId: Types.ObjectId;
let stubServer: http.Server | null = null;
let stubPort = 0;
let stubCalls = 0;
let retrainCalls = 0;
let receivedApiKey: string | undefined;
let stubShouldFail = false;

const origUrl = process.env.ML_SERVICE_URL;
const origKey = process.env.ML_INTERNAL_API_KEY;
const origEnabled = process.env.ML_SERVICE_ENABLED;
const origTimeout = process.env.ML_SERVICE_TIMEOUT_MS;

before(async () => {
  assertLocalTestDb(TEST_MONGO_URI);
  await mongoose.connect(TEST_MONGO_URI);

  stubServer = http.createServer((req, res) => {
    stubCalls += 1;
    receivedApiKey = req.headers["x-ml-api-key"] as string | undefined;

    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", modelLoaded: true, modelVersion: "stub-v1" }));
      return;
    }

    if (receivedApiKey !== "test-ml-secret") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "Unauthorized" }));
      return;
    }

    if (stubShouldFail) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "Unavailable" }));
      return;
    }

    if (req.url === "/admin/retrain") {
      retrainCalls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "retrained", metadata: { model_version: "stub-v2" } }));
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        modelVersion: "stub-v1",
        personalized: true,
        recommendations: [
          {
            itemId: friesId.toString(),
            restaurantId: restaurantId.toString(),
            name: "Crispy French Fries",
            score: 0.91,
            matchReason: "Picked by Hybrid ML",
            isSameRestaurant: true,
          },
          {
            itemId: colaId.toString(),
            restaurantId: restaurantId.toString(),
            name: "Chilled Cola Drink",
            score: 0.85,
            matchReason: "Great drink pairing",
            isSameRestaurant: true,
          },
        ],
      }),
    );
  });

  await new Promise<void>((resolve) => {
    stubServer!.listen(0, "127.0.0.1", () => {
      const addr = stubServer!.address();
      stubPort = typeof addr === "object" && addr ? addr.port : 0;
      resolve();
    });
  });
});

after(async () => {
  process.env.ML_SERVICE_URL = origUrl;
  process.env.ML_INTERNAL_API_KEY = origKey;
  process.env.ML_SERVICE_ENABLED = origEnabled;
  process.env.ML_SERVICE_TIMEOUT_MS = origTimeout;
  mlClient.resetForTesting();

  if (stubServer) {
    await new Promise<void>((resolve) => stubServer!.close(() => resolve()));
  }
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  mlClient.resetForTesting();
  stubCalls = 0;
  retrainCalls = 0;
  receivedApiKey = undefined;
  stubShouldFail = false;

  process.env.ML_SERVICE_ENABLED = "true";
  process.env.ML_SERVICE_URL = `http://127.0.0.1:${stubPort}`;
  process.env.ML_INTERNAL_API_KEY = "test-ml-secret";
  process.env.ML_SERVICE_TIMEOUT_MS = "1000";

  const rest = await Restaurant.create({
    name: "ML Test Burger House",
    slug: `ml-test-burger-${Date.now()}`,
    description: "Test restaurant",
    address: {
      street: "Zindabazar",
      area: "Zindabazar",
      district: "Sylhet",
      coordinates: { lat: 24.8965, lng: 91.871 },
    },
    location: { type: "Point", coordinates: [91.871, 24.8965] },
    contactInfo: { phone: "+8801755555555", email: "ml@test.com" },
    images: { logo: "https://example.com/l.png", coverPhoto: "https://example.com/c.png" },
    isActive: true,
    approvalStatus: "approved",
  });
  restaurantId = rest._id;

  const [b, f, c] = await MenuItem.create([
    {
      restaurantId,
      name: "Classic Beef Burger",
      description: "Grilled burger",
      price: 280,
      isPopular: true,
      isAvailable: true,
      stockStatus: "available",
    },
    {
      restaurantId,
      name: "Crispy French Fries",
      description: "Crispy potato fries side",
      price: 110,
      isPopular: true,
      isAvailable: true,
      stockStatus: "available",
    },
    {
      restaurantId,
      name: "Chilled Cola Drink",
      description: "Cold beverage drink",
      price: 60,
      isPopular: false,
      isAvailable: true,
      stockStatus: "available",
    },
  ]);
  burgerId = b._id;
  friesId = f._id;
  colaId = c._id;
});

test("MlCircuitBreaker opens after 3 failures and resets on success", () => {
  const cb = new MlCircuitBreaker(3, 30_000);
  assert.equal(cb.canRequest(), true);
  cb.recordFailure();
  cb.recordFailure();
  assert.equal(cb.getStatus().state, "closed");
  cb.recordFailure();
  assert.equal(cb.getStatus().state, "open");
  assert.equal(cb.canRequest(), false);
  cb.reset();
  assert.equal(cb.getStatus().state, "closed");
  assert.equal(cb.canRequest(), true);
});

test("backend sends X-ML-API-Key, hydrates ML results, and caches repeat requests", async () => {
  const first = await getHybridDishPairings(burgerId.toString(), { userId: "user-1" });
  assert.equal(first.source, "ml");
  assert.equal(first.modelVersion, "stub-v1");
  assert.equal(first.personalized, true);
  assert.equal(receivedApiKey, "test-ml-secret");
  assert.equal(first.items.length, 2);
  assert.equal(stubCalls, 1);

  // Identical call hits TTL cache (no second HTTP call)
  const second = await getHybridDishPairings(burgerId.toString(), { userId: "user-1" });
  assert.equal(second.source, "ml");
  assert.equal(stubCalls, 1);
});

test("checkout and for-you recommendations work seamlessly via ML service", async () => {
  const checkout = await getCheckoutRecommendations({
    cartItemIds: [burgerId.toString()],
    restaurantIds: [restaurantId.toString()],
    userId: "user-1",
  });
  assert.equal(checkout.source, "ml");
  assert.equal(checkout.items.length, 2);
  assert.ok(checkout.items.every((i) => i.itemId !== burgerId.toString()));

  const forYou = await getForYouRecommendations({ userId: "user-1", limit: 4 });
  assert.equal(forYou.source, "ml");
  assert.equal(forYou.items.length, 2);
});

test("when ML service is stopped/unreachable, item pairings, checkout, and for-you fall back cleanly", async () => {
  // Point to a closed localhost port to simulate stopped ML service
  process.env.ML_SERVICE_URL = "http://127.0.0.1:1";
  process.env.ML_SERVICE_TIMEOUT_MS = "300";

  const pairings = await getHybridDishPairings(burgerId.toString());
  assert.equal(pairings.source, "fallback");
  assert.ok(pairings.items.length >= 1, "Fallback pairings must return items");
  assert.ok(pairings.items.every((i) => i.itemId !== burgerId.toString()));

  const checkout = await getCheckoutRecommendations({
    cartItemIds: [burgerId.toString()],
    restaurantIds: [restaurantId.toString()],
  });
  assert.equal(checkout.source, "fallback");
  assert.ok(checkout.items.length >= 1, "Fallback checkout recommendations must return items");
  assert.ok(checkout.items.every((i) => i.itemId !== burgerId.toString()));

  const forYou = await getForYouRecommendations({ limit: 4 });
  assert.equal(forYou.source, "fallback");
  assert.ok(forYou.items.length >= 1, "Fallback for-you recommendations must return items");

  // 3 failures tripped the circuit breaker
  assert.equal(mlClient.getCircuitBreakerStatus().state, "open");
});

test("wrong API key causes ML 401 and degrades cleanly to fallback", async () => {
  process.env.ML_INTERNAL_API_KEY = "wrong-secret";

  const checkout = await getCheckoutRecommendations({
    cartItemIds: [burgerId.toString()],
    restaurantIds: [restaurantId.toString()],
  });
  assert.equal(checkout.source, "fallback");
  assert.ok(checkout.items.length >= 1);
});

test("POST /api/recommendations/retrain strictly enforces admin-only RBAC (401 unauth, 403 non-admin, 200 admin)", async () => {
  const testApp = express();
  testApp.use(express.json());
  testApp.use(cookieParser());
  testApp.use("/api/recommendations", recommendationRoutes);

  const server = http.createServer(testApp);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const [customer, vendor, driver, admin] = await Promise.all([
      User.create({
        email: "cust.retrain@test.com",
        password: "Password@123",
        firstName: "Cust",
        lastName: "User",
        role: UserRole.CUSTOMER,
        isEmailVerified: true,
        isActive: true,
      }),
      User.create({
        email: "vend.retrain@test.com",
        password: "Password@123",
        firstName: "Vend",
        lastName: "User",
        role: UserRole.VENDOR,
        isEmailVerified: true,
        isActive: true,
      }),
      User.create({
        email: "drv.retrain@test.com",
        password: "Password@123",
        firstName: "Drv",
        lastName: "User",
        role: UserRole.DRIVER,
        isEmailVerified: true,
        isActive: true,
      }),
      User.create({
        email: "adm.retrain@test.com",
        password: "Password@123",
        firstName: "Adm",
        lastName: "User",
        role: UserRole.ADMIN,
        isEmailVerified: true,
        isActive: true,
      }),
    ]);

    // 1. Unauthenticated -> 401
    const unauthRes = await fetch(`${baseUrl}/api/recommendations/retrain`, { method: "POST" });
    assert.equal(unauthRes.status, 401);

    // 2. Customer, Vendor, Driver -> 403
    for (const nonAdmin of [customer, vendor, driver]) {
      const { accessToken } = nonAdmin.generateAuthToken();
      const forbiddenRes = await fetch(`${baseUrl}/api/recommendations/retrain`, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      assert.equal(
        forbiddenRes.status,
        403,
        `Role ${nonAdmin.role} must be rejected with 403 on /retrain`,
      );
    }
    assert.equal(retrainCalls, 0, "Non-admin callers must never reach ML /admin/retrain");

    // 3. Admin -> 200 and reaches ML /admin/retrain with X-ML-API-Key
    const { accessToken: adminToken } = admin.generateAuthToken();
    const okRes = await fetch(`${baseUrl}/api/recommendations/retrain`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(okRes.status, 200);
    const body = (await okRes.json()) as { success: boolean; data?: { status?: string } };
    assert.equal(body.success, true);
    assert.equal(body.data?.status, "retrained");
    assert.equal(retrainCalls, 1);
    assert.equal(receivedApiKey, "test-ml-secret");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
