/**
 * Install the Narsil app icon and launch image into the generated iOS project.
 *
 * `ios/` is created by `npx cap add ios` on the Mac and is not in git, so it
 * starts with Capacitor's placeholder artwork: a blue "X" on a white grid, both
 * as the app icon and as the launch image. App Review rejected build 1.0 (3)
 * for exactly that (guideline 2.3.8, placeholder icons). This script copies the
 * real artwork over the placeholders after every `cap sync`, so a regenerated
 * project can never ship them again.
 *
 * Sources (committed):
 *   native/ios/AppIcon-512@2x.png      1024×1024, RGB, no alpha channel
 *   native/ios/splash-2732x2732.png    2732×2732, crest on the app's #14100e
 *   native/ios/PrivacyInfo.xcprivacy   the app's privacy manifest (copied next
 *                                      to Info.plist; add it to the App target
 *                                      once — see native/ios/README.md)
 *
 * No-op on machines without `ios/` (Windows), like patch-ios-info-plist.mjs.
 */
import { copyFileSync, existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const assets = join(root, "ios", "App", "App", "Assets.xcassets");

if (!existsSync(assets)) {
  console.log(
    `[install-ios-assets] skip — ${assets} not found (ios platform not generated here)`,
  );
  process.exit(0);
}

const native = join(root, "native", "ios");
const iconSrc = join(native, "AppIcon-512@2x.png");
const splashSrc = join(native, "splash-2732x2732.png");
for (const file of [iconSrc, splashSrc]) {
  if (!existsSync(file)) {
    console.error(`[install-ios-assets] missing ${file}`);
    process.exit(1);
  }
}

// --- App icon: Xcode's single-size format (one 1024px image, every size
// derived from it). Rewriting Contents.json drops any leftover template slots.
const iconSet = join(assets, "AppIcon.appiconset");
if (!existsSync(iconSet)) {
  console.error(`[install-ios-assets] ${iconSet} not found`);
  process.exit(1);
}
copyFileSync(iconSrc, join(iconSet, "AppIcon-512@2x.png"));
writeFileSync(
  join(iconSet, "Contents.json"),
  JSON.stringify(
    {
      images: [
        {
          filename: "AppIcon-512@2x.png",
          idiom: "universal",
          platform: "ios",
          size: "1024x1024",
        },
      ],
      info: { author: "xcode", version: 1 },
    },
    null,
    2,
  ) + "\n",
);
console.log("[install-ios-assets] app icon installed");

// --- Launch image: Capacitor's LaunchScreen.storyboard shows the "Splash"
// image set (aspect fill). The template ships three identical 2732px files.
const splashSet = join(assets, "Splash.imageset");
if (existsSync(splashSet)) {
  const names = [
    "splash-2732x2732.png",
    "splash-2732x2732-1.png",
    "splash-2732x2732-2.png",
  ];
  for (const name of names) copyFileSync(splashSrc, join(splashSet, name));
  writeFileSync(
    join(splashSet, "Contents.json"),
    JSON.stringify(
      {
        images: [
          { idiom: "universal", filename: names[2], scale: "1x" },
          { idiom: "universal", filename: names[1], scale: "2x" },
          { idiom: "universal", filename: names[0], scale: "3x" },
        ],
        info: { version: 1, author: "xcode" },
      },
      null,
      2,
    ) + "\n",
  );
  console.log("[install-ios-assets] launch image installed");
} else {
  console.warn(
    "[install-ios-assets] no Splash.imageset — set the launch image by hand in Xcode",
  );
}

// --- Privacy manifest: lives beside Info.plist. Xcode only bundles it once
// the file is part of the App target (a one-time step in the README); after
// that, this copy keeps its contents current.
const manifestSrc = join(native, "PrivacyInfo.xcprivacy");
if (existsSync(manifestSrc)) {
  copyFileSync(manifestSrc, join(root, "ios", "App", "App", "PrivacyInfo.xcprivacy"));
  console.log("[install-ios-assets] privacy manifest installed");
}
