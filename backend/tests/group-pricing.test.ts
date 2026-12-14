import test from "node:test";
import assert from "node:assert/strict";
import { GROUP_ORDER } from "../src/config/constants";
import {
  allocateProportional,
  computeParticipantBreakdowns,
  fromPaisa,
  toPaisa,
} from "../src/services/group-order/group-pricing.service";
import { generateInviteCode } from "../src/services/group-order/group-cart.service";
import { normaliseNextPath } from "../src/services/google-oauth.service";

test("toPaisa & fromPaisa convert BDT values accurately without float drift", () => {
  assert.equal(toPaisa(0), 0);
  assert.equal(toPaisa(19.99), 1999);
  assert.equal(toPaisa(337.5), 33750);
  assert.equal(fromPaisa(33750), 337.5);
  assert.equal(fromPaisa(1), 0.01);
  assert.throws(() => toPaisa(-5));
  assert.throws(() => toPaisa(Number.NaN));
});

test("allocateProportional: 3-way equal split of 100 paisa sums exactly to 100", () => {
  const res = allocateProportional(100, [
    { id: "u1", weight: 100 },
    { id: "u2", weight: 100 },
    { id: "u3", weight: 100 },
  ]);
  const values = [...res.values()];
  assert.equal(values.reduce((a, b) => a + b, 0), 100);
  // Deterministic tie-break: u1 gets 34, u2 and u3 get 33
  assert.equal(res.get("u1"), 34);
  assert.equal(res.get("u2"), 33);
  assert.equal(res.get("u3"), 33);
});

test("computeParticipantBreakdowns: matches worked example from ORDER_TOGETHER_PLAN.md", () => {
  const out = computeParticipantBreakdowns({
    participants: [
      { userId: "alice", name: "Alice", itemsSubtotalPaisa: 35000 },
      { userId: "bob", name: "Bob", itemsSubtotalPaisa: 25000 },
      { userId: "carol", name: "Carol", itemsSubtotalPaisa: 10000 },
      { userId: "dave", name: "Dave", itemsSubtotalPaisa: 0 },
    ],
    totalDiscountPaisa: 10000,
    taxPaisa: 3500,
    deliveryFeeChargedPaisa: 4000,
    tipPaisa: 0,
  });

  assert.equal(out.combinedSubtotalPaisa, 70000);
  assert.equal(out.grandTotalPaisa, 67500);

  const byId = new Map(out.breakdowns.map((b) => [b.participantUserId, b]));
  assert.equal(byId.get("alice")?.totalPaisa, 33750);
  assert.equal(byId.get("bob")?.totalPaisa, 24108);
  assert.equal(byId.get("carol")?.totalPaisa, 9642);
  assert.equal(byId.get("dave")?.totalPaisa, 0);
  assert.equal(byId.get("dave")?.isWaived, true);

  const sum = out.breakdowns.reduce((s, b) => s + b.totalPaisa, 0);
  assert.equal(sum, out.grandTotalPaisa);
});

test("computeParticipantBreakdowns: stress-tests prime divisors & odd paisa pools for zero rounding error", () => {
  const weights = [1111, 2223, 3337, 4441, 5557, 6661, 7773];
  const out = computeParticipantBreakdowns({
    participants: weights.map((w, idx) => ({
      userId: `user_${idx}`,
      name: `User ${idx}`,
      itemsSubtotalPaisa: w,
    })),
    totalDiscountPaisa: 777,
    taxPaisa: Math.round(weights.reduce((a, b) => a + b, 0) * 0.05),
    deliveryFeeChargedPaisa: 4700,
    tipPaisa: 133,
  });

  const sum = out.breakdowns.reduce((s, b) => s + b.totalPaisa, 0);
  assert.equal(sum, out.grandTotalPaisa);
  for (const b of out.breakdowns) {
    assert.equal(
      b.itemsSubtotalPaisa - b.discountPaisa + b.taxPaisa + b.deliveryFeePaisa + b.tipPaisa,
      b.totalPaisa,
    );
  }
});

test("generateInviteCode produces 6 unambiguous uppercase characters", () => {
  const allowed = new Set(GROUP_ORDER.INVITE_ALPHABET.split(""));
  for (let i = 0; i < 100; i++) {
    const code = generateInviteCode();
    assert.equal(code.length, 6);
    for (const ch of code) {
      assert.ok(allowed.has(ch), `Unexpected char ${ch} in ${code}`);
    }
    assert.ok(!/[01OI]/.test(code), `Ambiguous character found in ${code}`);
  }
});

test("normaliseNextPath rejects open redirects and allows safe internal relative paths", () => {
  assert.equal(normaliseNextPath("/group/join/AB23CD"), "/group/join/AB23CD");
  assert.equal(normaliseNextPath("/group/AB23CD?tab=items"), "/group/AB23CD?tab=items");
  assert.equal(normaliseNextPath("https://evil.com/phish"), "/");
  assert.equal(normaliseNextPath("//evil.com/phish"), "/");
  assert.equal(normaliseNextPath("/\\evil.com"), "/");
  assert.equal(normaliseNextPath("javascript:alert(1)"), "/");
  assert.equal(normaliseNextPath("/group\r\nSet-Cookie: x=1"), "/");
  assert.equal(normaliseNextPath(""), "/");
  assert.equal(normaliseNextPath(undefined), "/");
});
