/**
 * Is the generated Xcode project ready to Archive?
 *
 * `ios/` is not in git: `npx cap add ios` regenerates it from Capacitor's
 * template, and a person then has to do a few things in Xcode that no script
 * can do safely (add files to the App target, set the storyboard class, add
 * capabilities). Forgetting one still builds and uploads fine, and fails
 * later: a missing Swift file means "Subscriptions aren't available in this
 * build", a missing entitlement means Sign in with Apple or push silently
 * fail. This script checks each of those and prints what is left to do.
 *
 *   npm run check:ios        the gate: run right before Product → Archive.
 *                            Exits 1 while anything is missing.
 *   ... --warn               same checklist, always exits 0. `npm run cap:sync`
 *                            runs this, because a freshly generated ios/
 *                            legitimately fails until the Xcode steps are done.
 *
 * Checks:
 *   (a) project.pbxproj: the four Swift files are compiled into the App
 *       target and PrivacyInfo.xcprivacy is in its Copy Bundle Resources
 *   (b) Main.storyboard's view controller is MainViewController (module App)
 *   (c) TARGETED_DEVICE_FAMILY = 1 (iPhone only) in every App configuration
 *   (d) the CODE_SIGN_ENTITLEMENTS file has Sign in with Apple, Push,
 *       Associated Domains, and Apple Pay when the synced web bundle has a
 *       merchant id
 *   (e) ios/App/App holds the current copies of native/ios's files. This one
 *       fixes itself: missing or stale copies are copied over (safe — adding
 *       a file to the target still needs Xcode, so (a) keeps failing until
 *       then).
 *
 * Node built-ins only. Idempotent. No-op-with-a-message without ios/ (Windows).
 */
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WARN_ONLY = process.argv.includes("--warn");
const TAG = "[check-ios-project]";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const nativeDir = join(root, "native", "ios");
const projectDir = join(root, "ios", "App"); // SRCROOT
const appDir = join(projectDir, "App");
const pbxprojPath = join(projectDir, "App.xcodeproj", "project.pbxproj");
const storyboardPath = join(appDir, "Base.lproj", "Main.storyboard");

const SWIFT_FILES = [
  "NarsilStoreKit.swift",
  "NarsilAppleSignIn.swift",
  "MainViewController.swift",
  "PushNotifications.swift",
];
const RESOURCE_FILES = ["PrivacyInfo.xcprivacy"];
const APPLINKS = "applinks:d2lvgalchu2nps.cloudfront.net";

const rel = (p) => relative(root, p).split("\\").join("/");

/** Checklist rows: status "ok" | "fail" | "note" (fixed / informational). */
const sections = [];
function section(title) {
  const rows = [];
  sections.push({ title, rows });
  return {
    ok: (text) => rows.push({ status: "ok", text }),
    note: (text, fix) => rows.push({ status: "note", text, fix }),
    fail: (text, fix) => rows.push({ status: "fail", text, fix }),
  };
}

// ---------------------------------------------------------------------------
// project.pbxproj reader (old-style ASCII plist: { k = v; }, ( a, b ), "str")
// ---------------------------------------------------------------------------
function parsePbxproj(text) {
  let i = 0;
  const bare = /[A-Za-z0-9_$/:.\-+]+/y;
  const fail = (what) => {
    throw new Error(`${what} at offset ${i}`);
  };
  const skip = () => {
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        i = end < 0 ? text.length : end + 2;
      } else if (text.startsWith("//", i)) {
        const end = text.indexOf("\n", i);
        i = end < 0 ? text.length : end + 1;
      } else return;
    }
  };
  const expect = (ch) => {
    skip();
    if (text[i] !== ch) fail(`expected "${ch}"`);
    i++;
  };
  const value = () => {
    skip();
    const c = text[i];
    if (c === "{") {
      i++;
      const obj = {};
      for (;;) {
        skip();
        if (text[i] === "}") return i++, obj;
        const key = value();
        expect("=");
        obj[key] = value();
        expect(";");
      }
    }
    if (c === "(") {
      i++;
      const arr = [];
      for (;;) {
        skip();
        if (text[i] === ")") return i++, arr;
        arr.push(value());
        skip();
        if (text[i] === ",") i++;
      }
    }
    if (c === '"') {
      let s = "";
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") {
          i++;
          s += text[i] === "n" ? "\n" : text[i] === "t" ? "\t" : text[i];
        } else s += text[i];
      }
      i++;
      return s;
    }
    bare.lastIndex = i;
    const m = bare.exec(text);
    if (!m) fail("unexpected character");
    i += m[0].length;
    return m[0];
  };
  return value();
}

// ---------------------------------------------------------------------------
// Entitlements (XML plist; top-level keys with string / bool / string-array)
// ---------------------------------------------------------------------------
const xmlDecode = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

function readEntitlements(xml) {
  const body = /<dict>([\s\S]*)<\/dict>/.exec(xml.replace(/<!--[\s\S]*?-->/g, ""))?.[1] ?? "";
  const out = {};
  const entry =
    /<key>([^<]*)<\/key>\s*(?:<string>([^<]*)<\/string>|(<string\/>)|(<true\/>)|(<false\/>)|(<array\/>)|<array>([\s\S]*?)<\/array>)/g;
  for (const m of body.matchAll(entry)) {
    const key = xmlDecode(m[1]);
    if (m[2] !== undefined) out[key] = xmlDecode(m[2]);
    else if (m[3]) out[key] = "";
    else if (m[4]) out[key] = true;
    else if (m[5]) out[key] = false;
    else if (m[6]) out[key] = [];
    else out[key] = [...m[7].matchAll(/<string>([^<]*)<\/string>/g)].map((s) => xmlDecode(s[1]));
  }
  return out;
}

// ---------------------------------------------------------------------------

if (!existsSync(pbxprojPath)) {
  const msg = `${rel(pbxprojPath)} not found — the iOS project is generated on the Mac (npx cap add ios)`;
  if (WARN_ONLY) {
    console.log(`${TAG} skip — ${msg}`);
  } else {
    console.error(`${TAG} ✗ ${msg}. Nothing to archive here.`);
    process.exitCode = 1;
  }
  process.exit();
}

// (e) Copies from native/ios — first, so the checks below see current files.
{
  const s = section("Files from native/ios/ (copied into ios/App/App/)");
  for (const name of [...SWIFT_FILES, ...RESOURCE_FILES]) {
    const src = join(nativeDir, name);
    const dest = join(appDir, name);
    if (!existsSync(src)) {
      s.fail(`${rel(src)} is missing from the repo`, "git pull / restore it, then run this again");
      continue;
    }
    const had = existsSync(dest);
    if (had && readFileSync(src).equals(readFileSync(dest))) {
      s.ok(`${name} matches native/ios/`);
      continue;
    }
    try {
      copyFileSync(src, dest);
    } catch (err) {
      s.fail(`could not copy ${name}: ${err.message}`, `cp native/ios/${name} ios/App/App/`);
      continue;
    }
    if (had) {
      s.note(
        `${name} differed from native/ios/ — re-copied it`,
        "native/ios/ is the source of truth; make changes there, not in Xcode's copy",
      );
    } else {
      s.note(`${name} was missing — copied it in`);
    }
  }
}

let project = {};
let parseError = null;
try {
  project = parsePbxproj(readFileSync(pbxprojPath, "utf8"));
} catch (err) {
  parseError = err.message;
}
const objects = project.objects ?? {};
const targetIds = objects[project.rootObject]?.targets ?? [];
const appTargetId =
  targetIds.find((id) => objects[id]?.isa === "PBXNativeTarget" && objects[id].name === "App") ??
  targetIds.find((id) => objects[id]?.productType === "com.apple.product-type.application");
const appTarget = objects[appTargetId];

// The App target's build configurations (Debug, Release).
const configs = appTarget
  ? (objects[appTarget.buildConfigurationList]?.buildConfigurations ?? [])
      .map((id) => objects[id])
      .filter(Boolean)
  : [];

// (a) Target membership.
{
  const s = section('Xcode target "App" — membership');
  if (parseError) {
    s.fail(`could not read ${rel(pbxprojPath)}: ${parseError}`, "regenerate ios/ with npx cap add ios");
  } else if (!appTarget) {
    s.fail('no "App" application target in project.pbxproj', "regenerate ios/ with npx cap add ios");
  } else {
    /** File names in the target's build phases of the given isa. */
    const inPhase = (isa) => {
      const names = new Set();
      for (const phaseId of appTarget.buildPhases ?? []) {
        const phase = objects[phaseId];
        if (phase?.isa !== isa) continue;
        for (const buildFileId of phase.files ?? []) {
          const ref = objects[objects[buildFileId]?.fileRef];
          const path = ref?.path ?? ref?.name;
          if (path) names.add(basename(path));
        }
      }
      return names;
    };
    // Xcode 16 "folder" groups include everything in the folder automatically.
    const syncedIntoApp = (name) =>
      (appTarget.fileSystemSynchronizedGroups ?? []).some((groupId) => {
        const group = objects[groupId];
        if (group?.path !== "App") return false;
        return !(group.exceptions ?? []).some((exId) => {
          const ex = objects[exId];
          return ex?.target === appTargetId && (ex.membershipExceptions ?? []).includes(name);
        });
      });

    const sources = inPhase("PBXSourcesBuildPhase");
    const resources = inPhase("PBXResourcesBuildPhase");
    const addFix = (name, phase) =>
      `Xcode → File → Add Files to "App"… → ios/App/App/${name} → tick target App → Add (then check Build Phases → ${phase})`;
    for (const name of SWIFT_FILES) {
      if (sources.has(name) || syncedIntoApp(name)) s.ok(`${name} is compiled (Compile Sources)`);
      else s.fail(`${name} is not compiled into the App target`, addFix(name, "Compile Sources"));
    }
    for (const name of RESOURCE_FILES) {
      if (resources.has(name) || syncedIntoApp(name)) s.ok(`${name} is bundled (Copy Bundle Resources)`);
      else s.fail(`${name} is not in the App target's resources`, addFix(name, "Copy Bundle Resources"));
    }
  }
}

// (b) Storyboard class.
{
  const s = section("Main.storyboard");
  if (!existsSync(storyboardPath)) {
    s.fail(`${rel(storyboardPath)} not found`, "regenerate ios/ with npx cap add ios");
  } else {
    const xml = readFileSync(storyboardPath, "utf8");
    const initial = /initialViewController="([^"]+)"/.exec(xml)?.[1];
    const tags = [...xml.matchAll(/<viewController\b[^>]*>/g)].map((m) => m[0]);
    const tag = tags.find((t) => initial && t.includes(`id="${initial}"`)) ?? tags[0] ?? "";
    const attr = (name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
    const cls = attr("customClass");
    const mod = attr("customModule");
    const fix =
      "Xcode → App/Base.lproj/Main.storyboard → select the view controller → Identity Inspector (⌥⌘3) → Class: MainViewController, tick Inherit Module From Target";
    if (cls !== "MainViewController") {
      s.fail(`view controller class is ${cls ?? "(none)"}, not MainViewController — the app's plugins never register`, fix);
    } else if (mod && mod !== "App" && attr("customModuleProvider") !== "target") {
      s.fail(`MainViewController's module is "${mod}" — it lives in module App, so iOS can't find the class`, fix);
    } else {
      s.ok("view controller is MainViewController");
    }
  }
}

// (c) iPhone only.
{
  const s = section("Device family");
  if (configs.length === 0 && appTarget) s.fail("App target has no build configurations");
  for (const config of configs) {
    const family = config.buildSettings?.TARGETED_DEVICE_FAMILY;
    if (String(family) === "1") s.ok(`${config.name}: TARGETED_DEVICE_FAMILY = 1 (iPhone)`);
    else
      s.fail(
        `${config.name}: TARGETED_DEVICE_FAMILY = ${family ?? "(not set)"} — the app is iPhone-only`,
        "npm run patch:ios-plist (or Xcode → App → General → Supported Destinations: iPhone only)",
      );
  }
}

// (d) Entitlements.
{
  const s = section("Entitlements (Signing & Capabilities)");
  const publicAssets = join(appDir, "public", "assets");
  let merchantIds = [];
  if (!existsSync(publicAssets)) {
    s.fail(`${rel(publicAssets)} not found — the web app isn't synced into the project`, "npm run cap:sync");
  } else {
    const found = new Set();
    for (const f of readdirSync(publicAssets).filter((n) => n.endsWith(".js"))) {
      const js = readFileSync(join(publicAssets, f), "utf8");
      for (const m of js.matchAll(/(["'`])(merchant(?:\.[A-Za-z0-9-]+)+)\1/g)) found.add(m[2]);
    }
    merchantIds = [...found];
  }

  const required = [
    {
      key: "com.apple.developer.applesignin",
      label: "Sign in with Apple",
      ok: (v) => Array.isArray(v) && v.length > 0,
    },
    { key: "aps-environment", label: "Push Notifications", ok: (v) => typeof v === "string" && v !== "" },
    {
      key: "com.apple.developer.associated-domains",
      label: `Associated Domains (${APPLINKS})`,
      ok: (v) => Array.isArray(v) && v.includes(APPLINKS),
    },
    ...merchantIds.map((id) => ({
      key: "com.apple.developer.in-app-payments",
      label: `Apple Pay (${id} — the web bundle offers Apple Pay with it)`,
      ok: (v) => Array.isArray(v) && v.includes(id),
    })),
  ];
  const capFix = (label) => `Xcode → target App → Signing & Capabilities → + Capability → ${label}`;

  const files = new Map(); // entitlements path → config names using it
  for (const config of configs) {
    const setting = config.buildSettings?.CODE_SIGN_ENTITLEMENTS;
    if (!setting) {
      s.fail(`${config.name}: no entitlements file (CODE_SIGN_ENTITLEMENTS is unset)`, capFix("Sign in with Apple"));
      continue;
    }
    const path = resolve(projectDir, setting.replace(/^\$[({](SRCROOT|PROJECT_DIR)[)}]\/?/, ""));
    files.set(path, [...(files.get(path) ?? []), config.name]);
  }
  for (const [path, names] of files) {
    const where = `${rel(path)} (${names.join(", ")})`;
    if (!existsSync(path)) {
      s.fail(`${where} does not exist`, capFix("Sign in with Apple"));
      continue;
    }
    const ents = readEntitlements(readFileSync(path, "utf8"));
    for (const r of required) {
      if (r.ok(ents[r.key])) s.ok(`${r.label} — ${basename(path)}`);
      else s.fail(`${r.label} missing from ${where}`, capFix(r.label.replace(/ \(.*$/, "")));
    }
  }
  if (merchantIds.length === 0 && existsSync(publicAssets)) {
    s.ok("Apple Pay not required (no merchant id in the web bundle — VITE_APPLE_PAY_MERCHANT_ID unset)");
  }
}

// ---------------------------------------------------------------------------
const MARK = { ok: "✓", fail: "✗", note: "!" };
let failures = 0;
console.log(`\n${TAG} ${rel(projectDir)}`);
for (const { title, rows } of sections) {
  if (rows.length === 0) continue;
  console.log(`\n  ${title}`);
  for (const row of rows) {
    if (row.status === "fail") failures++;
    console.log(`    ${MARK[row.status]} ${row.text}`);
    if (row.fix && row.status !== "ok") console.log(`        → ${row.fix}`);
  }
}
console.log("");

if (failures === 0) {
  console.log(`${TAG} all checks passed — ready to Archive.\n`);
} else if (WARN_ONLY) {
  console.log(
    `${TAG} ${failures} item(s) still to do in Xcode (normal right after npx cap add ios).\n` +
      `  Follow native/ios/README.md → "Before every Archive"; \`npm run check:ios\` must pass before Product → Archive.\n`,
  );
} else {
  console.error(
    `${TAG} ${failures} problem(s) — NOT ready to Archive.\n` +
      `  Fix them (native/ios/README.md → "Before every Archive"), then run \`npm run check:ios\` again.\n`,
  );
  process.exitCode = 1;
}
