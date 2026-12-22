# Engineering Decisions Log (Phases 2–5)

This document records technical and product decisions made during autonomous execution of Phases 2–5 on branch `feat/phases-2-to-5`.

## Phase 1 & Verification Round (Baseline Context)
- **ML Default Port (`8100`)**: Host ports `8000`, `8001`, and `8088` were occupied by unrelated local services; `ML_PORT` defaults to `8100` (configurable via env).
- **Honest ML Reporting**: All 3,085 valid training orders in `food-delivery-verify` are 100% seeded (39 test/demo orders + 1 cancelled order excluded). Complementary item pairings (`76.16%`) and checkout add-ons (`85.03%`) are dominated by deterministic rules (same-restaurant + category rules), with `0%` basket co-occurrence because `scripts/seed.ts` generated single-item orders. Novel-item (seen-filtered) evaluation results overlap with the random baseline's 95% confidence interval.

## Phase 2: Nutrition
- **Removed OpenRouter LLM Tier**: Removed all external LLM HTTP calls from `backend/src/services/nutrition/nutrition.service.ts`. Resolution is strictly two-tier: (1) Vendor-entered official `MenuItem.nutritionInfo` (`isEstimated: false`), (2) Deterministic citable dataset lookup (`INFS Food Composition Table for Bangladesh 2013` and `USDA FoodData Central SR Legacy`).
- **Precision Over Recall (`unavailable` over invented numbers)**: Dishes lacking a verified analytical entry in our citable tables (e.g., *Shutki Bhorta*, *Fuchka*, *Chotpoti*, *Jhal Muri*, *Begun Fry*, *Lava Cake*, *Tiramisu*, custom platters) explicitly return `source: "unavailable"` and display "Nutrition information unavailable" instead of fabricating estimates.
- **Range Spread (±15%)**: Dataset estimates display a ±15% calorie range around the portion-scaled reference value to reflect real restaurant oil/portion variance, alongside the exact portion assumption (grams) and citable reference.
- **Meal-History Nutrition Summary Transparency**: `GET /api/orders/nutrition-summary` aggregates delivered orders over a configurable day window (default 30 days) and explicitly reports `coveredItems` vs `unavailableItems` so unmatched dishes are never silently counted as 0 kcal.

## Phase 3: Scheduled Orders
- **Timezone & Operating Hours (`Asia/Dhaka`, UTC+6)**: Evaluated with native `Intl.DateTimeFormat` against `Restaurant.operatingHours` (supporting both same-day and midnight-crossing schedules plus `reservationSettings.closedDates`). Every restaurant in a single- or multi-vendor cart must be open at BOTH kitchen preparation start (`scheduledReleaseAt`) and delivery time (`scheduledFor`).
- **Lead Time**: Minimum lead time is `Math.max(45, prepMinutes + deliveryDurationMin)` minutes, up to 7 days ahead.
- **Group Orders (`GroupCart`)**: Kept strictly ASAP-only because collaborative split-bill carts enforce a 15-minute payment deadline.
- **Durable `refundPending` & Atomic Release Worker**: Cancelled paid orders atomically persist `refundPending: true`, invoke `processPendingRefundForOrder`, and are retried by `scheduledOrderScheduler` (plus startup `paymentProvider.recoverPendingRefunds`) until completed, with zero double refunds guaranteed by atomic `PaymentTransaction.claimRefund` + `CustomerProfile.appliedRefundIds`.
- **Standalone MongoDB Catch-Up**: Release worker uses atomic `Order.findOneAndUpdate` claims on startup and every 30s; unpaid online orders at release time are auto-cancelled, and orders more than 60 min past `scheduledFor` (e.g. prolonged outage) are auto-cancelled with `refundPending: true`.

---

## Phase 4 — SMS Simulator & Payment OTP Hardening

### 4.1 Hashed Payment OTPs in MongoDB
- **Decision:** Replaced plaintext `PaymentSession.otp` with HMAC-SHA256 `PaymentSession.otpHash` (verified with `crypto.timingSafeEqual` and cleared upon verification) and upgraded OTP generation from `Math.random()` to `crypto.randomInt(100000, 1000000)`.
- **Rationale:** Satisfies the security requirement that plaintext OTPs are never persisted in MongoDB while preserving `LocalPaymentProvider.logDevOtp` terminal logging for local testing.

### 4.2 Dedicated `/sms-simulator` Socket.IO Namespace
- **Decision:** Mounted the SMS simulator's real-time Socket.IO stream on a dedicated `/sms-simulator` namespace gated by `SMS_SIMULATOR_ENABLED=true` and `SMS_SIMULATOR_ACCESS_CODE` (`crypto.timingSafeEqual`), completely separate from the main application's JWT-authenticated root namespace.
- **Rationale:** Keeps the main Socket.IO server's JWT authentication untouched while allowing the standalone SMS simulator web app (default port `5175`) to receive live `sms:new` pushes on both desktop and real mobile browsers.

### 4.3 Legacy Saved Wallet Routing & Hint
- **Decision:** Newly auto-saved mobile wallets persist their normalized `walletNumber` on `CustomerProfile.paymentMethods`. For legacy saved wallets without a stored `walletNumber`, the provider routes to the customer's account phone ONLY if its last 4 digits match `savedPm.last4`; otherwise it skips the simulator push and returns `simulatorHint` prompting the customer to remove and re-add the wallet.
- **Rationale:** Prevents accidentally delivering simulated OTPs to an unrelated phone number when a customer has an older saved wallet on file.

---

## Phase 5 — Tests, CI/CD & AWS VPS Deployment

### 5.1 Docker Network Isolation for Internal Services
- **Decision:** Configured `docker-compose.prod.yml` with an `internal: true` bridge network (`foodrush-internal`) for `mongo`, `ml`, and `osrm`, publishing zero host ports for those services. Only `nginx` (80/443) and optional `sms-simulator` (behind `profiles: ["simulator"]`) expose public ports.
- **Rationale:** Ensures the ML service and MongoDB are unreachable from the public internet even if host firewall rules are misconfigured, while keeping `backend` bridged to both networks so it can reach Nominatim/SMTP outbound and private services internally.

### 5.2 SMS Simulator Disabled by Default in Production
- **Decision:** Placed `sms-simulator` behind an opt-in Docker Compose profile (`simulator`) and defaulted `SMS_SIMULATOR_ENABLED=false` in `.env.prod.example` and `aws-vps-deploy.yml`.
- **Rationale:** Prevents exposing a simulated payment OTP viewer in real production environments unless intentionally enabled with an access code for supervised demonstrations.
