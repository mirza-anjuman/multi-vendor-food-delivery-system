#!/usr/bin/env -S node -r ts-node/register
/**
 * Standalone database integrity verifier for "Order Together" (Group Orders).
 *
 * Usage:
 *   cd /home/usign/.temp/mvfds/backend && npx ts-node ../scripts/check-group-order-integrity.ts
 */
import path from "node:path";
import { createRequire } from "node:module";

const backendRequire = createRequire(
  path.resolve(__dirname, "../backend/package.json"),
);
backendRequire("dotenv/config");
const mongoose = backendRequire("mongoose") as typeof import("mongoose");

import { checkGroupOrderIntegrity } from "../backend/src/services/group-order/group-integrity.service";

function assertSafeLocalOrTestUri(uri: string): void {
  const isLocal =
    /^mongodb(\+srv)?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(uri) ||
    /test|verify|dev|local/i.test(uri);
  if (!isLocal) {
    console.error("ABORT: MONGODB_URI does not look like a local or test database.");
    process.exit(2);
  }
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error("ERROR: MONGODB_URI is not set.");
    process.exit(2);
  }
  assertSafeLocalOrTestUri(uri);

  await mongoose.connect(uri);
  try {
    const report = await checkGroupOrderIntegrity();
    console.log(
      `Checked ${report.checkedGroups} group carts, ${report.checkedShares} shares, ${report.checkedOrders} group orders.`,
    );
    if (!report.ok) {
      console.error(`INTEGRITY CHECK FAILED (${report.violations.length} violation(s)):`);
      for (const v of report.violations) {
        console.error(`  - [${v.code}] ${v.message}`);
      }
      process.exitCode = 1;
    } else {
      console.log("INTEGRITY CHECK PASSED: 0 violations.");
    }
  } finally {
    await mongoose.disconnect();
  }
}

void main();
