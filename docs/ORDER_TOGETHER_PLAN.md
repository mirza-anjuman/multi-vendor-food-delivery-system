# "Order Together" (Group Ordering + Split-Bill Checkout) — Phase 0 Audit & Implementation Plan

**Repository Root:** `/home/usign/.temp/mvfds`  
**Document Path:** `/home/usign/.temp/mvfds/docs/ORDER_TOGETHER_PLAN.md`  
**Status:** Phase 0 Complete — Awaiting Explicit Approval Before Phase 1 Code Changes  
**Baseline Verified:** All existing builds, typechecks, lint, and tests run and recorded in Section 6.

---

## 0. Codebase Verification vs. Prompt Claims

Per the working rules, every technical assumption in the task prompt was verified directly against the codebase before designing:

| Claim / Requirement | Verified Reality in Codebase | Plan Adjustment |
| :--- | :--- | :--- |
| **React 18** | `/home/usign/.temp/mvfds/frontend/package.json` runs **React 19 (`^19.2.0`)**, Vite `7.3.2`, React Router `7.12.0`, TypeScript `5.9.3` (strict), Tailwind `3.4.19`, Zod `4.3.6`, Socket.IO `4.8.3`. | Follow the actual React 19 / Router v7 / Zod v4 codebase idioms. |
| **Brand orange `#f97316`** | Confirmed in `/home/usign/.temp/mvfds/frontend/tailwind.config.js` (`brand-500: #f97316`, `brand-600: #ea580c`, primary mirrors `brand-500`). | Use `brand-500` / `brand-600` and semantic tokens (`bg-card`, `border-border`, `text-foreground`, `StatusBadge`, `Button`, `InteractiveCard`). |
| **Money convention** | Existing models (`Order`, `Cart`, `PaymentSession`, `PaymentTransaction`) store BDT as floating-point `Number` in Taka (`tax = Math.round(subtotal * 0.05 * 100) / 100`, `deliveryFee` integer whole Taka `>= 10`). | Perform **all group cart & split-bill math in exact integer paisa (`1 BDT = 100 paisa`)** with largest-remainder allocation; store both `*Paisa` integers on `GroupCart` / `GroupPaymentShare` and exact 2-decimal Taka values (`paisa / 100`) for compatibility with `Order` and `PaymentTransaction`. |
| **MongoDB Replica Set / Transactions** | Checked live connection `mongodb://localhost:27017/food-delivery-verify` (MongoDB `8.2.12`): `isWritablePrimary: true`, **`setName: NONE` (standalone instance)**. Multi-document ACID transactions fail on standalone MongoDB. | **Do not rely on `session.withTransaction()`**. Use single-document atomic conditional updates (`findOneAndUpdate` with `status`, `version`, and `paymentStatus` guards), **unique indexes** for idempotency, and **explicit compensating refund/rollback handlers** (details in Section 4.6). This works identically on standalone and replica-set deployments. |
| **Auth redirect survival** | `/home/usign/.temp/mvfds/frontend/src/components/auth/ProtectedRoute.tsx` passes `state={{ from: location }}`, **but** `LoginPage.tsx`, `RegisterPage.tsx`, `VerifyEmail.tsx`, and `OnboardingPage.tsx` currently ignore `state.from` and `?redirect=`. | Implement a shared, open-redirect-safe `pendingRedirect` utility (URL `?redirect=` + `sessionStorage`) across `ProtectedRoute`, `LoginPage`, `RegisterPage`, `AuthTabs`, `VerifyEmail`, `GoogleAuthCallbackPage`, `OnboardingPage`, and `useAuthRedirect`. |
| **Payment methods** | Food Rush in-app wallet was previously removed from customer checkout (commit `63987fa`); active customer online methods are `card`, `bkash`, `nagad`, `rocket`, `upay` plus `cash_on_delivery`. `LocalPaymentProvider.logDevOtp()` prints 6-digit OTPs to server console. | Preserve `logDevOtp()` untouched. **Host Pays All** allows existing checkout methods (`card`, `bkash`, `nagad`, `rocket`, `upay`, `cash_on_delivery`). **Split Bill** allows online mock methods only (`card`, `bkash`, `nagad`, `rocket`, `upay`; no COD). |
| **Existing `Order.groupOrderId`** | Used by `POST /api/orders/from-cart` to link multi-vendor sub-orders placed by one user. | Leave `Order.groupOrderId` untouched. Add new separate fields on `Order`: `groupCartId` (unique sparse index), `groupInviteCode`, `groupPaymentMode`, `groupParticipants`, and `items[].addedBy`. |
| **Seed DB safety** | `backend/.env` points to `mongodb://localhost:27017/food-delivery-verify` (local). | Enforce a connection-string safety check in seed/test/integrity scripts that aborts if `MONGODB_URI` does not target `localhost` / `127.0.0.1` or an explicitly named local/test database. |

---

## 1. Exhaustive Frontend Route & Page Audit (All Roles)

Every route mounted in `/home/usign/.temp/mvfds/frontend/src/App.tsx` plus new routes to add:

### 1.1 Public & Guest Routes (`RootLayout` → `MainLayout`)

| Route Path | File Path | Change Needed | What Changes & Why |
| :--- | :--- | :---: | :--- |
| `/` | `/home/usign/.temp/mvfds/frontend/src/pages/public/NewHomePage.tsx` | None | No changes needed. |
| `/about` | `/home/usign/.temp/mvfds/frontend/src/pages/public/AboutPage.tsx` | None | Static informational page. |
| `/careers` | `/home/usign/.temp/mvfds/frontend/src/pages/public/CareersPage.tsx` | None | Static informational page. |
| `/privacy` | `/home/usign/.temp/mvfds/frontend/src/pages/public/PrivacyPolicyPage.tsx` | None | Static legal page. |
| `/terms` | `/home/usign/.temp/mvfds/frontend/src/pages/public/TermsPage.tsx` | None | Static legal page. |
| `/refund` | `/home/usign/.temp/mvfds/frontend/src/pages/public/RefundPolicyPage.tsx` | None | Static legal page. |
| `/unsubscribe` | `/home/usign/.temp/mvfds/frontend/src/pages/public/UnsubscribePage.tsx` | None | Email preferences unsubscribe handler. |
| `/contact` | `/home/usign/.temp/mvfds/frontend/src/pages/public/ContactPage.tsx` | None | Contact form. |
| `/faq`, `/help` | `/home/usign/.temp/mvfds/frontend/src/pages/public/FAQPage.tsx` | None | Static FAQ page. |
| `/restaurants` | `/home/usign/.temp/mvfds/frontend/src/pages/public/RestaurantsPage.tsx` | None | Restaurant browse listing; starting a group order lives on `/restaurants/:id` and `/cart`. |
| `/restaurants/:id` | `/home/usign/.temp/mvfds/frontend/src/pages/public/RestaurantDetailsPage.tsx` | **Modify** | Add **"Order Together"** button in restaurant header/action bar (opens `StartGroupOrderDialog` with optional deadline, per-person Taka cap, and "Copy existing items from my cart" toggle if user has items from this restaurant). When navigating here in group-browse context (`?groupCode=XXXXXX`), show a slim active-group banner and allow adding items directly to the group cart. |
| `/categories` | `/home/usign/.temp/mvfds/frontend/src/pages/public/CategoriesPage.tsx` | None | Category browsing. |
| `/menu` | `/home/usign/.temp/mvfds/frontend/src/pages/public/MenuPage.tsx` | None | Global food explorer. |
| `/menu/:restaurantId/:itemId` | `/home/usign/.temp/mvfds/frontend/src/pages/public/MenuItemDetailPage.tsx` | None | Single-item detail page; group cart uses inline restaurant menu selector / `QuickViewSheet` inside the group room. |
| `/cart` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/CartPage.tsx` | **Modify** | Add an **"Order Together"** action button per restaurant group (copies that restaurant's existing cart items into a new `GroupCart` after optional settings dialog) AND a **"Join with code"** button (`JoinGroupOrderDialog`) without altering any single-user/multi-vendor cart behavior. |
| `/group/join` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/GroupOrderJoinPage.tsx` | **New** | Dedicated landing page to enter a 6-character invite code (or preview `/group/join/:code` before auth redirect). Redirects unauthenticated users to `/login?redirect=/group/join/:code` while preserving the invite code through login/register/verify-email. |
| `/group/join/:code` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/GroupOrderJoinPage.tsx` | **New** | Shareable join URL. Shows restaurant preview (safe public metadata), prompts login/register if guest (persisting redirect target), or joins the group and navigates to `/group/:code` once authenticated. |
| `*` | `/home/usign/.temp/mvfds/frontend/src/pages/public/NotFoundPage.tsx` | None | Catch-all 404 page. |

### 1.2 Auth & Onboarding Routes (`RootLayout` → `AuthLayout` / `ProtectedRoute`)

| Route Path | File Path | Change Needed | What Changes & Why |
| :--- | :--- | :---: | :--- |
| `/login` | `/home/usign/.temp/mvfds/frontend/src/pages/auth/LoginPage.tsx` | **Modify** | Read safe internal redirect target from `?redirect=`, `location.state.from`, or `sessionStorage` (`foodrush_pending_redirect`). Pass it to `/register`, Google OAuth, and navigate to it upon successful login (for customer role) so group invite links survive login. |
| `/register` | `/home/usign/.temp/mvfds/frontend/src/pages/auth/RegisterPage.tsx` | **Modify** | Preserve pending redirect target when switching to `/login`, starting Google OAuth, and navigating to `/verify-email` (via both router state and `sessionStorage`). |
| `/verify-email` | `/home/usign/.temp/mvfds/frontend/src/pages/auth/VerifyEmail.tsx` | **Modify** | Preserve pending redirect target after OTP verification or email token link verification (and across page reloads via `sessionStorage` + query param). If onboarding is incomplete, carry redirect through `/onboarding`. |
| `/auth/google/callback` | `/home/usign/.temp/mvfds/frontend/src/pages/auth/GoogleAuthCallbackPage.tsx` | **Modify** | Consume safe pending redirect target from `?next=` or `sessionStorage` after Google OAuth completes (and preserve across `/onboarding` if new user). |
| `/onboarding` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/OnboardingPage.tsx` | **Modify** | After completing or skipping onboarding, redirect to any stored safe pending redirect target (e.g. `/group/join/XXXXXX`) instead of unconditionally going to `/`. |
| `/vendor/register` | `/home/usign/.temp/mvfds/frontend/src/pages/auth/VendorRegisterPage.tsx` | None | Vendor registration unrelated to customer group ordering. |
| `/rider/register` | `/home/usign/.temp/mvfds/frontend/src/pages/auth/RiderRegisterPage.tsx` | None | Rider registration unrelated. |
| `/forgot-password` | `/home/usign/.temp/mvfds/frontend/src/pages/auth/ForgotPassword.tsx` | None | Password recovery. |
| `/reset-password` | `/home/usign/.temp/mvfds/frontend/src/pages/auth/ResetPassword.tsx` | None | Password reset. |

### 1.3 Customer Routes (`ProtectedRoute` → `MainLayout`)

| Route Path | File Path | Change Needed | What Changes & Why |
| :--- | :--- | :---: | :--- |
| `/group` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/GroupOrdersListPage.tsx` | **New** | Lists the authenticated customer's active and past group orders (hosted or joined), with quick "Join with code" input and status badges. |
| `/group/:code` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/GroupOrderRoomPage.tsx` | **New** | Main real-time **Order Together** workspace: live status header, countdown timer (deadline / 15-min payment window), invite code copy & share link, participant roster with avatar & `Adding items` / `Ready` pills, per-person cap progress bar, restaurant menu browser/picker to add/edit/remove own items (host can remove any item or kick any participant before lock), lock/unlock controls, Host Checkout Panel (delivery address picker, optional coupon, delivery quote, **Host Pays All** vs **Split Bill** choice), Split-Bill share payment board (pay own share, host "Cover Share" for unpaid guests, reuse `UnifiedPaymentModal`), and full handling for loading, empty, error, expired, cancelled, and socket reconnecting states. |
| `/checkout` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/CheckoutPage.tsx` | None | Single-user and multi-vendor checkout remains 100% unchanged. |
| `/orders` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/OrdersPage.tsx` | **Modify** | Show a subtle `"Group Order"` badge on orders where `order.groupCartId` is present (and indicate "Host" vs "Participant" + own share total when participant). |
| `/orders/:id` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/OrderDetailsPage.tsx` | **Modify** | Support placed group orders: (1) group items by participant with name/avatar; (2) for **Host**, show full delivery address, itemized per-person receipt breakdown, share payment status summary, and host actions (Cancel, Reorder); (3) for **non-host Participant**, show live order status & own itemized share receipt (subtotal, tax share, delivery share, discount share, own payment method/txn), **hide** host's full street/apartment/coordinates (show area/district only), **hide** other participants' payment details, and hide host-only actions (Cancel / full Reorder / rider chat). |
| `/profile` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/ProfilePage.tsx` | None | Existing profile, addresses, payment methods reused via services. |
| `/favorites` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/FavoritesPage.tsx` | None | Unchanged. |
| `/reservations` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/ReservationsPage.tsx` | None | Unchanged. |
| `/reservations/:id` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/ReservationDetailsPage.tsx` | None | Unchanged. |
| `/notifications` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/NotificationsPage.tsx` | **Modify** | Ensure notification click links handle `data.groupInviteCode` → `/group/:code` (via `/home/usign/.temp/mvfds/frontend/src/utils/notificationLink.ts`). |
| `/support`, `/support/new`, `/support/:id` | `/home/usign/.temp/mvfds/frontend/src/pages/customer/SupportPage.tsx`, `CreateTicketPage.tsx`, `TicketDetailPage.tsx` | None | Existing order-linked support works via `orderNumber`. |

### 1.4 Vendor Routes (`ProtectedRoute[vendor]` → `VendorLayout`)

| Route Path | File Path | Change Needed | What Changes & Why |
| :--- | :--- | :---: | :--- |
| `/vendor/orders` | `/home/usign/.temp/mvfds/frontend/src/pages/vendor/VendorOrdersPage.tsx` | **Modify** | Show compact `"Group Order (N people)"` pill on live/history order cards when `order.groupCartId` is set. |
| `/vendor/orders/:id` | `/home/usign/.temp/mvfds/frontend/src/pages/vendor/VendorOrderDetailPage.tsx` | **Modify** | Group order items by participant (`addedBy.name`) with clear packing headers ("Bag for Alice", "Bag for Bob") so kitchen staff can pack and label each person's meal separately. Single-user orders render identically to today. |
| `/vendor`, `/vendor/onboarding`, `/vendor/restaurants*`, `/vendor/menu*`, `/vendor/reservations*`, `/vendor/reviews`, `/vendor/promotions`, `/vendor/analytics`, `/vendor/earnings`, `/vendor/customers`, `/vendor/settings`, `/vendor/support*` | All other files under `/home/usign/.temp/mvfds/frontend/src/pages/vendor/` (19 routes) | None | Placed group orders are standard `Order` documents, so dashboard, analytics, earnings, and customer stats reflect them automatically. |

### 1.5 Rider Routes (`ProtectedRoute[driver]` → `RiderLayout`)

| Route Path | File Path | Change Needed | What Changes & Why |
| :--- | :--- | :---: | :--- |
| `/rider/active` | `/home/usign/.temp/mvfds/frontend/src/pages/rider/ActiveDeliveryPage.tsx` | **Modify** | When `order.items` carry `addedBy`, display items grouped/labelled by person ("Alice: 1× Burger, 1× Fries") inside the Order summary card so the rider can verify every labelled bag at pickup and drop-off. |
| `/rider/available` | `/home/usign/.temp/mvfds/frontend/src/pages/rider/AvailableDeliveriesPage.tsx` | **Modify** | Display a subtle `"Group Order"` badge if `order.groupCartId` is present (helps rider anticipate multiple bags). |
| `/rider`, `/rider/onboarding`, `/rider/earnings`, `/rider/history`, `/rider/profile`, `/rider/support*` | All other files under `/home/usign/.temp/mvfds/frontend/src/pages/rider/` (8 routes) | None | Earnings use `deliveryFeeOriginal + tipAmount` automatically. |

### 1.6 Admin Routes (`ProtectedRoute[admin, support]` → `AdminLayout`)

| Route Path | File Path | Change Needed | What Changes & Why |
| :--- | :--- | :---: | :--- |
| `/admin/orders` | `/home/usign/.temp/mvfds/frontend/src/pages/admin/orders/OrdersPage.tsx` | **Modify** | Display `"Group"` badge next to order number when `order.groupCartId` is present. |
| `/admin/orders/:id` | `/home/usign/.temp/mvfds/frontend/src/pages/admin/orders/OrderDetailPage.tsx` | **Modify** | Show participant attribution on items (`addedBy.name`), group payment mode (`Host Pays All` / `Split Bill`), and per-share payment/refund status summary returned by `GET /api/admin/orders/:id`. |
| `/admin`, `/admin/users/*`, `/admin/restaurants*`, `/admin/orders/live`, `/admin/reservations`, `/admin/finance/*`, `/admin/support*`, `/admin/disputes`, `/admin/reviews`, `/admin/content/*`, `/admin/audit-log`, `/admin/team`, `/admin/settings`, `/admin/delivery/*` | All other files under `/home/usign/.temp/mvfds/frontend/src/pages/admin/` (25 routes) | None | Placed group orders flow into existing Order, PaymentTransaction, Payout, and Revenue reports automatically. |

### 1.7 Shared Frontend Navigation & Primitives Affected

| Component / Utility | File Path | Change Needed | What Changes & Why |
| :--- | :--- | :---: | :--- |
| `App.tsx` | `/home/usign/.temp/mvfds/frontend/src/App.tsx` | **Modify** | Register lazy routes `/group/join`, `/group/join/:code` (public entry), `/group`, `/group/:code` (protected customer). |
| `ROUTES` | `/home/usign/.temp/mvfds/frontend/src/constants/routes.ts` | **Modify** | Add `GROUP_ORDERS`, `GROUP_JOIN`, `GROUP_JOIN_CODE`, `GROUP_ROOM` constants. |
| `Navbar.tsx` | `/home/usign/.temp/mvfds/frontend/src/components/Navbar.tsx` | **Modify** | Add "Group Orders" link in customer account dropdown & mobile menu (reusing existing dropdown layout). |
| `ProtectedRoute.tsx` | `/home/usign/.temp/mvfds/frontend/src/components/auth/ProtectedRoute.tsx` | **Modify** | Persist requested `location.pathname + location.search` via `setPendingRedirect()` and pass `?redirect=` when redirecting unauthenticated visitors to `/login`. |
| `useAuthRedirect.ts` | `/home/usign/.temp/mvfds/frontend/src/hooks/useAuthRedirect.ts` | **Modify** | Add safe `consumePendingRedirect()`, `getPendingRedirect()`, `setPendingRedirect()`, and `sanitizeRedirectPath()` helpers (allowing only relative single-slash paths like `/group/...`). |
| `AuthTabs.tsx` | `/home/usign/.temp/mvfds/frontend/src/components/auth/AuthTabs.tsx` | **Modify** | Preserve `?redirect=` query param when toggling between Login and Sign Up tabs. |
| `StatusBadge.tsx` | `/home/usign/.temp/mvfds/frontend/src/components/ui/StatusBadge.tsx` | **Modify** | Add canonical status registry keys for GroupCart (`locked`, `awaiting_payment`, `placed`, `expired`, `adding_items`, `ready_status`, `partially_paid`) so no ad-hoc badge spans are created. |
| `UnifiedPaymentModal.tsx` | `/home/usign/.temp/mvfds/frontend/src/components/payment/UnifiedPaymentModal.tsx` | **Modify** | Add optional `groupCartId?: string`, `groupShareId?: string`, `idempotencyKey?: string` props so the exact same OTP payment modal handles both Host Pays All and Split Bill share payments without duplicating any payment UI. |
| `SocketContext.tsx` | `/home/usign/.temp/mvfds/frontend/src/contexts/SocketContext.tsx` | **Modify** | Add `joinGroupCartRoom(inviteCode)` / `leaveGroupCartRoom(inviteCode)` and automatic room re-join + `groupCart:reconnected` callback on socket reconnect so clients immediately refetch authoritative state. |
| `notificationLink.ts` | `/home/usign/.temp/mvfds/frontend/src/utils/notificationLink.ts` | **Modify** | Route notifications containing `data.groupInviteCode` to `/group/${code}`. |
| `groupOrderService.ts` | `/home/usign/.temp/mvfds/frontend/src/services/groupOrderService.ts` | **New** | Typed Axios API wrapper for all `/api/group-carts/*` endpoints. |
| `groupOrder.ts` (types) | `/home/usign/.temp/mvfds/frontend/src/types/groupOrder.ts` | **New** | Strict TypeScript interfaces for `GroupCart`, `GroupParticipant`, `GroupCartItem`, `GroupPaymentShare`, `GroupReceipt`, and socket payloads. |
| `components/group/*` | `/home/usign/.temp/mvfds/frontend/src/components/group/` | **New** | Focused modular UI components: `StartGroupOrderDialog.tsx`, `JoinGroupOrderDialog.tsx`, `GroupCountdownTimer.tsx`, `GroupParticipantList.tsx`, `GroupMenuBrowser.tsx`, `GroupCheckoutPanel.tsx`, `GroupSplitPaymentBoard.tsx`, `GroupReceiptBreakdown.tsx`. |

---

## 2. Exhaustive Backend Route & Controller Audit

### 2.1 New Route Module: `/api/group-carts`

Mounted in `/home/usign/.temp/mvfds/backend/src/routes/index.ts` as `router.use("/group-carts", groupCartRoutes)`.

| Method | Endpoint | File | Change | Auth & Purpose |
| :--- | :--- | :--- | :---: | :--- |
| `GET` | `/api/group-carts/preview/:inviteCode` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Public (rate-limited). Returns non-sensitive join preview (restaurant name/logo, host first name, status, deadline, participant count/max) for `/group/join/:code` before login. |
| `POST` | `/api/group-carts` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Customer only. Create a new `GroupCart` for 1 approved open restaurant, optional deadline, optional per-person cap (Taka), optional `copyFromPersonalCart: boolean`. |
| `GET` | `/api/group-carts/mine` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Customer only. List group carts hosted or joined by current user. |
| `GET` | `/api/group-carts/:inviteCode` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Authenticated participant only. Returns full authoritative `GroupCart` state (with host-redacted address/payment fields for guests), frozen pricing/shares, and server timestamp for drift-free countdowns. |
| `POST` | `/api/group-carts/:inviteCode/join` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Customer only + dedicated join rate limiter (15 attempts / 15 min per user/IP). Atomically adds user if `status === 'OPEN'`, not past deadline, and under `maxParticipants` (default 12). Idempotent if already a participant. |
| `POST` | `/api/group-carts/:inviteCode/leave` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Non-host participant only, while `OPEN`. Removes participant and their items atomically. |
| `DELETE` | `/api/group-carts/:inviteCode/participants/:userId` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Host only, while `OPEN`. Removes a participant (not host) and all of their items. |
| `POST` | `/api/group-carts/:inviteCode/items` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Participant only, while `OPEN` and before deadline. Validates menu item, variants, addons against DB, enforces per-person cap on item subtotal, adds/merges item under caller's `userId`, resets caller's `ready` status to `false`. |
| `PATCH` | `/api/group-carts/:inviteCode/items/:itemId` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Item owner only, while `OPEN`. Updates quantity/special instructions, re-enforces per-person cap, resets owner's `ready` to `false`. |
| `DELETE` | `/api/group-carts/:inviteCode/items/:itemId` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Item owner OR Host, while `OPEN`. Removes item; resets item owner's `ready` to `false`. |
| `PATCH` | `/api/group-carts/:inviteCode/ready` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Participant only, while `OPEN`. Sets caller's `isReady` (`true` / `false`). |
| `PATCH` | `/api/group-carts/:inviteCode/settings` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Host only, while `OPEN`. Updates deadline or per-person cap (validates cap >= highest current participant subtotal, or warns/rejects). |
| `POST` | `/api/group-carts/:inviteCode/lock` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Host only. Atomic `OPEN → LOCKED` transition (requires >= 1 item in cart). |
| `POST` | `/api/group-carts/:inviteCode/unlock` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Host only. Atomic `LOCKED → OPEN` transition **only** before any payment has started (extends deadline if deadline already passed, or requires new future deadline). |
| `POST` | `/api/group-carts/:inviteCode/checkout/quote` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Host only, while `LOCKED`. Computes live server-authoritative delivery quote via `deliveryService.quoteDelivery`, coupon + campaign discount, tax, and exact paisa split preview per participant without starting payment yet. |
| `POST` | `/api/group-carts/:inviteCode/checkout/start` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Host only, while `LOCKED`. Validates delivery address, re-verifies delivery quote & coupon/campaign, validates `paymentMode` (`host_pays` \| `split_bill`) and optional `hostPaymentMethod` (if `host_pays` + COD, validates availability & places immediately; otherwise freezes pricing & `GroupPaymentShare` records, sets `paymentDeadlineAt = now + paymentWindowMinutes`, transitions `LOCKED → AWAITING_PAYMENT`). |
| `POST` | `/api/group-carts/:inviteCode/shares/:shareId/pay/initiate` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Share owner OR Host (covering an unpaid share), while `AWAITING_PAYMENT` and before `paymentDeadlineAt`. Validates online method (blocks COD in `split_bill`), atomically acquires share payment lock / idempotency key, creates `PaymentSession` with `purpose: 'group_order_payment'`. |
| `POST` | `/api/group-carts/:inviteCode/cancel` | `groupCart.routes.ts` / `groupCart.controller.ts` | **New** | Host only, while `OPEN | LOCKED | AWAITING_PAYMENT`. Atomically transitions to `CANCELLED`, refunds every paid share via `paymentProvider.refund()`, notifies all participants. |

### 2.2 Existing Backend Routes & Controllers Audit (All 22 Route Modules)

| Route Module | Endpoints | Controller File(s) | Change Needed | What Changes & Why |
| :--- | :--- | :--- | :---: | :--- |
| `routes/index.ts` | All `/api/*` mounts | `/home/usign/.temp/mvfds/backend/src/routes/index.ts` | **Modify** | Mount `router.use("/group-carts", groupCartRoutes)`. |
| `order.routes.ts` | `POST /`, `POST /from-cart`, `GET /`, `GET /:orderId`, `PATCH /:orderId/cancel`, `POST /:orderId/reorder` | `/home/usign/.temp/mvfds/backend/src/controllers/order.controller.ts` | **Modify** | **Do not modify `createOrder` or `createOrderFromCart`.** Update `getOrders` to include placed group orders where `participantIds: authReq.user._id`. Update `getOrderById` to allow participants to view order status + own share receipt while redacting host's full address (`street`, `apartment`, `coordinates`) and other participants' payment details. Keep `cancelOrder` strictly host-only (`customerId === authReq.user._id`) and if a placed group order is cancelled while `PAID`, refund all paid group shares via `groupPaymentService.refundPlacedGroupOrder()`. |
| `payment.routes.ts` | `GET /methods`, `POST /session*`, `POST /verify-otp*`, `POST /resend-otp*`, `POST /confirm*`, `POST /process`, `GET /verify/:txnId`, `GET /wallet`, `POST /driver/cod-remit` | `/home/usign/.temp/mvfds/backend/src/controllers/payment.controller.ts` | **Modify** | Support `purpose: 'group_order_payment'` (with `groupCartId` & `groupShareId`) in `initiatePaymentSession` and `finalizePaymentFulfillment`: validate caller is share owner or host, verify share is still unpaid & group is `AWAITING_PAYMENT` before deadline, record transaction on `GroupPaymentShare` atomically, broadcast socket update, and trigger `tryFinalizeGroupOrder(groupCartId)` when all shares are paid (with automatic refund if payment completed milliseconds after expiry/cancel or availability re-check failure!). |
| `admin.routes.ts` | `GET /orders/:id`, `POST /orders/:id/cancel`, `POST /orders/:id/refund` (+ 75 other admin routes) | `/home/usign/.temp/mvfds/backend/src/controllers/admin.orders.controller.ts` | **Modify** | In `getOrderDetail`: attach `groupSummary` (mode + payment shares) when `order.groupCartId` exists. In `cancelOrder` & `issueRefund`: if order is a placed Split Bill order (`groupPaymentMode === 'split_bill'`), route full/proportional refunds to each paid `GroupPaymentShare`'s `PaymentTransaction` via `paymentProvider.refund()`. All other 75 admin routes: **None**. |
| `vendor.routes.ts` | `GET /orders`, `GET /orders/:orderId`, `PATCH /orders/:orderId/status` (+ 24 other vendor routes) | `/home/usign/.temp/mvfds/backend/src/controllers/vendor-order.controller.ts` | **Modify** | `getVendorOrders` & `getVendorOrderById` already return `items` (which will include `addedBy` and `groupCartId`/`groupParticipants` automatically). In `updateVendorOrderStatus`: when vendor updates status or cancels a placed group order, emit `orderStatusUpdate` to all `user:<participantId>` rooms, notify all participants, and if vendor cancels a paid group order, refund all paid group shares! All other 24 vendor routes: **None**. |
| `driver.routes.ts` | `GET /orders/available`, `GET /orders/active`, `POST /orders/:orderId/accept`, `PATCH /orders/:orderId/stage`, `PATCH /orders/:orderId/status` (+ 10 other driver routes) | `/home/usign/.temp/mvfds/backend/src/controllers/driver.controller.ts` | **Modify** | Include `groupCartId` in `getAvailableOrders` select list; emit `order:riderAssigned` and `orderStatusUpdate` to all group participants (`order.participantIds`) when rider accepts or completes delivery. All other 10 driver routes: **None**. |
| `orderChat.routes.ts` | `GET/POST /:orderId/messages`, `PATCH /:orderId/messages/read`, `PATCH /:orderId/eta` | `/home/usign/.temp/mvfds/backend/src/controllers/orderChat.controller.ts` | None | Remains host (`order.customerId`) ↔ vendor/driver only, preventing guest access to host-rider delivery coordination/address details. |
| `auth.routes.ts` | 16 auth routes | `/home/usign/.temp/mvfds/backend/src/controllers/auth.controller.ts` | None | Backend auth cookies/JWT already work; redirect preservation is handled cleanly on the frontend + Google OAuth already forwards `?next=`! |
| `cart.routes.ts` | 7 single-user cart routes | `/home/usign/.temp/mvfds/backend/src/controllers/cart.controller.ts` | None | Single-user cart untouched. |
| `delivery.routes.ts` | 13 quote/geocode/admin-delivery routes | `/home/usign/.temp/mvfds/backend/src/controllers/delivery.controller.ts` | None | Reused directly at service level (`deliveryService`). |
| `delivery-zone.routes.ts` | 3 vendor zone routes | `/home/usign/.temp/mvfds/backend/src/controllers/delivery-zone.controller.ts` | None | Unchanged. |
| `restaurantRoutes.ts` | 3 public restaurant routes | `/home/usign/.temp/mvfds/backend/src/controllers/restaurantController.ts` | None | Unchanged. |
| `menu.routes.ts` | 2 menu routes | `/home/usign/.temp/mvfds/backend/src/controllers/menu.controller.ts` | None | Unchanged. |
| `menu-item-features.routes.ts` | 3 compare/pairings/nutrition routes | `/home/usign/.temp/mvfds/backend/src/controllers/menu-item-features.controller.ts` | None | Unchanged. |
| `explore.routes.ts` | 6 explore routes | `/home/usign/.temp/mvfds/backend/src/controllers/explore.controller.ts` | None | Unchanged. |
| `user.routes.ts` | 18 user/address/pm routes | `/home/usign/.temp/mvfds/backend/src/controllers/user.controller.ts` | None | Unchanged. |
| `reservation.routes.ts` | 11 reservation routes | `/home/usign/.temp/mvfds/backend/src/controllers/reservation.controller.ts` | None | Unchanged. |
| `review.routes.ts` | 6 review routes | `/home/usign/.temp/mvfds/backend/src/controllers/review.controller.ts` | None | Host reviews delivered order as usual (see Section 5.4). |
| `notification.routes.ts` | 6 notification routes | `/home/usign/.temp/mvfds/backend/src/controllers/notification.controller.ts` | None | Reused directly via `createNotification()`. |
| `payout.routes.ts` | 8 payout routes | `/home/usign/.temp/mvfds/backend/src/controllers/payout.controller.ts` | None | Unchanged. |
| `support.routes.ts` | 8 support ticket routes | `/home/usign/.temp/mvfds/backend/src/controllers/support.controller.ts` | None | Unchanged. |
| `email.routes.ts` | 5 email preference/unsubscribe routes | `/home/usign/.temp/mvfds/backend/src/controllers/email.controller.ts` | None | Unchanged. |
| `campaign.routes.ts` | 4 admin campaign routes | `/home/usign/.temp/mvfds/backend/src/controllers/campaign.controller.ts` | None | `applyCampaigns()` reused by group cart pricing service. |
| `referral.routes.ts` | 3 referral routes | `/home/usign/.temp/mvfds/backend/src/controllers/referral.controller.ts` | None | Unchanged. |
| `contact.routes.ts` | 1 contact route | `/home/usign/.temp/mvfds/backend/src/controllers/contact.controller.ts` | None | Unchanged. |

---

## 3. Audit of Models, Services, Middleware, Sockets, Emails, Seed & Tests

### 3.1 Mongoose Models

| Model | File Path | Change | Details |
| :--- | :--- | :---: | :--- |
| **`GroupCart`** | `/home/usign/.temp/mvfds/backend/src/models/GroupCart.ts` | **New** | Authoritative group ordering session: inviteCode, hostId, restaurantId, status (`OPEN\|LOCKED\|AWAITING_PAYMENT\|PLACED\|CANCELLED\|EXPIRED`), participants[], items[], capPaisa, deadlineAt, paymentMode, paymentDeadlineAt, frozenPricing (in paisa), deliveryAddress, couponCode, orderId, version, lock/expiry metadata. Partial unique index on `inviteCode` among active groups (`OPEN`, `LOCKED`, `AWAITING_PAYMENT`). |
| **`GroupPaymentShare`** | `/home/usign/.temp/mvfds/backend/src/models/GroupPaymentShare.ts` | **New** | Per-participant frozen split record for `AWAITING_PAYMENT` → `PLACED`/`CANCELLED`/`EXPIRED`. Stores `groupCartId`, `participantUserId`, `paidByUserId`, exact paisa breakdown (`itemsSubtotalPaisa`, `discountPaisa`, `taxPaisa`, `deliveryFeePaisa`, `tipPaisa`, `totalPaisa`), `status` (`unpaid\|processing\|paid\|refunded\|waived`), `activeSessionId`, `transactionId`, `paymentMethod`, `paidAt`, `refundedAt`, `refundReason`. Unique index on `(groupCartId, participantUserId)` and unique sparse index on `transactionId`. |
| `Order` | `/home/usign/.temp/mvfds/backend/src/models/Order.ts` | **Modify** | Add optional additive fields: `groupCartId?: Types.ObjectId` (unique sparse index!), `groupInviteCode?: string`, `groupPaymentMode?: 'host_pays' \| 'split_bill'`, `participantIds?: Types.ObjectId[]` (indexed), `groupParticipants?: Array<{ userId, name, avatar }>`, and optional `addedBy?: { userId, name, avatar }` on `orderItemSchema`. **Leave `groupOrderId` completely untouched.** |
| `PaymentSession` | `/home/usign/.temp/mvfds/backend/src/models/PaymentSession.ts` | **Modify** | Add `'group_order_payment'` to `purpose` enum, and optional `groupCartId?: Types.ObjectId`, `groupShareId?: Types.ObjectId`. |
| `PaymentTransaction` | `/home/usign/.temp/mvfds/backend/src/models/PaymentTransaction.ts` | **Modify** | Add `'group_order_payment'` to `purpose` enum, and optional `groupCartId?: Types.ObjectId`, `groupShareId?: Types.ObjectId`. |
| All other 34 models (`Cart`, `User`, `Restaurant`, `MenuItem`, `Coupon`, `Campaign`, `DeliveryCampaign`, `DeliverySettings`, `Reservation`, `Review`, `Payout`, `AuditLog`, `Notification`, etc.) | `/home/usign/.temp/mvfds/backend/src/models/` | None | Reused as-is without schema changes. |

### 3.2 Services & Background Workers

| Service | File Path | Change | Details |
| :--- | :--- | :---: | :--- |
| **`group-pricing.service.ts`** | `/home/usign/.temp/mvfds/backend/src/services/group-order/group-pricing.service.ts` | **New** | Pure deterministic integer-paisa calculator: Taka ↔ paisa conversion, per-person subtotal, coupon + campaign discount validation, delivery quote integration (`deliveryService`), 5% tax, tip, and largest-remainder proportional share allocation with exact sum invariant. |
| **`group-cart.service.ts`** | `/home/usign/.temp/mvfds/backend/src/services/group-order/group-cart.service.ts` | **New** | Core state machine & concurrency orchestration: unambiguous 6-char invite code generator, atomic item/participant mutations, cap enforcement, lock/unlock, checkout freeze, payment initiation/completion hooks, availability & restaurant-open re-check, idempotent single-order creation, and compensating multi-share refund runner. |
| **`group-order-scheduler.ts`** | `/home/usign/.temp/mvfds/backend/src/services/group-order/group-order-scheduler.ts` | **New** | Restart-safe background worker (started in `/home/usign/.temp/mvfds/backend/src/index.ts`, polling every 5 seconds + immediate boot sweep + lazy on-read/on-write enforcement) that: (a) auto-locks `OPEN` groups past `deadlineAt` (or expires them if empty), and (b) expires `AWAITING_PAYMENT` groups past `paymentDeadlineAt` and refunds all paid shares idempotently. |
| `payment.provider.ts` | `/home/usign/.temp/mvfds/backend/src/services/payment/payment.provider.ts` | **Modify** | Pass `groupCartId` and `groupShareId` through `createSession` / `processPayment` to `PaymentSession` & `PaymentTransaction`, make `refund()` paisa-safe (`Math.round((txn.refundedAmount + amount) * 100) / 100`), and keep `logDevOtp()` strictly intact. |
| `delivery.service.ts` | `/home/usign/.temp/mvfds/backend/src/services/delivery/delivery.service.ts` | None | Reused directly (`quoteDelivery` + `verifyQuoteIntegrity`). |
| `domain-events.ts` | `/home/usign/.temp/mvfds/backend/src/services/domain-events/domain-events.ts` | **Modify** | Add `onGroupOrderPlaced`, `onGroupOrderCancelledOrExpired`, and `onGroupSharePaid` hooks to fan out DB notifications and transactional emails without blocking requests. |
| `email.types.ts` + templates | `/home/usign/.temp/mvfds/backend/src/services/email/` | **Modify** | Reuse existing `ORDER_PLACED_CUSTOMER`, `ORDER_VENDOR_NEW_ORDER`, `ORDER_CANCELLED`, and `ORDER_REFUND_ISSUED` email events for placed/cancelled/refunded group orders so all 34 existing email fixtures and tests remain green (plus optional participant share receipt email data). |

### 3.3 Middleware, Validation & Config

| File | Path | Change | Details |
| :--- | :--- | :---: | :--- |
| `constants.ts` | `/home/usign/.temp/mvfds/backend/src/config/constants.ts` | **Modify** | Add `GROUP_ORDER` config constants (`MAX_PARTICIPANTS = 12`, `DEFAULT_PAYMENT_WINDOW_MIN = 15`, `INVITE_CODE_LENGTH = 6`, `INVITE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"`) and `RATE_LIMITS.GROUP_JOIN`. |
| `groupCart.validation.ts` | `/home/usign/.temp/mvfds/backend/src/validations/groupCart.validation.ts` | **New** | Zod schemas for create, settings, join, add/update item, ready toggle, checkout quote/start, share pay initiate, cancel. |
| `auth.middleware.ts`, `validation.middleware.ts`, `error.middleware.ts`, `sanitize.middleware.ts` | `/home/usign/.temp/mvfds/backend/src/middleware/` | None | Reused directly. |

### 3.4 Socket.IO Events

File: `/home/usign/.temp/mvfds/backend/src/socket.ts`

| Event | Direction | Authorization / Room | Payload & Behavior |
| :--- | :--- | :--- | :--- |
| `joinGroupCartRoom` | Client → Server | Verifies authenticated user is an active participant (`participants.userId === userId`) or host of the `GroupCart` by `inviteCode`. Joins `groupCart:<INVITE_CODE>`. Emits `groupCart:accessDenied` if unauthorized. | Only verified participants may join. |
| `leaveGroupCartRoom` | Client → Server | Leaves `groupCart:<INVITE_CODE>`. | Cleanup on unmount. |
| `groupCart:updated` | Server → Room (`groupCart:<CODE>`) | Broadcast after every committed REST mutation (join, leave, kick, item add/edit/remove, ready toggle, settings change, lock/unlock, checkout started, share paid, placed, cancelled, expired). | `{ inviteCode, version, status, eventType, actorId, timestamp }`. Clients update or refetch full role-scoped view from `GET /api/group-carts/:inviteCode` (guarantees privacy redaction—host address & others' payment details are never broadcast over the shared room!). |
| `groupCart:removed` | Server → `user:<removedUserId>` | Sent when host removes a participant so their screen exits cleanly. | `{ inviteCode, reason }`. |
| `orderStatusUpdate` / `order:riderAssigned` | Server → `user:<participantId>` + `order:<orderId>` | Existing events extended: `canAccessOrder` in `socket.ts` allows `order.participantIds` to join `order:<orderId>` for live tracking/status updates. | Reuses existing payloads. |

*Design note for privacy*: Because all participants share room `groupCart:<inviteCode>`, **the socket broadcast never includes the host's full delivery address or anyone's payment method/transaction details**. Clients receive the lightweight version/state delta signal and refetch their personalized, privacy-scoped snapshot via `GET /api/group-carts/:inviteCode` (or receive safe public fields only).

### 3.5 Seed Scripts & Tests

| File | Path | Change | Details |
| :--- | :--- | :---: | :--- |
| `seed.ts` | `/home/usign/.temp/mvfds/scripts/seed.ts` | **Modify** | Add idempotent Order Together fixtures (guarded by local/test DB check): 1 host (`host.group@seed.com` or existing `customer@seed.com`) + 3+ dedicated participants (`guest1@seed.com`, `guest2@seed.com`, `guest3@seed.com`), items with clear prices for cap testing, and sample `GroupCart` + `GroupPaymentShare` + `Order` documents in each state (`OPEN`, `LOCKED`, `AWAITING_PAYMENT`, `PLACED`, `CANCELLED`, `EXPIRED`). |
| `group-pricing.test.ts` | `/home/usign/.temp/mvfds/backend/tests/group-pricing.test.ts` | **New** | Unit tests for paisa conversion, proportional tax/delivery/discount splitting, largest-remainder rounding, zero-item participant shares, cap math. |
| `group-order.integration.test.ts` | `/home/usign/.temp/mvfds/backend/tests/group-order.integration.test.ts` | **New** | Real MongoDB + HTTP/service integration tests covering all state transitions, RBAC/privacy, cap enforcement, expiry/refund, and **concurrency race tests** (simultaneous adds, add racing lock, double-click pay, two users paying same share, last payment racing expiry). |
| `check-group-order-integrity.ts` | `/home/usign/.temp/mvfds/scripts/check-group-order-integrity.ts` | **New** | Standalone DB integrity verifier (Phase 4) failing with non-zero exit code on all 7 required invariants. |

---

## 4. Architecture Specification: Data Model, State Machine, Money Math & Contracts

### 4.1 Data Models

#### `GroupCart` (`/home/usign/.temp/mvfds/backend/src/models/GroupCart.ts`)
```ts
export enum GroupCartStatus {
  OPEN = "OPEN",
  LOCKED = "LOCKED",
  AWAITING_PAYMENT = "AWAITING_PAYMENT",
  PLACED = "PLACED",
  CANCELLED = "CANCELLED",
  EXPIRED = "EXPIRED",
}

export type GroupPaymentMode = "host_pays" | "split_bill";

// Key fields:
{
  inviteCode: string;            // 6 chars from "23456789ABCDEFGHJKLMNPQRSTUVWXYZ" (no 0/O/1/I)
  hostId: ObjectId;              // ref: User
  restaurantId: ObjectId;        // ref: Restaurant (strictly 1 restaurant per GroupCart)
  restaurantName: string;
  status: GroupCartStatus;       // default: "OPEN"
  version: number;               // monotonically incremented on every atomic mutation
  maxParticipants: number;       // default: 12 (configurable 2..20)
  perPersonCapPaisa?: number;    // optional integer paisa cap on each person's item subtotal (excl. fees/tax)
  deadlineAt?: Date;             // optional auto-lock deadline
  lockedAt?: Date;
  lockedBy?: "host" | "deadline";

  participants: Array<{
    userId: ObjectId;            // ref: User
    name: string;
    avatar?: string;
    isHost: boolean;
    isReady: boolean;            // reset to false whenever this user's items change
    joinedAt: Date;
  }>;

  items: Array<{
    _id: ObjectId;               // stable itemId for PATCH/DELETE
    addedByUserId: ObjectId;     // ref: User
    addedByName: string;
    addedByAvatar?: string;
    menuItemId: ObjectId;        // ref: MenuItem
    name: string;
    image?: string;
    unitPricePaisa: number;      // base price in paisa (server-verified from MenuItem)
    quantity: number;            // >= 1
    variants: Array<{ variantId?: ObjectId; name: string; pricePaisa: number }>;
    addons: Array<{ addonId?: ObjectId; name: string; pricePaisa: number }>;
    lineTotalPaisa: number;      // (unitPricePaisa + sum(variants) + sum(addons)) * quantity
    specialInstructions?: string;
    addedAt: Date;
  }>;

  // Populated when host starts checkout (LOCKED -> AWAITING_PAYMENT or direct COD placement)
  paymentMode?: GroupPaymentMode;
  paymentWindowMinutes: number;  // default: 15 (configurable via env/request within bounds)
  paymentStartedAt?: Date;
  paymentDeadlineAt?: Date;
  couponCode?: string;
  specialInstructions?: string;
  deliveryAddress?: {
    street: string;
    apartment?: string;
    area: string;
    district: string;
    coordinates: { latitude: number; longitude: number };
  };
  frozenPricing?: {
    subtotalPaisa: number;
    couponDiscountPaisa: number;
    campaignDiscountPaisa: number;
    totalDiscountPaisa: number;
    taxPaisa: number;
    deliveryFeeOriginalPaisa: number;
    deliveryFeeDiscountPaisa: number;
    deliveryFeeChargedPaisa: number;
    tipPaisa: number;
    grandTotalPaisa: number;
    deliveryDistanceKm: number;
    deliveryDurationMin: number;
    deliveryRouteProvider: string;
    deliveryIsEstimate: boolean;
    deliveryCampaignSnapshot?: {
      campaignId?: ObjectId;
      name?: string;
      label?: string;
      waivedAmount?: number;
    };
    appliedCouponId?: ObjectId;
  };

  orderId?: ObjectId;            // ref: Order (set once upon PLACED)
  finalizingLockAt?: Date;       // atomic single-finalizer lease to prevent duplicate order creation
  cancelReason?: string;
  cancelledBy?: ObjectId;
  cancelledAt?: Date;
  expiredAt?: Date;
  placedAt?: Date;
}
```

**Indexes on `GroupCart`**:
1. `{ inviteCode: 1 }` with `unique: true`, `partialFilterExpression: { status: { $in: ["OPEN", "LOCKED", "AWAITING_PAYMENT"] } }` — guarantees **unique invite codes across all active groups** at the DB layer.
2. `{ "participants.userId": 1, createdAt: -1 }` — fast `GET /api/group-carts/mine`.
3. `{ status: 1, deadlineAt: 1 }` — fast restart-safe scheduler sweep for `OPEN` deadlines.
4. `{ status: 1, paymentDeadlineAt: 1 }` — fast restart-safe scheduler sweep for `AWAITING_PAYMENT` windows.

#### `GroupPaymentShare` (`/home/usign/.temp/mvfds/backend/src/models/GroupPaymentShare.ts`)
```ts
export type GroupShareStatus = "unpaid" | "processing" | "paid" | "refunded" | "waived";

{
  groupCartId: ObjectId;         // ref: GroupCart
  participantUserId: ObjectId;   // ref: User (whose items this share represents; host in host_pays)
  participantName: string;
  participantAvatar?: string;

  // Frozen exact paisa breakdown (invariant: itemsSubtotal - discount + tax + deliveryFee + tip === totalPaisa)
  itemsSubtotalPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  deliveryFeePaisa: number;
  tipPaisa: number;
  totalPaisa: number;

  status: GroupShareStatus;      // "waived" if itemsSubtotalPaisa === 0 && totalPaisa === 0
  paidByUserId?: ObjectId;       // participantUserId OR hostId (when host covers a share)
  paidByName?: string;
  paymentMethod?: string;        // card | bkash | nagad | rocket | upay (or cash_on_delivery in host_pays)
  activeSessionId?: string;      // currently in-flight PaymentSession.sessionId
  activeSessionLockUntil?: Date; // atomic claim guard preventing two people paying the same share concurrently
  transactionId?: string;        // unique sparse ref to PaymentTransaction.transactionId
  paidAt?: Date;
  refundedAt?: Date;
  refundReason?: string;
}
```

**Indexes on `GroupPaymentShare`**:
1. `{ groupCartId: 1, participantUserId: 1 }` (`unique: true`) — one share per participant per group.
2. `{ transactionId: 1 }` (`unique: true, sparse: true`) — prevents duplicate transaction binding.
3. `{ groupCartId: 1, status: 1 }` — fast unpaid-share count checks.

**New Index on `Order`**:
- `{ groupCartId: 1 }` (`unique: true, sparse: true`) — **database-level guarantee that a `GroupCart` can produce at most one `Order`**.
- `{ participantIds: 1, createdAt: -1 }` — fast `GET /api/orders` including participated group orders.

---

### 4.2 State Machine & Legal Transitions

```mermaid
stateDiagram-v2
    [*] --> OPEN : Host creates GroupCart
    OPEN --> LOCKED : Host locks (>=1 item) OR deadlineAt reached (>=1 item)
    OPEN --> EXPIRED : deadlineAt reached (0 items)
    OPEN --> CANCELLED : Host cancels

    LOCKED --> OPEN : Host unlocks (only before payment starts)
    LOCKED --> AWAITING_PAYMENT : Host starts checkout (Online Host-Pays OR Split Bill)
    LOCKED --> PLACED : Host starts checkout (Host-Pays COD, items/store verified)
    LOCKED --> CANCELLED : Host cancels OR availability check fails on COD

    AWAITING_PAYMENT --> PLACED : All non-zero shares PAID & final availability/store check passes
    AWAITING_PAYMENT --> CANCELLED : Host cancels OR final availability/store check fails (refund all paid shares)
    AWAITING_PAYMENT --> EXPIRED : paymentDeadlineAt reached with >=1 unpaid share (refund all paid shares)

    PLACED --> [*]
    CANCELLED --> [*]
    EXPIRED --> [*]
```

Every transition is executed by an atomic `GroupCart.findOneAndUpdate({ _id, status: expectedCurrentStatus, ... }, { $set: { status: nextStatus, ... }, $inc: { version: 1 } })`. Any caller racing a transition receives `409 Conflict` with the current state.

---

### 4.3 Exact Paisa Money Calculation & Largest-Remainder Worked Example

#### Rules
1. Convert all Taka inputs to integer paisa: `toPaisa(taka) = Math.round(taka * 100)`.
2. For each participant $i$ with item subtotal $s_i$:
   - If $s_i = 0$ (no items), participant owes **0 paisa** (`status: 'waived'`) and is excluded from splitting.
   - Let $S = \sum_{i \in P^+} s_i > 0$ be the combined item subtotal of active participants $P^+$.
3. Order-level totals (computed identically to `order.controller.ts` using existing server services):
   - `couponDiscountPaisa` + `campaignDiscountPaisa` = `totalDiscountPaisa` (clamped $\le S$).
   - `deliveryFeeChargedPaisa` = `toPaisa(quote.feeCharged)` from `deliveryService.quoteDelivery` using `(S - totalDiscountPaisa) / 100` (never hardcoded; respects `minFee >= 10` and `DeliveryCampaign` waivers).
   - `taxPaisa` = `Math.round(S * 0.05)` (matches existing `Math.round(subtotal * 0.05 * 100) / 100`).
   - `tipPaisa` = `toPaisa(tipAmount)` (host optional tip, default 0).
   - `grandTotalPaisa` = `S - totalDiscountPaisa + taxPaisa + deliveryFeeChargedPaisa + tipPaisa`.
4. **Proportional Allocation with Largest-Remainder (Hamilton) Rounding**:
   - Helper `allocateProportional(poolPaisa, weights)` computes for each participant $i$:
     - exact quota $q_i = \frac{\text{poolPaisa} \times w_i}{\sum w}$
     - base $\lfloor q_i \rfloor$, remainder $r_i = (\text{poolPaisa} \times w_i) \bmod (\sum w)$ (exact integer modulo — zero floating-point error!)
     - leftover $L = \text{poolPaisa} - \sum \lfloor q_i \rfloor$
     - sort tie-breaks deterministically by `(remainder desc, weight desc, userId asc)` and add `+1 paisa` to the top $L$ participants.
   - Apply `allocateProportional` independently to each shared pool using weights $w_i = s_i$:
     - `discount_i = allocateProportional(totalDiscountPaisa, s)`
     - `tax_i = allocateProportional(taxPaisa, s)`
     - `delivery_i = allocateProportional(deliveryFeeChargedPaisa, s)`
     - `tip_i = allocateProportional(tipPaisa, s)`
   - Participant total: `total_i = s_i - discount_i + tax_i + delivery_i + tip_i`.
   - **Invariant proof**:
     $$\sum_{i} \text{total}_i = \sum s_i - \sum \text{discount}_i + \sum \text{tax}_i + \sum \text{delivery}_i + \sum \text{tip}_i = S - D + T + F + \text{Tip} = \text{grandTotalPaisa}$$
     Exact to the last paisa!

#### Worked Example (3 Ordering Participants + 1 Zero-Item Participant)
Suppose **Restaurant A** has 4 participants:
- **Host (Alice)**: ৳350.00 (`35,000 paisa`)
- **Guest 1 (Bob)**: ৳250.00 (`25,000 paisa`)
- **Guest 2 (Carol)**: ৳100.00 (`10,000 paisa`)
- **Guest 3 (Dave)**: ৳0.00 (`0 paisa` — joined but added nothing)

Order-level numbers:
- Combined subtotal $S = 70,000$ paisa (৳700.00)
- Coupon `SAVE100`: `totalDiscountPaisa = 10,000` (৳100.00)
- Tax (5% of ৳700): `taxPaisa = 3,500` (৳35.00)
- Delivery fee from OSRM quote: `deliveryFeeChargedPaisa = 4,000` (৳40.00)
- Tip: `tipPaisa = 0`
- **Order Grand Total**: $70{,}000 - 10{,}000 + 3{,}500 + 4{,}000 = \mathbf{67{,}500\text{ paisa}}$ (**৳675.00**)

Proportional allocation (weights: Alice `35000`, Bob `25000`, Carol `10000`, total `70000`; ratios `5/10`, `25/70 = 5/14`, `1/7`):

| Participant | Items (paisa) | Discount (pool `10,000`) | Tax (pool `3,500`) | Delivery (pool `4,000`) | Total (paisa) | Display (৳) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Alice** (50.00%) | 35,000 | 5,000 (`rem 0`) | 1,750 (`rem 0`) | 2,000 (`rem 0`) | **33,750** | **৳337.50** |
| **Bob** (35.71%) | 25,000 | 3,571 (`rem 30000`) | 1,250 (`rem 0`) | 1,429 (`rem 40000` → +1) | **24,108** | **৳241.08** |
| **Carol** (14.29%) | 10,000 | 1,429 (`rem 40000` → +1) | 500 (`rem 0`) | 571 (`rem 30000`) | **9,642** | **৳96.42** |
| **Dave** (0%) | 0 | 0 | 0 | 0 | **0** (`waived`) | **৳0** |
| **Sum** | **70,000** | **10,000** | **3,500** | **4,000** | **67,500** | **৳675.00** |

Check: `33,750 + 24,108 + 9,642 + 0 = 67,500` paisa = **exact ৳675.00** (`0` paisa discrepancy).

---

### 4.4 API Response Shapes & Privacy Redaction

`GET /api/group-carts/:inviteCode` returns:
- `groupCart`: full metadata, `serverNow` ISO string (so timers ignore client clock skew), `participants`, `items`, `frozenPricing` (when locked/awaiting/placed), `orderId`.
  - **Privacy filter**: For non-host participants, `deliveryAddress` is projected to `{ area, district }` only (`street`, `apartment`, `coordinates` stripped).
- `shares`: array of participant shares.
  - **Privacy filter**: Each share includes `participantUserId`, `participantName`, `status`, `itemsSubtotalPaisa`, `discountPaisa`, `taxPaisa`, `deliveryFeePaisa`, `tipPaisa`, `totalPaisa`, `paidByUserId`, `paidByName`, `paidAt`. **Sensitive payment details (`paymentMethod`, `transactionId`, `last4`) are included ONLY for shares where `participantUserId === me || paidByUserId === me` (and never exposed to other participants).**
- `mySummary`: caller's current item subtotal, remaining cap headroom (`perPersonCapPaisa - mySubtotalPaisa`), `isHost`, `isReady`, `myShare`.

---

### 4.5 Concurrency, Race Conditions & Standalone MongoDB Strategy

Because local MongoDB (`8.2.12`) runs as a **standalone node** (no replica set), we cannot use multi-document transactions. Instead, we guarantee linearizable safety for all 5 required race scenarios using single-document atomic conditional updates, unique indexes, and compensating actions:

1. **Simultaneous item adds (same or different participants)**:
   - Adding an item uses a single atomic `GroupCart.findOneAndUpdate` guarded by `{ _id, status: "OPEN", $or: [{ deadlineAt: null }, { deadlineAt: { $gt: now } }] }` AND an aggregation/pipeline or optimistic retry on `version` (up to 5 retries on version conflict) so per-person cap (`sum(myItems) + newItem <= perPersonCapPaisa`) is verified against the exact version being written. Two simultaneous adds by the same participant that together exceed the cap cannot both succeed—the second retries, sees the updated subtotal, and is rejected with `400 CAP_EXCEEDED`.
2. **Add racing Lock**:
   - `addItem` requires `status: "OPEN"`; `lock` atomically updates `{ _id, status: "OPEN", "items.0": { $exists: true } } -> { $set: { status: "LOCKED" }, $inc: { version: 1 } }`. Whichever atomic write commits first wins; if Lock wins, Add fails cleanly with `409 GROUP_LOCKED`.
3. **Double-click Pay (same user, same share)**:
   - Client generates a deterministic or per-attempt `idempotencyKey` (and `Button loading` disables UI).
   - Server checks `PaymentSession` idempotency AND atomically claims the `GroupPaymentShare` with `{ _id: shareId, status: "unpaid", $or: [{ activeSessionLockUntil: null }, { activeSessionLockUntil: { $lt: now } }, { activeSessionId: existingIdempotentSessionId }] }`. Duplicate concurrent clicks return the existing active session or `409 SHARE_PAYMENT_IN_PROGRESS`.
4. **Two people paying the same share (participant + host covering simultaneously)**:
   - The same atomic claim on `GroupPaymentShare` (`status: "unpaid"`, setting `status: "processing"`, `activeSessionId`, `activeSessionLockUntil = now + 4min`, `paidByUserId = callerId`) ensures **only one payer can hold an active session for that share at a time**. The other caller immediately receives `409 SHARE_PAYMENT_IN_PROGRESS`. If the first payer's OTP fails or session expires, `activeSessionLockUntil` clears (or lapses) and the share returns to `unpaid`.
5. **Last payment racing Expiry (or Host Cancel)**:
   - `expireGroupCart` / `cancelGroupCart` atomically flips `GroupCart` from `{ status: "AWAITING_PAYMENT" }` to `EXPIRED` / `CANCELLED`.
   - `onSharePaymentConfirmed` atomically marks the share `paid` (guarded by `status: { $in: ["unpaid", "processing"] }`), then checks `GroupCart.status`.
   - **If `GroupCart` already flipped to `EXPIRED` or `CANCELLED`**, `onSharePaymentConfirmed` immediately runs compensating `paymentProvider.refund(transactionId, amount, "Group order expired/cancelled during payment")` and marks the share `refunded`!
   - **If `GroupCart` is still `AWAITING_PAYMENT`** and `unpaidCount === 0`, the finalizer atomically acquires `{ _id, status: "AWAITING_PAYMENT", orderId: null, finalizingLockAt: null }` → sets `finalizingLockAt: now` (single-finalizer lease!). Only the winning worker re-checks restaurant open status & item availability, creates the single `Order` (enforced by unique sparse index `{ groupCartId: 1 }` on `Order`), and flips `GroupCart.status = "PLACED"` + `orderId`. If the availability/open check fails, it flips `GroupCart.status = "CANCELLED"`, refunds ALL `paid` shares via `paymentProvider.refund()`, and broadcasts the exact reason.
   - **Crash / restart safety**: On server startup (and every 5s), `group-order-scheduler.ts` sweeps:
     - `OPEN` groups with `deadlineAt <= now` → locks (if has items) or expires (if 0 items).
     - `AWAITING_PAYMENT` groups with `paymentDeadlineAt <= now` → marks `EXPIRED` and refunds all `paid` shares (and any late-arriving `paid` share on an `EXPIRED`/`CANCELLED` group is also picked up and refunded by the sweep!).
     - Stale `finalizingLockAt > 60s` without `orderId` → safely resumes finalization or cancels+refunds.

*(Note: If you later switch MongoDB to a single-node replica set (`mongod --replSet rs0`), this atomic + idempotent design continues working seamlessly without modification.)*

---

## 5. Impact Analysis on Existing Features

1. **Coupons & Auto-Applied Campaigns**:
   - Host may apply one coupon code on `GroupCart` before checkout starts; validated with the exact same `Coupon` rules (`isActive`, `validFrom/To`, `usageLimit`, `perUserLimit` for host, `minOrderAmount` against combined group subtotal, `applicableRestaurants`).
   - `applyCampaigns(hostId, restaurantId, combinedSubtotal, isFirstOrder, hostTier)` evaluates platform campaigns once for the group order.
   - Coupon `usedCount` / `usedBy` is incremented **only when the `Order` is actually created (`PLACED`)**, so cancelled/expired group carts never consume a customer's coupon!
2. **Delivery Fee & Free Delivery Campaigns**:
   - Calls `deliveryService.quoteDelivery` + `deliveryService.verifyQuoteIntegrity` directly (zero hardcoded fees or free-delivery thresholds).
   - Frozen quote is stored on `GroupCart.frozenPricing` and copied verbatim into `Order.deliveryFeeOriginal`, `deliveryFeeDiscount`, `deliveryFeeCharged`, `deliveryCampaignSnapshot`, `deliveryDistanceKm`, `deliveryDurationMin`, `deliveryRouteProvider`, `deliveryIsEstimate`.
   - Rider earnings remain strictly `deliveryFeeOriginal + tipAmount`.
3. **Payments & Refunds**:
   - Reuses `LocalPaymentProvider` (including console OTP logging) and `UnifiedPaymentModal`.
   - Host Pays All (COD): creates `Order` immediately after availability re-check (`paymentStatus: 'pending'`, `paymentMethod: 'cash_on_delivery'`).
   - Host Pays All (Online): creates 1 `GroupPaymentShare` for the host at 100% total; kitchen receives `Order` only after OTP/payment succeeds.
   - Split Bill: online methods only (`card`, `bkash`, `nagad`, `rocket`, `upay`); each paid share writes its own `PaymentTransaction` (`purpose: 'group_order_payment'`). Once placed, all `PaymentTransaction` records are back-linked with `orderId` for clean admin auditing.
   - Refunds before placement (cancel, expiry, availability failure): iterates all `GroupPaymentShare` with `status === 'paid'` and calls `paymentProvider.refund(share.transactionId, share.totalPaisa / 100, reason)`, marking each share `refunded`.
   - Refunds after placement (host cancel while pending/confirmed, vendor cancel, admin cancel/refund): refunds each paid share's `PaymentTransaction` proportionally (or 100% on full cancel).
4. **Reviews & Driver Ratings**:
   - Existing `POST /api/reviews` and `POST /api/driver/ratings` check `order.customerId === authReq.user._id`.
   - Keeping reviews and driver ratings **host-only** (1 order = 1 restaurant review + 1 rider rating) prevents a single group order from artificially inflating restaurant/driver review counts while keeping existing review uniqueness indexes intact.
5. **Vendor Revenue & Rider Earnings**:
   - A placed group order creates **exactly one `Order`** (`customerId = hostId`, `subtotal = groupSubtotal`).
   - When the rider marks it `DELIVERED`, existing `applyOrderDelivered(order.restaurantId, order.subtotal)` credits the vendor once, and `DriverProfile` accrues `deliveryFeeOriginal + tipAmount` once.
6. **Admin Reports & Audit Logs**:
   - `GET /api/admin/finance/revenue` aggregates `Order` documents, so GMV, commission, and delivery revenue include group orders automatically with zero double counting.
   - `GET /api/admin/finance/cod-reconciliation` only counts `paymentMethod: 'cash_on_delivery'`, so Split Bill orders never pollute COD reconciliation.
   - Every group lock, checkout start, payment confirmation, placement, cancellation, expiry, and refund writes to `AuditLog`.

---

## 6. Risks, Open Questions & Verified Baseline

### 6.1 Key Risks & Mitigations
1. **Standalone MongoDB without ACID multi-doc transactions**: Mitigated by single-document atomic conditional updates, unique indexes (`Order.groupCartId`, `GroupPaymentShare.(groupCartId, participantUserId)`, active `GroupCart.inviteCode`), and a restart-safe compensating refund sweep.
2. **Restaurant open-hours / item availability drift between Lock and Final Payment**: A menu item may go `out_of_stock` or the restaurant may close during the 15-minute payment window. Mitigated by re-checking `restaurant.isActive && restaurant.approvalStatus === 'approved' && !restaurant.isTemporarilyClosed` + operating hours + every `MenuItem` (`isAvailable`, `stockStatus === 'available'`, variants/addons still present, unchanged price check) right before releasing the `Order`; on failure, atomically cancel, refund all paid shares, and broadcast the exact failing item/reason to all participants.
3. **Price drift during `OPEN` phase**: If a vendor edits a menu item's price while a group cart is `OPEN`, the server recomputes item prices from `MenuItem` when freezing checkout (or rejects with a clear price-changed message if a participant's subtotal would now exceed the cap).
4. **Socket disconnects & stale client state**: Mitigated by never trusting socket events as sole state—on every `connect` / reconnect, the client re-joins `groupCart:<inviteCode>` and refetches `GET /api/group-carts/:inviteCode`.
5. **Playwright multi-browser availability (Phase 4)**: We should verify whether Chromium, Firefox, and WebKit Playwright binaries are installed in the environment before Phase 4 and report plainly if any browser binary needs installation or cannot run.

### 6.2 Open Questions for Your Approval
1. **Default & Bounds for Group Limits**: Plan proposes `maxParticipants = 12` (host can keep default), `paymentWindowMinutes = 15` (configurable via env `GROUP_PAYMENT_WINDOW_MINUTES` for fast automated tests), and deadline range `5 minutes` to `24 hours`. Confirm these defaults look good?
2. **Reviews on Placed Group Orders**: Plan keeps `POST /api/reviews` and `POST /api/driver/ratings` **host-only** (1 review per order, matching existing unique index on `(customerId, orderId)` and avoiding rating inflation). Would you like to keep host-only reviews, or allow every participant to review?
3. **Cap Reduction While Items Exist**: If the host lowers `perPersonCap` while the cart is `OPEN` below what a participant already has in the cart, should the server **reject the cap change** (cleanest, avoids silent item deletion) or allow it while blocking only *further* additions? Plan defaults to **rejecting** with a clear message naming the current highest participant subtotal.
4. **Single-User Cart Cleanup After Copy**: When the host starts a group order from `/cart` with *"Copy items from my cart"*, should those copied items be **removed** from the host's personal cart or **kept** in the personal cart? Plan defaults to **keeping** personal cart untouched so single-user cart behavior is unaffected (or clearing only if the host explicitly opts in).

### 6.3 Existing Baseline (Verified Before Any Code Changes)

All baseline commands were executed directly in `/home/usign/.temp/mvfds` on `2026-12-14`:

| Check | Command | Result |
| :--- | :--- | :--- |
| **MongoDB Topology** | `mongoose.connect(MONGODB_URI)` + `admin.command({ hello: 1 })` | Connected to `food-delivery-verify` (MongoDB `8.2.12`), **standalone (`setName: NONE`)**. |
| **Backend Typecheck** | `cd /home/usign/.temp/mvfds/backend && npm run type-check` | **PASS** (0 errors) |
| **Backend Build** | `cd /home/usign/.temp/mvfds/backend && npm run build` | **PASS** (0 errors) |
| **Backend Tests** | `cd /home/usign/.temp/mvfds/backend && npm test` | **PASS** (**44 / 44** passed, 0 failed, 0 skipped) |
| **Frontend Lint** | `cd /home/usign/.temp/mvfds/frontend && npm run lint` | **PASS** (0 errors, 12 pre-existing `react-hooks/exhaustive-deps` warnings) |
| **Frontend Typecheck** | `cd /home/usign/.temp/mvfds/frontend && npx tsc --noEmit` | **PASS** (0 errors) |
| **Frontend Build** | `cd /home/usign/.temp/mvfds/frontend && npm run build` | **PASS** (`vite build` succeeded in 15.53s, PWA 194 precached entries) |

---

**Phase 0 is complete. No source code has been modified. Stopping here to await your approval and answers to any open questions before starting Phase 1 (Backend).**
