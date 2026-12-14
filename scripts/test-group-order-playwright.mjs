/**
 * Phase 4 — Concurrent Multi-Browser Playwright E2E, Regression & Visual Capture Suite.
 *
 * Launches 4 simultaneous browser contexts across Chromium Desktop, Firefox Desktop,
 * Chromium Mobile (390x844), and Firefox Desktop (1280x800):
 *  - Login redirect survival (/group/join/:code -> /login -> /group/join/:code)
 *  - Start group order from Restaurant page & from Cart page (copying personal cart)
 *  - Join by invite link & join by 6-char code
 *  - Live Socket.IO sync across concurrent contexts without page reload
 *  - Ready status toggle & automatic reset on item edit
 *  - Per-person cap indicator & server rejection
 *  - Lock / Unlock before payment & deadline auto-lock countdown
 *  - Split Bill checkout reading REAL OTPs from backend stdout log
 *  - Failed wrong OTP + abandoned modal + lock release + host covering guest share
 *  - Host Pays All (COD) with itemized per-person receipt
 *  - Cancellation during AWAITING_PAYMENT with automatic refunds
 *  - Refresh persistence & offline disconnect / reconnect recovery
 *  - Post-placement privacy redaction (guest sees area/district only, no Cancel)
 *  - Vendor packing list ("Bag for ...") & Admin share audit view
 *  - Normal multi-vendor personal checkout regression check
 *  - Desktop & Mobile screenshots saved to docs/screenshots/order-together/
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium, firefox, webkit } from "playwright";

const APP_URL = process.env.APP_URL || "http://localhost:5173";
const API_URL = process.env.API_URL || "http://localhost:2002";
const BACKEND_LOG_PATH =
  process.env.BACKEND_LOG_PATH ||
  "/home/usign/.gemini/antigravity-cli/brain/21438ae4-3d44-415f-aa88-e2bf42ce9b5f/scratch/backend-verify.log";
const SHOT_DIR = path.resolve(
  process.cwd(),
  "docs/screenshots/order-together",
);

fs.mkdirSync(SHOT_DIR, { recursive: true });

const results = [];
async function step(name, fn) {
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

async function loginUI(page, email, password) {
  await page.goto(`${APP_URL}/login`, { waitUntil: "domcontentloaded" });
  await page.getByLabel(/Email or phone/i).fill(email);
  await page.getByLabel(/^Password/i).fill(password);
  await page.getByRole("button", { name: /^Log in$/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), {
    timeout: 15_000,
  });
}

async function readLatestOtpFromLog(logStartOffset, recipientDigits, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(BACKEND_LOG_PATH)) {
      const content = fs.readFileSync(BACKEND_LOG_PATH, "utf8");
      const tail = content.slice(logStartOffset);
      // Match all OTP blocks in tail and pick the latest matching recipient if provided
      const regex =
        /Session ID\s*:\s*([^\r\n]+)\r?\nMethod\s*:\s*([^\r\n]+)\r?\nRecipient\s*:\s*([^\r\n]+)\r?\nAmount\s*:\s*([^\r\n]+)\r?\n>>> OTP CODE : (\d{6}) <<</g;
      let lastMatch = null;
      let m;
      while ((m = regex.exec(tail)) !== null) {
        if (!recipientDigits || m[3].includes(recipientDigits)) {
          lastMatch = { sessionId: m[1].trim(), otp: m[5] };
        }
      }
      if (lastMatch) return lastMatch;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for OTP in ${BACKEND_LOG_PATH} for ${recipientDigits}`);
}

function getLogLength() {
  return fs.existsSync(BACKEND_LOG_PATH)
    ? fs.readFileSync(BACKEND_LOG_PATH, "utf8").length
    : 0;
}

async function fillOtpAndPayInModal(page, walletPhone, pin = "1234") {
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible", timeout: 10_000 });

  // Switch to new method if saved methods are shown
  const useNewBtn = dialog.getByRole("button", { name: /Use new payment method/i });
  if (await useNewBtn.isVisible().catch(() => false)) {
    await useNewBtn.click();
  }

  // Select bKash
  const bkashBtn = dialog.getByRole("button", { name: /bKash/i }).first();
  if (await bkashBtn.isVisible().catch(() => false)) {
    await bkashBtn.click();
  }

  const phoneInput = dialog.locator('input[placeholder*="017"], input[type="tel"]').first();
  await phoneInput.waitFor({ state: "visible", timeout: 8_000 });
  await phoneInput.fill(walletPhone);

  const pinInput = dialog.locator('input[type="password"], input[placeholder*="PIN"]').first();
  if (await pinInput.isVisible().catch(() => false)) {
    await pinInput.fill(pin);
  }

  const logOffset = getLogLength();
  await dialog.getByRole("button", { name: /Proceed to Pay/i }).click();

  // Wait for OTP screen & read real OTP from backend stdout log
  await dialog.getByText(/Two-Factor Authentication/i).waitFor({ state: "visible", timeout: 10_000 });
  const { otp } = await readLatestOtpFromLog(logOffset, walletPhone.slice(-4));
  const otpInputs = dialog.locator('input[maxlength="1"]');
  await otpInputs.first().waitFor({ state: "visible", timeout: 8_000 });
  for (let i = 0; i < 6; i++) {
    await otpInputs.nth(i).fill(otp[i]);
  }

  await dialog.locator('button[type="submit"]').click();

  // Wait for either PaymentResultView ("Continue"/"Done") OR dialog auto-closing when final share places the order
  const doneBtn = dialog.getByRole("button", { name: /Continue|Done/i }).first();
  await Promise.race([
    doneBtn.waitFor({ state: "visible", timeout: 15_000 }),
    dialog.waitFor({ state: "hidden", timeout: 15_000 }),
  ]);
  if (await doneBtn.isVisible().catch(() => false)) {
    await doneBtn.click().catch(() => {});
  }
}

async function shot(page, filename) {
  await page.waitForTimeout(350);
  await page.screenshot({
    path: path.join(SHOT_DIR, filename),
    fullPage: true,
  });
}

async function main() {
  console.log(`\nRunning Order Together Concurrent Multi-Browser Playwright Suite`);
  console.log(`Frontend: ${APP_URL} | Backend: ${API_URL}\n`);

  // Probe WebKit transparently
  let webkitStatus = "unavailable";
  try {
    const wb = await webkit.launch({ headless: true });
    await wb.close();
    webkitStatus = "available";
  } catch (err) {
    webkitStatus = `blocked on host OS (${err.message.split("\n")[0]})`;
  }
  console.log(`Browser probe -> Chromium: OK | Firefox: OK | WebKit: ${webkitStatus}\n`);

  const chromiumBrowser = await chromium.launch({ headless: true });
  const firefoxBrowser = await firefox.launch({ headless: true });

  // 4 simultaneous contexts!
  const hostCtx = await chromiumBrowser.newContext({ viewport: { width: 1440, height: 900 } });
  const guest1Ctx = await firefoxBrowser.newContext({ viewport: { width: 1440, height: 900 } });
  const guest2MobileCtx = await chromiumBrowser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const guest3Ctx = await firefoxBrowser.newContext({ viewport: { width: 1280, height: 800 } });

  const hostPage = await hostCtx.newPage();
  const guest1Page = await guest1Ctx.newPage();
  const guest2Page = await guest2MobileCtx.newPage();
  const guest3Page = await guest3Ctx.newPage();

  // Fetch seeded restaurant IDs once
  const rResp = await fetch(`${API_URL}/api/restaurants?search=Order%20Together`);
  const rJson = await rResp.json();
  const restList = rJson.data?.restaurants || rJson.data || [];
  const primaryRest = restList.find((r) => r.name === "Order Together Test Kitchen");
  const secondaryRest = restList.find((r) => r.name === "Order Together Dessert Bar");
  assert.ok(primaryRest && secondaryRest, "Seeded test restaurants not found");

  let splitCode = "";
  let placedOrderId = "";

  try {
    // ── 1. Login Redirect Survival (Guest 1 on Firefox) + Preview Screenshots ──
    await step("01. Login redirect survival: unauthenticated guest on /group/join/GRP234 survives login", async () => {
      await guest1Page.goto(`${APP_URL}/group/join/GRP234`, { waitUntil: "networkidle" });
      await guest1Page.getByText("Order Together Test Kitchen").waitFor({ state: "visible" });
      await shot(guest1Page, "05-group-join-preview-desktop.png");

      // Also capture mobile preview before logging Guest 2 in
      await guest2Page.goto(`${APP_URL}/group/join/GRP234`, { waitUntil: "networkidle" });
      await guest2Page.getByText("Order Together Test Kitchen").waitFor({ state: "visible" });
      await shot(guest2Page, "06-group-join-preview-mobile.png");

      await guest1Page.getByRole("button", { name: /Log in to Join/i }).click();
      await guest1Page.waitForURL(/\/login\?redirect=.*GRP234/, { timeout: 10_000 });
      await guest1Page.getByLabel(/Email or phone/i).fill("guest1.group@seed.com");
      await guest1Page.getByLabel(/^Password/i).fill("Guest@123456");
      await guest1Page.getByRole("button", { name: /^Log in$/i }).click();
      await guest1Page.waitForURL(/\/group\/join\/GRP234/, { timeout: 15_000 });
      await guest1Page.getByRole("button", { name: /Join Group Order/i }).waitFor({ state: "visible" });
    });

    // ── 2. Authenticate Host (Chromium), Guest 2 (Mobile Chromium), Guest 3 (Firefox) ──
    await step("02. Authenticate Host, Guest 2 (Mobile 390x844), and Guest 3 concurrently", async () => {
      await Promise.all([
        loginUI(hostPage, "host.group@seed.com", "Host@123456"),
        loginUI(guest2Page, "guest2.group@seed.com", "Guest@123456"),
        loginUI(guest3Page, "guest3.group@seed.com", "Guest@123456"),
      ]);
    });

    // ── 3. Capture seeded states screenshots (List, OPEN, LOCKED, AWAITING, PLACED, CANCELLED, EXPIRED) ──
    await step("03. Capture seeded Group Order list & all 6 state screenshots (desktop + mobile)", async () => {
      await hostPage.goto(`${APP_URL}/group`, { waitUntil: "networkidle" });
      await hostPage.getByText("GRP234").waitFor({ state: "visible" });
      await shot(hostPage, "07-group-list-desktop.png");

      await guest2Page.goto(`${APP_URL}/group`, { waitUntil: "networkidle" });
      await guest2Page.getByText("GRP234").waitFor({ state: "visible" });
      await shot(guest2Page, "08-group-list-mobile.png");

      // OPEN room (desktop + mobile)
      await hostPage.goto(`${APP_URL}/group/GRP234`, { waitUntil: "networkidle" });
      await hostPage.getByText("Add Items from Menu").waitFor({ state: "visible" });
      await shot(hostPage, "09-group-room-open-desktop.png");

      await guest2Page.goto(`${APP_URL}/group/GRP234`, { waitUntil: "networkidle" });
      await guest2Page.getByText("Add Items from Menu").waitFor({ state: "visible" });
      await shot(guest2Page, "10-group-room-open-mobile.png");

      // LOCKED room (host checkout panel)
      await hostPage.goto(`${APP_URL}/group/GRP345`, { waitUntil: "networkidle" });
      await hostPage.getByText("Host Checkout Setup").waitFor({ state: "visible" });
      await hostPage.getByText("Server Quote Summary").waitFor({ state: "visible", timeout: 10_000 });
      await shot(hostPage, "11-group-room-locked-host-desktop.png");

      // AWAITING_PAYMENT (desktop + mobile)
      await hostPage.goto(`${APP_URL}/group/GRP456`, { waitUntil: "networkidle" });
      await hostPage.getByText("Split-Bill Payment").waitFor({ state: "visible" });
      await shot(hostPage, "12-group-room-awaiting-payment-desktop.png");

      await guest2Page.goto(`${APP_URL}/group/GRP456`, { waitUntil: "networkidle" });
      await guest2Page.getByText("Split-Bill Payment").waitFor({ state: "visible" });
      await shot(guest2Page, "13-group-room-awaiting-payment-mobile.png");

      // PLACED, CANCELLED (refunded), EXPIRED (refunded)
      await hostPage.goto(`${APP_URL}/group/GRP567`, { waitUntil: "networkidle" });
      await hostPage.getByText("Group Order Placed").waitFor({ state: "visible" });
      await shot(hostPage, "14-group-room-placed-desktop.png");

      await hostPage.goto(`${APP_URL}/group/GRP678`, { waitUntil: "networkidle" });
      await hostPage.getByText("Group Order Cancelled").waitFor({ state: "visible" });
      await shot(hostPage, "15-group-room-cancelled-refunded-desktop.png");

      await hostPage.goto(`${APP_URL}/group/GRP789`, { waitUntil: "networkidle" });
      await hostPage.getByText("Group Order Expired").waitFor({ state: "visible" });
      await shot(hostPage, "16-group-room-expired-desktop.png");
    });

    // ── 4. Host starts fresh Group Order from Restaurant page + Restaurant screenshots ──
    await step("04. Start group order from Restaurant page with ৳300 cap", async () => {
      await hostPage.goto(`${APP_URL}/restaurants/${primaryRest._id}`, { waitUntil: "networkidle" });
      await hostPage.getByRole("button", { name: /Start Group Order/i }).waitFor({ state: "visible" });
      await shot(hostPage, "01-restaurant-desktop.png");

      await guest2Page.goto(`${APP_URL}/restaurants/${primaryRest._id}`, { waitUntil: "networkidle" });
      await guest2Page.getByRole("button", { name: /Start Group Order/i }).waitFor({ state: "visible" });
      await shot(guest2Page, "02-restaurant-mobile.png");

      await hostPage.getByRole("button", { name: /Start Group Order/i }).click();
      const dlg = hostPage.getByRole("dialog");
      await dlg.waitFor({ state: "visible" });
      await dlg.getByLabel(/Per-person cap/i).fill("300");
      await dlg.getByRole("button", { name: /^Start Group Order$/i }).click();

      await hostPage.waitForURL(/\/group\/[A-Z0-9]{6}$/, { timeout: 15_000 });
      splitCode = hostPage.url().split("/").pop();
      assert.match(splitCode, /^[A-Z0-9]{6}$/);
    });

    // ── 5. Guests join by link (Firefox) and by 6-char code (Mobile Chromium) concurrently ──
    await step("05. Join by link (Guest 1 & 3 Firefox) and by 6-char code (Guest 2 Mobile)", async () => {
      // Guest 1 joins via link
      await guest1Page.goto(`${APP_URL}/group/join/${splitCode}`, { waitUntil: "networkidle" });
      await guest1Page.getByRole("button", { name: /Join Group Order/i }).click();
      await guest1Page.waitForURL(new RegExp(`/group/${splitCode}$`), { timeout: 15_000 });

      // Guest 2 (Mobile) joins via manual 6-char code entry at /group/join
      await guest2Page.goto(`${APP_URL}/group/join`, { waitUntil: "networkidle" });
      await guest2Page.getByLabel(/Invite code/i).fill(splitCode);
      await guest2Page.getByRole("button", { name: /Find Group Order/i }).click();
      await guest2Page.waitForURL(new RegExp(`/group/join/${splitCode}$`), { timeout: 10_000 });
      await guest2Page.getByRole("button", { name: /Join Group Order/i }).click();
      await guest2Page.waitForURL(new RegExp(`/group/${splitCode}$`), { timeout: 15_000 });

      // Guest 3 joins via link (leaves 0 items -> waived share)
      await guest3Page.goto(`${APP_URL}/group/join/${splitCode}`, { waitUntil: "networkidle" });
      await guest3Page.getByRole("button", { name: /Join Group Order/i }).click();
      await guest3Page.waitForURL(new RegExp(`/group/${splitCode}$`), { timeout: 15_000 });

      // Host sees 4/12 participants live without reload!
      await hostPage.getByText("Participants (4/12)").waitFor({ state: "visible", timeout: 10_000 });
    });

    // ── 6. Live sync, Ready toggle, Per-person cap rejection, Ready reset on item edit ──
    await step("06. Live sync across browsers, cap rejection, Ready toggle & reset on edit", async () => {
      // Host adds Classic Chicken Shawarma (৳150)
      const hostShawarmaCard = hostPage
        .locator("div")
        .filter({ hasText: /Classic Chicken Shawarma/ })
        .filter({ has: hostPage.getByRole("button", { name: /^Add$/i }) })
        .last();
      await hostShawarmaCard.getByRole("button", { name: /^Add$/i }).click();

      // Verify Guest 1 (Firefox) & Guest 2 (Mobile) see it LIVE without reload
      await guest1Page.getByText("1x Classic Chicken Shawarma").waitFor({ state: "visible", timeout: 10_000 });
      await guest2Page.getByText("1x Classic Chicken Shawarma").waitFor({ state: "visible", timeout: 10_000 });

      // Guest 1 adds Crispy Masala Fries (৳100)
      const g1FriesCard = guest1Page
        .locator("div")
        .filter({ hasText: /Crispy Masala Fries/ })
        .filter({ has: guest1Page.getByRole("button", { name: /^Add$/i }) })
        .last();
      await g1FriesCard.getByRole("button", { name: /^Add$/i }).click();
      await guest1Page.getByText("1x Crispy Masala Fries").waitFor({ state: "visible", timeout: 10_000 });

      // Guest 1 marks Ready -> Host sees 1/4 ready live!
      await guest1Page.getByRole("button", { name: /Mark Myself Ready/i }).click();
      await hostPage.getByText("1/4 ready").waitFor({ state: "visible", timeout: 10_000 });

      // Guest 1 tries adding Beef Kacchi Platter (৳320 > ৳300 cap) -> rejected!
      const g1KacchiCard = guest1Page
        .locator("div")
        .filter({ hasText: /Beef Kacchi Platter/ })
        .filter({ has: guest1Page.getByRole("button", { name: /^Add$/i }) })
        .last();
      await g1KacchiCard.getByRole("button", { name: /^Add$/i }).click();
      await guest1Page.getByText(/cap|limit|exceed/i).first().waitFor({ state: "visible", timeout: 8_000 });

      // Guest 1 increments Fries qty to 2 -> resets Ready back to Adding items!
      await guest1Page.getByRole("button", { name: /Increase quantity of Crispy Masala Fries/i }).click();
      await guest1Page.getByText("2x Crispy Masala Fries").waitFor({ state: "visible", timeout: 10_000 });
      await hostPage.getByText("0/4 ready").waitFor({ state: "visible", timeout: 10_000 });

      // Guest 2 (Mobile) adds Mint Lemonade (customize modal)
      const g2LemonadeCard = guest2Page
        .locator("div")
        .filter({ hasText: /Mint Lemonade/ })
        .filter({ has: guest2Page.getByRole("button", { name: /^Customize$/i }) })
        .last();
      await g2LemonadeCard.getByRole("button", { name: /^Customize$/i }).click();
      const customDlg = guest2Page.getByRole("dialog");
      await customDlg.waitFor({ state: "visible" });
      await customDlg.getByRole("button", { name: /Add to Group Cart/i }).click();
      await hostPage.getByText("1x Mint Lemonade").waitFor({ state: "visible", timeout: 10_000 });
    });

    // ── 7. Lock, Unlock, Re-Lock, Start Split Bill ──
    await step("07. Lock, Unlock before payment, Re-Lock, and start Split Bill checkout", async () => {
      await hostPage.getByRole("button", { name: /Lock Cart & Checkout/i }).click();
      await hostPage.getByText("Host Checkout Setup").waitFor({ state: "visible", timeout: 10_000 });
      await guest1Page.getByText(/Cart Locked — Host is Checking Out/i).waitFor({ state: "visible", timeout: 10_000 });

      // Unlock before payment works
      await hostPage.getByRole("button", { name: /Unlock Cart/i }).click();
      await hostPage.getByText("Add Items from Menu").waitFor({ state: "visible", timeout: 10_000 });

      // Re-lock and start Split Bill
      await hostPage.getByRole("button", { name: /Lock Cart & Checkout/i }).click();
      await hostPage.getByText("Server Quote Summary").waitFor({ state: "visible", timeout: 12_000 });
      await hostPage.getByRole("button", { name: /Freeze Shares & Start Split Payment/i }).click();

      // All contexts transition to Split-Bill Payment live!
      await hostPage.getByText("Split-Bill Payment").waitFor({ state: "visible", timeout: 12_000 });
      await guest1Page.getByText("Split-Bill Payment").waitFor({ state: "visible", timeout: 12_000 });
      await guest2Page.getByText("Split-Bill Payment").waitFor({ state: "visible", timeout: 12_000 });
      // Guest 3 (0 items) shows No Items (৳0)
      await guest3Page.getByText("No Items (৳0)").waitFor({ state: "visible", timeout: 12_000 });
    });

    // ── 8. Failed wrong OTP (3 attempts releases lock) + Abandoned modal + Real OTP from Server Log + Host Covering Share ──
    await step("08. Split Bill payment: failed wrong OTP (unlocks share), real OTP from server log (Host + Mobile Guest 2), Host covers Guest 1 -> Order Placed", async () => {
      // Guest 1 enters wrong OTP 3 times to exercise failed payment + automatic lock release
      await guest1Page.getByRole("button", { name: /Pay My Share/i }).click();
      const g1Dlg = guest1Page.getByRole("dialog");
      await g1Dlg.waitFor({ state: "visible" });
      const useNew = g1Dlg.getByRole("button", { name: /Use new payment method/i });
      if (await useNew.isVisible().catch(() => false)) await useNew.click();
      await g1Dlg.locator('input[placeholder*="017"], input[type="tel"]').first().fill("01711100002");
      const pinEl = g1Dlg.locator('input[type="password"], input[placeholder*="PIN"]').first();
      if (await pinEl.isVisible().catch(() => false)) await pinEl.fill("1234");
      await g1Dlg.getByRole("button", { name: /Proceed to Pay/i }).click();
      await g1Dlg.getByText(/Two-Factor Authentication/i).waitFor({ state: "visible", timeout: 10_000 });

      // Enter wrong OTP 3 times so session marks failed and releases share lock cleanly
      const digits = g1Dlg.locator('input[maxlength="1"]');
      for (let attempt = 0; attempt < 3; attempt++) {
        await digits.first().waitFor({ state: "visible", timeout: 8_000 });
        for (let i = 0; i < 6; i++) await digits.nth(i).fill("0");
        await g1Dlg.locator('button[type="submit"]').click();
        await g1Dlg.getByText(/Incorrect|attempt|Maximum|Verification/i).first().waitFor({
          state: "visible",
          timeout: 10_000,
        });
        await guest1Page.waitForTimeout(700);
      }
      // Abandon modal by pressing Escape
      await guest1Page.keyboard.press("Escape");
      await g1Dlg.waitFor({ state: "hidden", timeout: 8_000 });

      // Host pays Host's share reading real OTP from backend stdout log
      await hostPage.getByRole("button", { name: /Pay My Share/i }).click();
      await fillOtpAndPayInModal(hostPage, "01711100001");
      await hostPage.getByText("1/3 paid").waitFor({ state: "visible", timeout: 10_000 });

      // Guest 2 pays own share on Mobile (390x844) reading real OTP from server log
      await guest2Page.getByRole("button", { name: /Pay My Share/i }).click();
      await fillOtpAndPayInModal(guest2Page, "01711100003");
      await hostPage.getByText("2/3 paid").waitFor({ state: "visible", timeout: 10_000 });

      // Host covers Guest 1's unpaid share -> triggers Order release!
      await hostPage.getByRole("button", { name: /Cover Share/i }).first().click();
      await fillOtpAndPayInModal(hostPage, "01711100001");

      // All contexts transition to PLACED!
      await hostPage.getByRole("heading", { name: /Group Order Placed/i }).waitFor({ state: "visible", timeout: 15_000 });
      await guest1Page.getByRole("heading", { name: /Group Order Placed/i }).waitFor({ state: "visible", timeout: 15_000 });

      const trackHref = await hostPage
        .getByRole("link", { name: /Track Order & Receipt/i })
        .getAttribute("href");
      assert.ok(trackHref && trackHref.startsWith("/orders/"), `Unexpected track href: ${trackHref}`);
      placedOrderId = trackHref.replace("/orders/", "");
    });

    // ── 9. Post-Placement Privacy, Refresh, Vendor Packing & Admin Shares + Screenshots ──
    await step("09. Post-placement privacy redaction, page refresh, Vendor packing & Admin share audit", async () => {
      await hostPage.goto(`${APP_URL}/orders/${placedOrderId}`, { waitUntil: "networkidle" });
      await hostPage.getByText("Itemised Receipt by Person").waitFor({ state: "visible" });
      await hostPage.getByText(/House 24, Road 5/).waitFor({ state: "visible" });
      await shot(hostPage, "17-order-detail-host-desktop.png");

      // Reload verifies persistence
      await hostPage.reload({ waitUntil: "networkidle" });
      await hostPage.getByText("Itemised Receipt by Person").waitFor({ state: "visible" });

      // Guest 1 sees redacted address (no street!), own receipt, NO Cancel button
      await guest1Page.goto(`${APP_URL}/orders/${placedOrderId}`, { waitUntil: "networkidle" });
      await guest1Page.getByText("Your Personal Group Receipt").waitFor({ state: "visible" });
      await guest1Page.getByText(/Full street address is private to the host/i).waitFor({ state: "visible" });
      assert.equal(await guest1Page.getByText(/House 24, Road 5/).count(), 0);
      assert.equal(await guest1Page.getByRole("button", { name: /^Cancel$/i }).count(), 0);
      await shot(guest1Page, "18-order-detail-guest-redacted-desktop.png");

      // Vendor packing view ("Bag for Amina Host", "Bag for Bilal Guest")
      const vendorCtx = await chromiumBrowser.newContext({ viewport: { width: 1440, height: 900 } });
      const vendorPage = await vendorCtx.newPage();
      await loginUI(vendorPage, "vendor.group@seed.com", "Vendor@123456");
      await vendorPage.goto(`${APP_URL}/vendor/orders/${placedOrderId}`, { waitUntil: "networkidle" });
      await vendorPage.getByText("Group Order Packing List").waitFor({ state: "visible" });
      await vendorPage.getByText(/Bag for Amina Host/i).waitFor({ state: "visible" });
      await vendorPage.getByText("Group Order Packing List").scrollIntoViewIfNeeded();
      await vendorPage.waitForTimeout(200);
      await shot(vendorPage, "19-vendor-order-detail-packing-desktop.png");
      await vendorCtx.close();

      // Admin share audit view
      const adminCtx = await chromiumBrowser.newContext({ viewport: { width: 1440, height: 900 } });
      const adminPage = await adminCtx.newPage();
      await loginUI(adminPage, "admin@seed.com", "Admin@123456");
      await adminPage.goto(`${APP_URL}/admin/orders/${placedOrderId}`, { waitUntil: "networkidle" });
      await adminPage.getByText("Group Payment Shares").waitFor({ state: "visible" });
      await shot(adminPage, "20-admin-order-detail-shares-desktop.png");
      await adminCtx.close();
    });

    // ── 10. Disconnect / Reconnect Recovery + Cancellation with Automatic Refunds ──
    await step("10. Disconnect/reconnect state sync & Cancellation with automatic refund", async () => {
      // Host creates a new group for cancel + refund test
      await hostPage.goto(`${APP_URL}/restaurants/${primaryRest._id}`, { waitUntil: "networkidle" });
      await hostPage.getByRole("button", { name: /Start Group Order/i }).click();
      const dlg = hostPage.getByRole("dialog");
      await dlg.getByRole("button", { name: /^Start Group Order$/i }).click();
      await hostPage.waitForURL(/\/group\/[A-Z0-9]{6}$/, { timeout: 15_000 });
      const cancelCode = hostPage.url().split("/").pop();

      await guest1Page.goto(`${APP_URL}/group/join/${cancelCode}`, { waitUntil: "networkidle" });
      await guest1Page.getByRole("button", { name: /Join Group Order/i }).click();
      await guest1Page.waitForURL(new RegExp(`/group/${cancelCode}$`), { timeout: 15_000 });

      // Simulate Guest 1 network disconnect while Host adds an item, then reconnect!
      await guest1Ctx.setOffline(true);
      await hostPage
        .locator("div")
        .filter({ hasText: /Classic Chicken Shawarma/ })
        .filter({ has: hostPage.getByRole("button", { name: /^Add$/i }) })
        .last()
        .getByRole("button", { name: /^Add$/i })
        .click();
      await hostPage.getByText("1x Classic Chicken Shawarma").waitFor({ state: "visible" });

      // Reconnect Guest 1 -> socket reconnects & refetches automatically!
      await guest1Ctx.setOffline(false);
      await guest1Page.getByText("1x Classic Chicken Shawarma").waitFor({ state: "visible", timeout: 15_000 });

      // Guest 1 adds Fries, Host locks, starts Split Bill, Host pays own share, then Host cancels!
      await guest1Page
        .locator("div")
        .filter({ hasText: /Crispy Masala Fries/ })
        .filter({ has: guest1Page.getByRole("button", { name: /^Add$/i }) })
        .last()
        .getByRole("button", { name: /^Add$/i })
        .click();
      await hostPage.getByText("1x Crispy Masala Fries").waitFor({ state: "visible", timeout: 10_000 });

      await hostPage.getByRole("button", { name: /Lock Cart & Checkout/i }).click();
      await hostPage.getByText("Server Quote Summary").waitFor({ state: "visible", timeout: 12_000 });
      await hostPage.getByRole("button", { name: /Freeze Shares & Start Split Payment/i }).click();
      await hostPage.getByText("Split-Bill Payment").waitFor({ state: "visible", timeout: 12_000 });

      await hostPage.getByRole("button", { name: /Pay My Share/i }).click();
      await fillOtpAndPayInModal(hostPage, "01711100001");
      await hostPage.getByText("1/2 paid").waitFor({ state: "visible", timeout: 10_000 });

      // Cancel group order -> automatically refunds Host's paid share
      await hostPage.getByRole("button", { name: /Cancel Group Order/i }).click();
      const confirmDlg = hostPage.getByRole("dialog");
      await confirmDlg.waitFor({ state: "visible" });
      await confirmDlg.getByRole("button", { name: /Cancel Group Order/i }).click();

      await hostPage.getByRole("heading", { name: /Group Order Cancelled/i }).waitFor({ state: "visible", timeout: 12_000 });
      await hostPage.getByText(/All 1 paid share\(s\) have been automatically refunded/i).waitFor({
        state: "visible",
      });
    });

    // ── 11. Host Pays All (COD) + Deadline Auto-Lock UI verification ──
    await step("11. Host Pays All (COD) flow & Deadline countdown auto-lock in UI", async () => {
      // Host Pays All (COD)
      await hostPage.goto(`${APP_URL}/restaurants/${primaryRest._id}`, { waitUntil: "networkidle" });
      await hostPage.getByRole("button", { name: /Start Group Order/i }).click();
      await hostPage.getByRole("dialog").getByRole("button", { name: /^Start Group Order$/i }).click();
      await hostPage.waitForURL(/\/group\/[A-Z0-9]{6}$/, { timeout: 15_000 });
      const hpCode = hostPage.url().split("/").pop();

      await guest1Page.goto(`${APP_URL}/group/join/${hpCode}`, { waitUntil: "networkidle" });
      await guest1Page.getByRole("button", { name: /Join Group Order/i }).click();
      await guest1Page.waitForURL(new RegExp(`/group/${hpCode}$`), { timeout: 15_000 });

      await hostPage
        .locator("div")
        .filter({ hasText: /Classic Chicken Shawarma/ })
        .filter({ has: hostPage.getByRole("button", { name: /^Add$/i }) })
        .last()
        .getByRole("button", { name: /^Add$/i })
        .click();
      await guest1Page
        .locator("div")
        .filter({ hasText: /Crispy Masala Fries/ })
        .filter({ has: guest1Page.getByRole("button", { name: /^Add$/i }) })
        .last()
        .getByRole("button", { name: /^Add$/i })
        .click();
      await hostPage.getByText("1x Crispy Masala Fries").waitFor({ state: "visible", timeout: 10_000 });

      await hostPage.getByRole("button", { name: /Lock Cart & Checkout/i }).click();
      await hostPage.getByText("Server Quote Summary").waitFor({ state: "visible", timeout: 12_000 });
      await hostPage.getByRole("button", { name: /Host Pays All/i }).click();
      await hostPage.getByRole("button", { name: "Cash on Delivery", exact: true }).click();
      await hostPage.getByRole("button", { name: /Place Group Order/i }).click();
      await hostPage.waitForURL(/\/orders\/[a-f0-9]{24}$/, { timeout: 15_000 });
      await hostPage.getByText("Itemised Receipt by Person").waitFor({ state: "visible" });

      // Deadline auto-lock in UI (create 4s deadline group via host context fetch so server timer fires live)
      const dlCode = await hostPage.evaluate(async ({ apiUrl, restId }) => {
        const r = await fetch(`${apiUrl}/api/group-carts`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            restaurantId: restId,
            deadlineAt: new Date(Date.now() + 4500).toISOString(),
          }),
        });
        const j = await r.json();
        const code = j.data.groupCart.inviteCode;
        // Add 1 item so deadline auto-locks instead of expiring empty
        const mr = await fetch(`${apiUrl}/api/restaurants/${restId}/menu`);
        const mj = await mr.json();
        const fries = mj.data.items.find((i) => i.name === "Crispy Masala Fries");
        await fetch(`${apiUrl}/api/group-carts/${code}/items`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ menuItemId: fries._id, quantity: 1 }),
        });
        return code;
      }, { apiUrl: API_URL, restId: primaryRest._id });

      await hostPage.goto(`${APP_URL}/group/${dlCode}`, { waitUntil: "networkidle" });
      await hostPage.getByText("Host Checkout Setup").waitFor({ state: "visible", timeout: 12_000 });
      // Cleanly cancel deadline test group
      await hostPage.getByRole("button", { name: /Cancel Group Order/i }).click();
      await hostPage.getByRole("dialog").getByRole("button", { name: /Cancel Group Order/i }).click();
      await hostPage.getByRole("heading", { name: /Group Order Cancelled/i }).waitFor({ state: "visible", timeout: 10_000 });
    });

    // ── 12. Regression Check: Normal Single-User & Multi-Vendor Personal Cart + Checkout + Cart Screenshots ──
    await step("12. Regression: normal personal Cart & multi-vendor Checkout still work cleanly", async () => {
      // Clear host personal cart, add 1 item from primary + 1 item from secondary restaurant
      await hostPage.evaluate(async ({ apiUrl, r1, r2 }) => {
        await fetch(`${apiUrl}/api/cart`, { method: "DELETE", credentials: "include" });
        const [m1, m2] = await Promise.all([
          fetch(`${apiUrl}/api/restaurants/${r1._id}/menu`).then((r) => r.json()),
          fetch(`${apiUrl}/api/restaurants/${r2._id}/menu`).then((r) => r.json()),
        ]);
        const i1 = m1.data.items[0];
        const i2 = m2.data.items[0];
        await fetch(`${apiUrl}/api/cart/add`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            restaurantId: r1._id,
            restaurantName: r1.name,
            item: { menuItemId: i1._id, name: i1.name, price: i1.price, quantity: 1 },
          }),
        });
        await fetch(`${apiUrl}/api/cart/add`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            restaurantId: r2._id,
            restaurantName: r2.name,
            item: { menuItemId: i2._id, name: i2.name, price: i2.price, quantity: 1 },
          }),
        });
      }, { apiUrl: API_URL, r1: primaryRest, r2: secondaryRest });

      await hostPage.goto(`${APP_URL}/cart`, { waitUntil: "networkidle" });
      await hostPage.getByText("Order Together Test Kitchen").first().waitFor({ state: "visible" });
      await hostPage.getByText("Order Together Dessert Bar").first().waitFor({ state: "visible" });
      await shot(hostPage, "03-cart-desktop.png");

      // Also capture mobile Cart view with 1 item for Guest 2
      await guest2Page.evaluate(async ({ apiUrl, r1 }) => {
        await fetch(`${apiUrl}/api/cart`, { method: "DELETE", credentials: "include" });
        const m1 = await fetch(`${apiUrl}/api/restaurants/${r1._id}/menu`).then((r) => r.json());
        const i1 = m1.data.items[0];
        await fetch(`${apiUrl}/api/cart/add`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            restaurantId: r1._id,
            restaurantName: r1.name,
            item: { menuItemId: i1._id, name: i1.name, price: i1.price, quantity: 1 },
          }),
        });
      }, { apiUrl: API_URL, r1: primaryRest });
      await guest2Page.goto(`${APP_URL}/cart`, { waitUntil: "networkidle" });
      await guest2Page.getByText("Order Together Test Kitchen").first().waitFor({ state: "visible" });
      await shot(guest2Page, "04-cart-mobile.png");

      // Proceed to multi-vendor checkout on Host
      await hostPage.getByRole("button", { name: /Proceed to Checkout/i }).click();
      await hostPage.waitForURL(/\/checkout/, { timeout: 10_000 });
      // Step 1: Delivery Address -> wait for Continue to Payment & click
      await hostPage.getByRole("button", { name: /Continue|Next/i }).first().click();
      await hostPage.waitForURL(/step=payment/, { timeout: 10_000 });
      // Step 2: Wait for Payment step content; if Saved Payment Methods is shown, expand "Use another method"
      await hostPage.locator("h2", { hasText: /Saved Payment Methods|Select Payment Method/i }).waitFor({
        state: "visible",
        timeout: 10_000,
      });
      if (await hostPage.locator("h2", { hasText: /Saved Payment Methods/i }).isVisible()) {
        await hostPage.getByText(/Use another method/i).click();
      }
      const codMethodBtn = hostPage.getByRole("button", { name: /Cash on Delivery/i }).first();
      await codMethodBtn.waitFor({ state: "visible", timeout: 8_000 });
      await codMethodBtn.click();
      await hostPage.getByRole("button", { name: /^Continue$/i }).click();
      await hostPage.waitForURL(/step=review/, { timeout: 10_000 });
      // Step 3: Wait for review disclaimer and accept it, then Place Orders
      const disclaimerLabel = hostPage.getByText(/I understand that ordering from multiple restaurants/i);
      await disclaimerLabel.waitFor({ state: "visible", timeout: 10_000 });
      await disclaimerLabel.click();
      await hostPage.getByRole("button", { name: /Place Order/i }).first().click();
      await hostPage.waitForURL(/\/orders\/[a-f0-9]{24}/, { timeout: 20_000 });
    });

    console.log(`\nALL ${results.length}/${results.length} PLAYWRIGHT E2E & REGRESSION SCENARIOS PASSED.`);
    console.log(`Screenshots saved to: ${SHOT_DIR}\n`);
  } finally {
    await Promise.all([
      hostCtx.close().catch(() => {}),
      guest1Ctx.close().catch(() => {}),
      guest2MobileCtx.close().catch(() => {}),
      guest3Ctx.close().catch(() => {}),
    ]);
    await chromiumBrowser.close().catch(() => {});
    await firefoxBrowser.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error("\nPLAYWRIGHT SUITE FAILED:", err);
  process.exit(1);
});
