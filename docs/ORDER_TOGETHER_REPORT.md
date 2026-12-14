# Order Together — Implementation & Verification Report

## 1. Overview

Implemented **"Order Together"** (collaborative group ordering and split-bill checkout) end-to-end across the FoodRush backend, frontend, seed scripts, and automated verification suite without altering existing single-user cart or single/multi-vendor checkout behaviour, and keeping the mock payment gateway console OTP logging untouched.

### Phase Commit Trail

| Phase | Scope | Commit |
|---|---|---|
| Phase 0 | Audit & architecture plan (`docs/ORDER_TOGETHER_PLAN.md`) | Included in repo history |
| Phase 1 | Backend models, state machine, paisa pricing, split-bill orchestration, crash recovery, Socket.IO rooms, unit/integration tests | `2724647` |
| Phase 1 (Gap Closure) | `finalizingLockAt` mutual exclusion vs expiry/cancel, 15× concurrent payment-vs-expiry race stress test, 7/7 integrity invariant negative proofs | `c77484a` |
| Phase 2 | Frontend group room, join/preview, auth redirect survival, payment board, receipt breakdowns, Customer/Vendor/Rider/Admin views | `ee046ac` |
| Phase 3 | Idempotent seed script (`scripts/seed-group-orders.ts`) covering host, 3 guests, vendor, cap-testing items, and all 6 states | `10f76f8` |
| Phase 4 | Real HTTP API suite, concurrent multi-browser Playwright suite, DB integrity audit, visual review fixes, screenshots & final report | This commit |

---

## 2. Summary of What Changed

### Backend (`backend/src/`)
- **New Models & Indexes**:
  - `models/GroupCart.ts`: Dedicated `GroupCart` model with `inviteCode` (partial unique index across active states), `status` (`OPEN`, `LOCKED`, `AWAITING_PAYMENT`, `PLACED`, `CANCELLED`, `EXPIRED`), `version` optimistic concurrency counter, `perPersonCap`, `deadlineAt`, `paymentDeadlineAt`, `finalizingLockAt`, `frozenPricing` (integer paisa), and `orderId` (sparse unique index).
  - `models/GroupPaymentShare.ts`: Per-participant share records (`unpaid | processing | paid | refunded | waived`), unique `(groupCartId, participantUserId)` index, idempotent refund metadata, and payment lock fields.
- **Extended Existing Models (Additive Only)**:
  - `models/Order.ts`: Added `groupCartId` (separate from multi-vendor `groupOrderId`), `groupPaymentMode`, `items[].addedBy`, and `groupParticipantBreakdowns`.
  - `models/PaymentSession.ts` & `models/PaymentTransaction.ts`: Added optional `groupCartId` / `groupShareId` / `paidByUserId` / `idempotencyKey` fields while leaving single-user checkout untouched.
  - `models/Coupon.ts`: Single coupon usage per group order, released atomically on cancellation/expiry.
- **Services**:
  - `services/group/group-pricing.service.ts`: Integer-paisa arithmetic with largest-remainder rounding so shares always sum exactly to `order.total`. Reuses existing `deliveryFeeService` and coupon logic; zero hardcoded delivery fees or free-delivery thresholds.
  - `services/group/group-cart.service.ts`: All mutations, server-authoritative cap & state enforcement, privacy redaction (non-host participants never receive street address or other participants' payment details), host-covers-share support, pre-release restaurant/menu availability verification, idempotent order creation, and automatic refund on cancel/expiry/late OTP.
  - `services/group/group-order-scheduler.ts`: Persistent DB-backed sweeper surviving server restarts; recovers both directions (creates order if all shares paid and restaurant/items available; otherwise cancels and retries refunds idempotently). Configurable `GROUP_MIN_DEADLINE_SECONDS` and `GROUP_PAYMENT_WINDOW_SECONDS`.
  - `services/group/group-integrity.service.ts` + `scripts/check-group-order-integrity.ts`: Verifies all 7 data-integrity invariants across the database.
  - `services/payment/payment.provider.ts`: Kept console OTP logging intact; fixed max-OTP-attempt handling to mark session `failed` immediately on the 3rd wrong attempt so share locks release immediately.
- **Routes, Validation, Auth & Sockets**:
  - `routes/group-cart.routes.ts`, `controllers/group-cart.controller.ts`, `validations/group-cart.validation.ts`: Full REST API with membership/role checks and rate-limited join/preview endpoints.
  - `utils/auth-redirect.ts` (`normaliseNextPath`): Restricts post-login/OAuth redirects strictly to internal relative paths (blocks open redirects).
  - `sockets/socket.service.ts`: Room `groupCart:<inviteCode>` gated by verified participant membership; REST endpoints remain the sole source of mutations.

### Frontend (`frontend/src/`)
- **New Pages & Components**:
  - `pages/customer/GroupOrderJoinPage.tsx` (`/group/join`, `/group/join/:code`): Code entry, public invite preview, server-synced countdown, and login/signup redirect persistence.
  - `pages/customer/GroupOrdersListPage.tsx` (`/group`): Active and past group orders with live badges.
  - `pages/customer/GroupOrderRoomPage.tsx` (`/group/:code`): Live collaborative cart, menu browser with cap indicator, ready toggles, host lock/unlock/settings/cancel, split-bill payment board, itemized receipts, stale-version conflict banner, and offline/socket-reconnect automatic refetch.
  - `components/group/*`: `StartGroupOrderModal`, `GroupMenuBrowser`, `GroupParticipantList`, `GroupCheckoutPanel`, `GroupSplitPaymentBoard`, `GroupReceiptBreakdown`, `GroupCountdownTimer`, `GroupCapIndicator`.
- **Existing Pages & Shared Primitives Updated**:
  - `pages/public/RestaurantDetailsPage.tsx` & `pages/customer/CartPage.tsx`: Added "Start Group Order" / "Order Together" entry points (copying personal cart items leaves the personal cart untouched).
  - `pages/customer/OrderDetailsPage.tsx`: Group badge, per-person itemized receipt (host) vs personal receipt & redacted street address (guest), host-only cancel/reorder/review controls, clean `Split Bill` payment label.
  - `pages/vendor/VendorOrderDetailPage.tsx` & `pages/rider/ActiveDeliveryPage.tsx`: Person-grouped packing list (`Bag for <Name>`) and per-item owner pills.
  - `pages/admin/operations/OrderDetailPage.tsx`: `Group Payment Shares` audit breakdown with payer, method, transaction ID, and status.
  - `components/payment/UnifiedPaymentModal.tsx`: Group share payment support + ref-stabilized open/success effect so live Socket.IO updates never reset an open OTP dialog.
  - `components/ui/FoodImage.tsx`: Graceful on-brand vector placeholder fallback (`UtensilsCrossed`) when no canonical image asset exists, eliminating broken `<img>` icons.
  - Auth redirect survival across `LoginPage`, `RegisterPage`, `VerifyEmailPage`, `GoogleAuthCallbackPage`, `OnboardingPage`, `ProtectedRoute`, and `AuthTabs`.

### Seed & Verification Scripts (`scripts/`)
- `scripts/seed-group-orders.ts` (`npm run db:seed:group` inside `backend/`): Idempotent seed with 5 users (`host.group@seed.com`, `guest1..3.group@seed.com`, `vendor.group@seed.com`), 2 always-open Sylhet restaurants, 7 cap-testing menu items, coupon `GROUP10`, and 6 sample groups across all states (`GRP234` OPEN, `GRP345` LOCKED, `GRP456` AWAITING_PAYMENT, `GRP567` PLACED, `GRP678` CANCELLED + refunded, `GRP789` EXPIRED + refunded).
- `scripts/check-group-order-integrity.ts` (`npm run check:group-integrity` inside `backend/`): Enforces all 7 database integrity invariants.
- `scripts/test-group-order-api.mjs`: 13-test real HTTP API suite with real HttpOnly cookie jars per user.
- `scripts/test-group-order-playwright.mjs`: 12-scenario concurrent multi-browser Playwright E2E, regression, and visual screenshot suite.

---

## 3. Commands to Reproduce Every Check

Run against a local/test MongoDB database only (verify `MONGO_URI` in `backend/.env` points to `localhost` before seeding or testing).

```bash
# 1. Backend typecheck, build, and unit/integration/race/negative-integrity tests (66 tests)
cd backend
npm run type-check
npm run build
BCRYPT_ROUNDS=4 npm test

# 2. Frontend typecheck, lint, and production build
cd ../frontend
npx tsc --noEmit
npm run lint
npm run build

# 3. Idempotent Order Together seed
cd ../backend
npm run db:seed:group

# 4. Start backend (with short min deadline for deadline auto-lock test & log tee for real OTP parsing)
GROUP_MIN_DEADLINE_SECONDS=2 node dist/index.js 2>&1 | tee /tmp/foodrush-backend.log

# 5. In a second terminal, start frontend Vite dev server
cd ../frontend
npx vite --port 5173 --strictPort

# 6. Run real HTTP API suite (13 tests)
cd ..
BACKEND_LOG_PATH=/tmp/foodrush-backend.log node scripts/test-group-order-api.mjs

# 7. Re-seed and run concurrent multi-browser Playwright suite + visual capture (12 scenarios)
cd backend && npm run db:seed:group && cd ..
BACKEND_LOG_PATH=/tmp/foodrush-backend.log node scripts/test-group-order-playwright.mjs

# 8. Run database integrity checker across all group carts, shares, and orders
cd backend
npm run check:group-integrity
```

---

## 4. Actual Verification Results (All Executed After Final Edits)

| Check | Status | Actual Observed Output |
|---|---|---|
| Backend `npm run type-check` | **PASS** | 0 TypeScript errors |
| Backend `npm run build` | **PASS** | `dist/` compiled cleanly |
| Backend `BCRYPT_ROUNDS=4 npm test` | **PASS** | **66 / 66 passed** (0 fail, 0 skipped, 0 cancelled, 22.4s). Includes 15× concurrent final-share-payment vs expiry-sweep stress test, crash-recovery tests across release & refund steps, and 7/7 integrity negative proofs |
| Frontend `npx tsc --noEmit` | **PASS** | 0 TypeScript errors |
| Frontend `npm run lint` | **PASS** | **0 errors**, 12 pre-existing warnings in untouched files (0 new warnings) |
| Frontend `npm run build` | **PASS** | Vite production bundle + PWA service worker built cleanly in 15.36s |
| Seed idempotency (`npm run db:seed:group`) | **PASS** | Verified idempotent across repeated runs: 5 users, 2 restaurants, 7 menu items, 6 sample groups (`GRP234`–`GRP789`), 12 shares, 1 placed order |
| Real HTTP API suite (`scripts/test-group-order-api.mjs`) | **PASS** | **13 / 13 passed** against live `http://localhost:2002` with real HttpOnly cookies and real OTPs read from backend stdout log |
| Playwright E2E + Regression (`scripts/test-group-order-playwright.mjs`) | **PASS** (Chromium & Firefox); **BLOCKED** (WebKit) | **12 / 12 scenarios passed** across 4 simultaneous contexts: Host (Chromium Desktop 1440×900), Guest 1 (Firefox Desktop 1440×900), Guest 2 (Chromium Mobile 390×844 touch), Guest 3 (Firefox Desktop 1280×800). **WebKit could not launch on this Linux host** due to missing Ubuntu shared system libraries (`libicu74`, `libatomic1`, `libavif16`, `libjpeg-turbo8`, `libmanette-0.2-0`, `gstreamer1.0-libav`) |
| DB Integrity Check (`npm run check:group-integrity`) | **PASS** | **Checked 68 group carts, 124 shares, 31 group orders. INTEGRITY CHECK PASSED: 0 violations.** |

### Real Bugs Caught & Fixed During Phase 4 Verification

1. **Share status enum casing mismatch** (`frontend/src/types/groupOrder.ts`, `GroupSplitPaymentBoard.tsx`, `GroupOrderRoomPage.tsx`): Frontend compared against uppercase `"PAID"`/`"REFUNDED"` while backend stores lowercase `"paid"`/`"refunded"`/`"processing"`/`"unpaid"`/`"waived"`. Fixed across types and UI components.
2. **OTP verify response field alignment** (`frontend/src/services/paymentService.ts`): Aligned `VerifyOtpResponse.groupOrder` to backend's `groupStatus` and `shareStatus` fields.
3. **Live Socket.IO re-renders resetting open OTP modal** (`frontend/src/components/payment/UnifiedPaymentModal.tsx`): An inline `onSuccess` prop caused `useEffect` to reset `step` back to `'select'` mid-OTP entry when another participant paid simultaneously. Fixed by tracking `wasOpenRef` and `onSuccessRef`.
4. **3rd wrong OTP attempt leaving share locked until 4th attempt** (`backend/src/services/payment/payment.provider.ts`): Updated `verifyOtp` to transition `session.status = 'failed'` immediately when `attemptsLeft <= 0` so `releaseShareLockForFailedSession` unlocks the share right away.
5. **Offline/reconnect refetch latency** (`frontend/src/pages/customer/GroupOrderRoomPage.tsx`): Added `window` `online`/`offline` listeners so clients that drop network immediately display an offline badge and refetch server state upon reconnection instead of waiting for Socket.IO's 25s ping timeout.

---

## 5. Visual Review & Screenshots (`docs/screenshots/order-together/`)

All 20 desktop and mobile screenshots were opened and visually inspected. Six UI/consistency issues were identified on the first capture pass, fixed in code, retaken via Playwright, and re-inspected:

- **Fixed #1 (Broken food image fallback)**: Unmapped menu items previously fell back to a non-existent `.webp` path, rendering a broken browser `<img>` icon and overflowing alt text. Updated `FoodImage.tsx` to render an on-brand orange `UtensilsCrossed` vector placeholder on final fallback error.
- **Fixed #2 (Duplicate payment countdown)**: `AWAITING_PAYMENT` showed two identical countdown timers (header + payment board). Removed the redundant header timer so the `Payment window` countdown inside `GroupSplitPaymentBoard` is the single clear timer.
- **Fixed #3 (Empty header divider for non-host guests)**: Guests viewing `LOCKED` or `AWAITING_PAYMENT` had an empty hairline `border-t` action bar. Conditionally rendered the bar only when actions exist (`isOpen || viewerIsHost`).
- **Fixed #4 (Mobile title truncation)**: Restaurant names clipped with `truncate` on 390px viewports in `GroupOrderJoinPage` and `GroupOrderRoomPage`. Changed to `break-words leading-snug`.
- **Fixed #5 (Mobile Group Cart row crowding)**: Stacked price + quantity stepper + remove button onto a dedicated aligned action row on `< sm` viewports so participant names and item titles breathe cleanly on 390px screens.
- **Fixed #6 (Payment label & singular item count)**: Formatted `split_bill` as `Split Bill` on `OrderDetailsPage.tsx` and fixed `1 ITEM` vs `N ITEMS` singular/pluralization on `VendorOrderDetailPage.tsx`.

| # | Screenshot | Viewport | State / Screen | Visual Consistency Notes |
|---|---|---|---|---|
| 01 | `01-restaurant-desktop.png` | 1440×900 | Restaurant page + Start Group Order card | Brand orange CTA card matches existing sidebar cards; crisp food thumbnails & vector placeholders; consistent `৳` formatting |
| 02 | `02-restaurant-mobile.png` | 390×844 | Restaurant page (mobile) | Responsive stacked layout; sticky cart bar + Start Group Order card accessible with ≥ 44px tap targets |
| 03 | `03-cart-desktop.png` | 1440×900 | Cart page + Order Together & Join Group triggers | Seamless integration into existing cart header and per-restaurant header without altering personal checkout |
| 04 | `04-cart-mobile.png` | 390×844 | Cart page (mobile) | Clean button wrapping (`Join Group`, `Order Together`); zero horizontal overflow |
| 05 | `05-group-join-preview-desktop.png` | 1440×900 | Public invite preview (`GRP234`) | Clear host first name, cap, participants count, countdown, and prominent Login/Signup CTAs |
| 06 | `06-group-join-preview-mobile.png` | 390×844 | Public invite preview (mobile) | Retaken & verified: restaurant title wraps cleanly on 2 lines without clipping |
| 07 | `07-group-list-desktop.png` | 1440×900 | My Group Orders list | All 6 seeded statuses rendered with canonical `StatusBadge` colors, invite codes, and `৳` totals |
| 08 | `08-group-list-mobile.png` | 390×844 | My Group Orders list (mobile) | Clean single-column cards; `Join with Code` button accessible |
| 09 | `09-group-room-open-desktop.png` | 1440×900 | Group room `OPEN` (host view) | Cap progress bar, live menu browser, owner-labelled cart items, participant ready badges, Lock/Settings/Cancel controls |
| 10 | `10-group-room-open-mobile.png` | 390×844 | Group room `OPEN` (mobile guest) | Retaken & verified: full title wraps cleanly; mobile Group Cart item stepper sits cleanly below item info without crowding |
| 11 | `11-group-room-locked-host-desktop.png` | 1440×900 | Group room `LOCKED` (host checkout) | Unlock button visible; Host Checkout Setup shows address picker, Host Pays All vs Split Bill toggle, and server quote summary |
| 12 | `12-group-room-awaiting-payment-desktop.png` | 1440×900 | Group room `AWAITING_PAYMENT` (host) | Retaken & verified: single `Payment window` countdown, paid/unpaid/waived badges, `Cover Share` actions for unpaid guests |
| 13 | `13-group-room-awaiting-payment-mobile.png` | 390×844 | Group room `AWAITING_PAYMENT` (mobile guest) | Retaken & verified: single countdown, no empty header divider, redacted street address ("Full street address is kept private to the host"), `Pay My Share` CTA |
| 14 | `14-group-room-placed-desktop.png` | 1440×900 | Group room `PLACED` | Emerald confirmation banner, `Track Order & Receipt` CTA, complete itemized breakdown summing cleanly to order total |
| 15 | `15-group-room-cancelled-refunded-desktop.png` | 1440×900 | Group room `CANCELLED` + refunded | Clear red banner with automatic refund confirmation and `Refunded` share badge + reason note |
| 16 | `16-group-room-expired-desktop.png` | 1440×900 | Group room `EXPIRED` + refunded | Clear expiry banner, automatic refund summary, itemized history preserved |
| 17 | `17-order-detail-host-desktop.png` | 1440×900 | Customer Order Detail (host) | Retaken & verified: `Split Bill` payment label, full delivery address, Cancel button, itemized receipt per person summing to `৳440.50` |
| 18 | `18-order-detail-guest-redacted-desktop.png` | 1440×900 | Customer Order Detail (guest) | Privacy verified: `Zinda Bazar, Sylhet` only ("Full street address is private to the host"), personal receipt only, no Cancel button |
| 19 | `19-vendor-order-detail-packing-desktop.png` | 1440×900 | Vendor Order Detail (packing view) | Retaken & verified: `Group Order` badge, `Group Order Packing List` with `BAG FOR AMINA HOST (1 ITEM)` |
| 20 | `20-admin-order-detail-shares-desktop.png` | 1440×900 | Admin Order Detail (share audit) | Per-item owner pills + `Group Payment Shares` table showing payer, method, transaction ref, status badge, and exact `৳` share |

---

## 6. Known Limitations

1. **WebKit Playwright browser launch on this host OS**: Playwright downloaded WebKit successfully, but launching WebKit fails on this non-Ubuntu Linux host due to missing OS shared libraries (`libicu74`, `libatomic1`, `libavif16`, `libjpeg-turbo8`, `libmanette-0.2-0`, `gstreamer1.0-libav`). Cross-engine coverage ran concurrently across **Chromium (desktop + mobile 390×844)** and **Firefox (2 desktop viewports)**; WebKit should be run in CI on an Ubuntu/Debian image with `npx playwright install-deps webkit`.
2. **Standalone MongoDB (no replica set in local dev/test)**: Local MongoDB runs standalone without multi-document transactions. Concurrency and crash safety are enforced via atomic conditional `findOneAndUpdate` guards (`version`, `status`, `finalizingLockAt`), unique partial/compound indexes, and two-way compensating recovery in `group-order-scheduler.ts` (verified via crash-injection tests and 15× concurrent race stress tests).
3. **Vendor dashboard inner scroll container**: `VendorLayout` renders content inside an `overflow-y-auto` `<main>` container, so Playwright's `fullPage: true` captures the 1440×900 viewport for `19-vendor-order-detail-packing-desktop.png` (showing the header, progress bar, chat, and top of `Group Order Packing List`). All packing bags (`Bag for Amina Host`, `Bag for Bilal Guest`, `Bag for Chitra Guest`) were asserted visible in the DOM by the Playwright test.
4. **Routing fallback during local tests**: Without a locally running OSRM container, `deliveryFeeService` uses its built-in `HaversineFallbackProvider` with the `৳10` minimum fee floor enforced by server-side `DeliverySettings`.
