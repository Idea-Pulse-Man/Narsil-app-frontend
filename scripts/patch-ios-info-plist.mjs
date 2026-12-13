/**
 * Merge required iOS keys into ios/App/App/Info.plist.
 *
 * The ios/ tree is generated on macOS (`npx cap add ios`) and is not in this
 * Windows checkout, so this script is a no-op when Info.plist is missing.
 * Run after every `cap sync` (npm run cap:sync does) so a regenerated project
 * never loses these keys.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const plist = require("plist");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const infoPlistPath = join(root, "ios", "App", "App", "Info.plist");

/**
 * - Photos: Save Image writes to the library; iOS aborts without the string.
 * - Camera: the avatar and Create pickers offer "Take Photo", and the Stripe
 *   SDK's card scanner uses the camera (App Store processing demands the key,
 *   ITMS-90683). The string must describe every use (guideline 5.1.1(ii)).
 * - Encryption: only standard HTTPS, so skip the export question per upload.
 */
const REQUIRED = {
  NSPhotoLibraryAddUsageDescription:
    "Narsil saves artwork extracts to your Photos library when you choose Save Image.",
  NSCameraUsageDescription:
    "Narsil uses the camera when you take a photo for your profile or an artwork upload, and to scan your card when you pay for a print.",
  ITSAppUsesNonExemptEncryption: false,
};

/**
 * Google sign-in returns to the app through this custom URL scheme (see
 * NATIVE_REDIRECT in src/lib/auth.ts). Without it in CFBundleURLTypes the
 * in-app browser can't hand the session back and sign-in silently fails.
 */
const URL_SCHEME = "com.narsil.museum";

if (!existsSync(infoPlistPath)) {
  console.log(
    `[patch-ios-info-plist] skip — ${infoPlistPath} not found (ios platform not generated here)`,
  );
  process.exit(0);
}

// Strip a UTF-8 byte-order mark if an editor added one; the XML parser rejects it.
const parsed = plist.parse(readFileSync(infoPlistPath, "utf8").replace(/^﻿/, ""));
if (!parsed || typeof parsed !== "object") {
  console.error(`[patch-ios-info-plist] could not parse ${infoPlistPath}`);
  process.exit(1);
}

let changed = false;
for (const [key, value] of Object.entries(REQUIRED)) {
  if (parsed[key] === value) continue;
  if (parsed[key] && parsed[key] !== value) {
    console.log(`[patch-ios-info-plist] updating ${key}`);
  } else {
    console.log(`[patch-ios-info-plist] adding ${key}`);
  }
  parsed[key] = value;
  changed = true;
}

const urlTypes = Array.isArray(parsed.CFBundleURLTypes) ? parsed.CFBundleURLTypes : [];
const hasScheme = urlTypes.some(
  (t) => Array.isArray(t?.CFBundleURLSchemes) && t.CFBundleURLSchemes.includes(URL_SCHEME),
);
if (!hasScheme) {
  console.log(`[patch-ios-info-plist] adding URL scheme ${URL_SCHEME}`);
  parsed.CFBundleURLTypes = [
    ...urlTypes,
    { CFBundleURLName: URL_SCHEME, CFBundleURLSchemes: [URL_SCHEME] },
  ];
  changed = true;
}

if (!changed) {
  console.log("[patch-ios-info-plist] Info.plist already has required keys");
  process.exit(0);
}

writeFileSync(infoPlistPath, plist.build(parsed) + "\n");
console.log(`[patch-ios-info-plist] wrote ${infoPlistPath}`);
