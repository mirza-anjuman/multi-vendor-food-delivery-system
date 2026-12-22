/**
 * Nutrition Service & Citable Dataset Tests (Phase 2).
 *
 * Verifies:
 * - Zero OpenRouter / external LLM dependencies in nutrition.service.ts
 * - Every dataset entry carries a non-empty citable source & documented portion assumption
 * - Tier 1 official vendor values take precedence over dataset estimates
 * - Tier 2 citable dataset returns estimates with portion assumptions and citations
 * - Low-confidence / unlisted dishes return `source: "unavailable"` (never invented)
 * - Customer meal-history nutrition summary transparently reports covered vs unavailable items
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import mongoose, { Types } from "mongoose";
import "dotenv/config";

import { UserRole } from "../src/config/constants";
import MenuItem from "../src/models/MenuItem";
import Order, { OrderStatus, PaymentStatus } from "../src/models/Order";
import Restaurant from "../src/models/Restaurant";
import User from "../src/models/User";
import {
  CITABLE_NUTRITION_DATASET,
  matchNutritionDataset,
} from "../src/services/nutrition/nutrition-dataset";
import {
  getCustomerNutritionSummary,
  getNutritionForItem,
} from "../src/services/nutrition/nutrition.service";

const TEST_MONGO_URI =
  process.env.TEST_NUTRITION_MONGODB_URI ||
  "mongodb://localhost:27017/food-delivery-nutrition-test";

function assertLocalTestDb(uri: string): void {
  if (!/^mongodb:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[a-zA-Z0-9_-]*test/i.test(uri)) {
    throw new Error(`Refusing to run nutrition tests against non-local/non-test URI: ${uri}`);
  }
}

let customerId: Types.ObjectId;
let restaurantId: Types.ObjectId;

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
  const user = await User.create({
    email: "nutr.customer@test.com",
    password: "Password@123",
    firstName: "Nadia",
    lastName: "Nutr",
    role: UserRole.CUSTOMER,
    isEmailVerified: true,
    isActive: true,
  });
  customerId = user._id;

  const rest = await Restaurant.create({
    name: "Sylhet Nutrition Kitchen",
    slug: `sylhet-nutr-${Date.now()}`,
    description: "Test restaurant",
    address: {
      street: "Zindabazar",
      area: "Zindabazar",
      district: "Sylhet",
      coordinates: { lat: 24.8965, lng: 91.871 },
    },
    location: { type: "Point", coordinates: [91.871, 24.8965] },
    contactInfo: { phone: "+8801766666666", email: "nutr@test.com" },
    images: { logo: "https://example.com/l.png", coverPhoto: "https://example.com/c.png" },
    isActive: true,
    approvalStatus: "approved",
  });
  restaurantId = rest._id;
});

test("guard: OpenRouter external LLM tier is completely removed from nutrition.service.ts", () => {
  const src = fs.readFileSync(
    path.resolve(__dirname, "../src/services/nutrition/nutrition.service.ts"),
    "utf-8",
  );
  assert.equal(/openrouter/i.test(src), false, "nutrition.service.ts must not call OpenRouter");
  assert.equal(/chat\/completions/i.test(src), false, "nutrition.service.ts must not call chat completions");
});

test("every dataset entry has a verifiable citable source and documented portion assumption", () => {
  assert.ok(CITABLE_NUTRITION_DATASET.length >= 18);
  for (const entry of CITABLE_NUTRITION_DATASET) {
    assert.ok(entry.sourceCitation.length >= 20, `${entry.id} missing citation`);
    assert.ok(
      /INFS|USDA|South Asian FCT/i.test(entry.sourceCitation),
      `${entry.id} citation must reference a real food composition table`,
    );
    assert.ok(entry.portionAssumption.length >= 10, `${entry.id} missing portion assumption`);
    assert.ok(entry.defaultPortionGrams > 0);
    assert.ok(entry.per100g.calories >= 30 && entry.per100g.calories <= 900);
  }
});

test("dataset matcher handles piece counts and rejects unlisted / compound dishes as unavailable", () => {
  const wings6 = matchNutritionDataset("Chicken Wings (6 pcs)");
  const wings8 = matchNutritionDataset("Hot Wings (8 pcs)");
  assert.ok(wings6);
  assert.ok(wings8);
  assert.equal(wings6.portionGrams, 180);
  assert.equal(wings8.portionGrams, 240);
  assert.ok(wings8.caloriesMid > wings6.caloriesMid);

  const khichuri = matchNutritionDataset("Khichuri");
  assert.ok(khichuri);
  assert.match(khichuri.sourceCitation, /Food Composition Table for Bangladesh/i);

  // Unlisted local street foods & compound platters must return null (unavailable)
  assert.equal(matchNutritionDataset("Fuchka"), null);
  assert.equal(matchNutritionDataset("Shutki Bhorta"), null);
  assert.equal(matchNutritionDataset("Chef Special Family Mega Platter"), null);
  assert.equal(matchNutritionDataset("Cheesy Loaded Fries"), null);
});

test("getNutritionForItem prioritizes vendor values, then citable dataset, then unavailable", async () => {
  const [vendorItem, datasetItem, unavailableItem] = await MenuItem.create([
    {
      restaurantId,
      name: "French Fries",
      description: "House-baked fries with official kitchen nutrition",
      price: 120,
      nutritionInfo: {
        calories: 290,
        protein: 4,
        carbs: 38,
        fat: 12,
        servingSize: "140g basket",
        isEstimated: false,
      },
    },
    {
      restaurantId,
      name: "Khichuri",
      description: "Traditional plain khichuri",
      price: 150,
    },
    {
      restaurantId,
      name: "Shutki Bhorta",
      description: "Dried fish bhorta",
      price: 90,
    },
  ]);

  const r1 = await getNutritionForItem(vendorItem._id.toString());
  assert.equal(r1.source, "vendor");
  assert.equal(r1.calories, 290);
  assert.equal(r1.servingSize, "140g basket");

  const r2 = await getNutritionForItem(datasetItem._id.toString());
  assert.equal(r2.source, "dataset");
  assert.equal(r2.status, "ready");
  assert.ok(r2.caloriesMin && r2.caloriesMax && r2.caloriesMin < r2.caloriesMax);
  assert.ok(r2.sourceCitation?.includes("Food Composition Table for Bangladesh"));
  assert.ok(r2.portionAssumption);

  const r3 = await getNutritionForItem(unavailableItem._id.toString());
  assert.equal(r3.source, "unavailable");
  assert.equal(r3.status, "unavailable");
  assert.equal(r3.calories, undefined);
});

test("getCustomerNutritionSummary aggregates delivered orders and transparently reports unavailable items", async () => {
  const [fries, khichuri, fuchka] = await MenuItem.create([
    {
      restaurantId,
      name: "French Fries",
      description: "Vendor measured fries",
      price: 120,
      nutritionInfo: { calories: 300, protein: 4, carbs: 40, fat: 14, isEstimated: false },
    },
    {
      restaurantId,
      name: "Khichuri",
      description: "Plain khichuri",
      price: 150,
    },
    {
      restaurantId,
      name: "Fuchka",
      description: "Street fuchka",
      price: 80,
    },
  ]);

  await Order.create({
    orderNumber: "ORD-NUTR-1",
    customerId,
    restaurantId,
    items: [
      { menuItemId: fries._id, name: fries.name, price: 120, quantity: 1, itemTotal: 120 },
      { menuItemId: khichuri._id, name: khichuri.name, price: 150, quantity: 1, itemTotal: 150 },
      { menuItemId: fuchka._id, name: fuchka.name, price: 80, quantity: 2, itemTotal: 160 },
    ],
    deliveryAddress: {
      street: "Zindabazar",
      area: "Zindabazar",
      district: "Sylhet",
      coordinates: { latitude: 24.8965, longitude: 91.871 },
    },
    paymentMethod: "cash_on_delivery",
    paymentStatus: PaymentStatus.PAID,
    subtotal: 430,
    tax: 21.5,
    deliveryFee: 20,
    discount: 0,
    tipAmount: 0,
    total: 471.5,
    status: OrderStatus.DELIVERED,
    statusHistory: [{ status: OrderStatus.DELIVERED, timestamp: new Date() }],
  });

  const summary = await getCustomerNutritionSummary(customerId, 30);
  assert.equal(summary.ordersAnalyzed, 1);
  assert.equal(summary.totalItemsOrdered, 4);
  assert.equal(summary.coveredItems, 2);
  assert.equal(summary.unavailableItems, 2);
  assert.equal(summary.vendorBackedItems, 1);
  assert.equal(summary.datasetEstimatedItems, 1);
  assert.ok(summary.totals.caloriesMid > 700);
  assert.ok(summary.totals.caloriesMin <= summary.totals.caloriesMid);
  assert.ok(summary.totals.caloriesMax >= summary.totals.caloriesMid);
});
