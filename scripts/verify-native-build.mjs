/**
 * Refuse to sync a web build into the iOS project unless it points at
 * production.
 *
 * `VITE_*` values are baked into `dist/` at build time. A build made without
 * them still runs, but it talks to `http://localhost:4000` and has no Stripe
 * key. App Review then can't sign in to anything, buy the subscription or
 * check out, and rejects the build under 2.1. This check runs inside
 * `npm run cap:sync`, before `cap sync` copies `dist/` into the app.
 *
 * Required in the bundle:
 *   - the production API host (default d2lvgalchu2nps.cloudfront.net;
 *     override with NARSIL_API_HOST)
 *   - a Supabase project URL
 *   - a live Stripe publishable key (pk_live_…)
 *
 * For a deliberate test build: SKIP_NATIVE_BUILD_CHECK=1 npm run cap:sync
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.SKIP_NATIVE_BUILD_CHECK === "1") {
  console.warn("[verify-native-build] skipped (SKIP_NATIVE_BUILD_CHECK=1)");
  process.exit(0);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const assetsDir = join(root, "dist", "assets");
if (!existsSync(assetsDir)) {
  console.error("[verify-native-build] dist/assets not found — run the build first");
  process.exit(1);
}

const bundle = readdirSync(assetsDir)
  .filter((f) => f.endsWith(".js"))
  .map((f) => readFileSync(join(assetsDir, f), "utf8"))
  .join("\n");

const apiHost = process.env.NARSIL_API_HOST || "d2lvgalchu2nps.cloudfront.net";
const problems = [];
if (!bundle.includes(apiHost)) {
  problems.push(
    `API host ${apiHost} is not in the bundle. Set VITE_API_URL=https://${apiHost} in .env.local.`,
  );
}
if (!/https:\/\/[a-z0-9]+\.supabase\.co/.test(bundle)) {
  problems.push("No Supabase URL in the bundle. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.");
}
if (!bundle.includes("pk_live_")) {
  problems.push(
    bundle.includes("pk_test_")
      ? "The Stripe key is a TEST key (pk_test_…). Set the live VITE_STRIPE_PUBLISHABLE_KEY."
      : "No Stripe publishable key in the bundle. Set VITE_STRIPE_PUBLISHABLE_KEY (pk_live_…).",
  );
}

if (problems.length > 0) {
  console.error("\n[verify-native-build] This build is not ready for the App Store:\n");
  for (const p of problems) console.error(`  ✗ ${p}`);
  console.error(
    "\nFix .env.local, then run `npm run cap:sync` again." +
      "\n(For a deliberate test build: SKIP_NATIVE_BUILD_CHECK=1 npm run cap:sync)\n",
  );
  process.exit(1);
}

console.log(`[verify-native-build] OK — API ${apiHost}, Supabase and live Stripe key present`);
