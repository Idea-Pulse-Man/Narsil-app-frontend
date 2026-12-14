/**
 * Narsil Pro — subscription state for the app.
 * ---------------------------------------------------------------------------
 * The flow, end to end:
 *
 *   1. StoreKit takes the payment and hands back a signed transaction (JWS).
 *   2. We POST that to the backend, which verifies the signature against
 *      Apple's root certificates and asks Apple for the CURRENT status.
 *   3. The backend stores the entitlement and returns it.
 *
 * Everything the UI shows comes from step 3. Nothing here decides whether
 * someone is a subscriber — the server does, and re-checks on every paid
 * action, because a client that has been told "you are Pro" is not evidence.
 *
 * No account is needed to subscribe (App Review guideline 5.1.1(v)). Every
 * device already has a Supabase session — an anonymous guest one until the
 * person signs in — and the backend binds the entitlement to whichever user
 * sends the transaction, keyed on Apple's `originalTransactionId`. When a
 * guest later signs in (or reinstalls), `syncEntitlements()` re-sends the
 * device's transactions and the backend moves the entitlement to the new
 * user. Registering stays optional; it only adds access on other devices.
 */
import { API_URL } from "@/lib/api";
import { ngrokFetch } from "@/lib/ngrok";
import { supabase } from "@/lib/supabase";
import { ensureSession } from "@/lib/userData";
import {
  currentEntitlements,
  isAvailable,
  onTransactionUpdated,
  purchase as storeKitPurchase,
  restore as storeKitRestore,
  showManageSubscriptions,
  type ProProductId,
  type StoreTransaction,
} from "@/lib/storekit";

/**
 * What the user was trying to do when the paywall appeared. Lives here rather
 * than in the paywall component so `AppState` can hold the prompt without
 * importing a component.
 */
export type PaywallReason =
  | "practice-quiz"
  | "topic-quiz"
  | "hi-res-download"
  /** Opened deliberately from Settings rather than by hitting a gate. */
  | "settings"
  /** Create tab — only Explorer's Guild members may upload artworks. */
  | "create-upload";

/** Apple's subscription management page — the only place a user can cancel. */
export const APPLE_SUBSCRIPTIONS_URL =
  "https://apps.apple.com/account/subscriptions";

/**
 * Manage or cancel The Explorer's Guild. Apple's own sheet inside the app
 * where possible: it works on iPhone and iPad and also lists sandbox
 * subscriptions (TestFlight, App Review), which the App Store's web page
 * doesn't. Otherwise the App Store's subscriptions page, opened outside the
 * app — Capacitor hands `window.open` to the system, which opens
 * apps.apple.com links in the App Store app.
 */
export async function manageSubscription(): Promise<void> {
  if (await showManageSubscriptions()) return;
  window.open(APPLE_SUBSCRIPTIONS_URL, "_blank", "noopener");
}

/** "Annual" / "Monthly" from an App Store product id. */
export function planLabel(productId: string | null): string {
  if (!productId) return "The Explorer's Guild";
  if (productId.endsWith(".annual")) return "Annual";
  if (productId.endsWith(".monthly")) return "Monthly";
  return "The Explorer's Guild";
}

/** Renewal/expiry date as a readable local date, or null when unknown. */
export function formatRenewal(expiresAt: string | null): string | null {
  if (!expiresAt) return null;
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export interface SubscriptionState {
  active: boolean;
  status: "active" | "grace" | "expired" | "revoked" | null;
  productId: string | null;
  expiresAt: string | null;
  autoRenew: boolean;
}

export const NO_SUBSCRIPTION: SubscriptionState = {
  active: false,
  status: null,
  productId: null,
  expiresAt: null,
  autoRenew: false,
};

async function accessToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/**
 * A session to attach a purchase to. Every launch normally creates the guest
 * session already; this covers a purchase made before that finished (or
 * after it failed offline), so a guest is never told to register first.
 */
async function ensureAccessToken(): Promise<string | null> {
  const existing = await accessToken();
  if (existing) return existing;
  await ensureSession();
  return accessToken();
}

export async function authedJson<T>(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const token = await accessToken();
  if (!token) {
    throw new Error("Couldn't reach Narsil. Check your connection and try again.");
  }

  const res = await ngrokFetch(`${API_URL}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });

  const json = (await res.json().catch(() => null)) as
    | (T & { message?: string })
    | null;
  if (!res.ok) {
    throw new Error(json?.message ?? `Request failed (${res.status})`);
  }
  return json as T;
}

/**
 * The signed-in user's Pro state, or `null` when it couldn't be read (offline,
 * server error). Never throws — the paywall and the Pro badge are decorations,
 * and neither should be able to break a screen. Callers keep what they had on
 * `null` rather than dropping a paying member to the free tier over a blip.
 */
export async function fetchSubscription(): Promise<SubscriptionState | null> {
  try {
    return await authedJson<SubscriptionState>("/api/me/subscription");
  } catch {
    return null;
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Hand a signed StoreKit transaction to the backend and get the entitlement
 * back. Retried twice with a short back-off: by the time this runs Apple has
 * already charged, so a single dropped request must not read as a failure.
 */
async function verify(transaction: StoreTransaction): Promise<SubscriptionState> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await wait(1500 * attempt);
    try {
      return await authedJson<SubscriptionState>("/api/apple/verify", {
        method: "POST",
        body: { signedTransaction: transaction.jws },
      });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

export type PurchaseOutcome =
  | { result: "subscribed"; subscription: SubscriptionState }
  | { result: "cancelled" }
  /** Ask to Buy / Strong Customer Authentication: approval comes later. */
  | { result: "pending" }
  /**
   * Apple took the payment but our server couldn't confirm it yet. The
   * purchase is safe (it stays in the device's App Store entitlements) and
   * `syncEntitlements()` binds it on the next resume or relaunch.
   */
  | { result: "unconfirmed" };

/**
 * Buy The Explorer's Guild.
 *
 * Works for guests: no sign-in, no personal information (guideline 5.1.1(v)).
 * The entitlement is bound to the current session's user. If that is a guest
 * session that later disappears (reinstall, sign-in), the purchase is not
 * lost: it belongs to the Apple Account, and `syncEntitlements()` /
 * Restore Purchases bind it to whoever is signed in on the device.
 */
export async function subscribe(
  productId: ProProductId,
): Promise<PurchaseOutcome> {
  if (!(await ensureAccessToken())) {
    throw new Error("Couldn't reach Narsil. Check your connection and try again.");
  }
  const outcome = await storeKitPurchase(productId);
  if (outcome.pending) return { result: "pending" };
  if (!outcome.transaction) return { result: "cancelled" };
  try {
    return { result: "subscribed", subscription: await verify(outcome.transaction) };
  } catch {
    return { result: "unconfirmed" };
  }
}

/**
 * Verify every transaction and report the live entitlement, if any. Throws
 * only when there were transactions and NONE could be checked (offline,
 * server down): "no subscription found" would be a false answer then.
 */
async function verifyAll(
  transactions: StoreTransaction[],
): Promise<SubscriptionState> {
  let latest: SubscriptionState = NO_SUBSCRIPTION;
  let verified = 0;
  let lastError: unknown;
  for (const transaction of transactions) {
    try {
      const state = await verify(transaction);
      verified += 1;
      if (state.active) latest = state;
    } catch (err) {
      // One stale transaction shouldn't abort the rest — keep going and
      // report whatever is genuinely still live.
      lastError = err;
    }
  }
  if (verified === 0 && transactions.length > 0) {
    throw lastError instanceof Error
      ? lastError
      : new Error("Couldn't confirm your purchase with the App Store. Please try again.");
  }
  return latest;
}

/**
 * Restore Purchases. Apple requires this button in any app selling a
 * subscription, and it is the recovery path after a reinstall or a switch to a
 * new device. Works signed in or not.
 *
 * Every restored transaction is re-verified server-side; the backend keys on
 * Apple's `originalTransactionId`, so restoring while signed into a different
 * Narsil account MOVES the entitlement rather than duplicating it.
 */
export async function restorePurchases(): Promise<SubscriptionState> {
  if (!(await ensureAccessToken())) {
    throw new Error("Couldn't reach Narsil. Check your connection and try again.");
  }
  const transactions = await storeKitRestore();
  if (transactions.length === 0) return NO_SUBSCRIPTION;
  return verifyAll(transactions);
}

/**
 * Silent restore: binds the device's live subscription to the current user
 * without any prompt. Runs when the signed-in user changes and the server
 * says they have no Guild — e.g. a guest who subscribed and then created an
 * account, or a reinstall. Never throws; NO_SUBSCRIPTION means "nothing here".
 */
export async function syncEntitlements(): Promise<SubscriptionState> {
  if (!isAvailable()) return NO_SUBSCRIPTION;
  try {
    const transactions = await currentEntitlements();
    if (transactions.length === 0) return NO_SUBSCRIPTION;
    return await verifyAll(transactions);
  } catch {
    return NO_SUBSCRIPTION;
  }
}

/**
 * Report purchases that complete outside the purchase sheet — Ask to Buy
 * approvals, offer codes, renewals while the app is open — to the backend, so
 * the user gets what they paid for without pressing Restore (3.1.2(a)).
 * Returns an unsubscribe function.
 */
export function watchTransactionUpdates(
  onState: (state: SubscriptionState) => void,
): () => void {
  let handle: { remove: () => Promise<void> } | null = null;
  let stopped = false;
  void onTransactionUpdated((transaction) => {
    void verify(transaction)
      .then((state) => {
        // Inactive states count too: a refund or revocation while the app
        // is open must take the perks away now, not at the next launch.
        if (!stopped) onState(state);
      })
      .catch(() => {
        // Not verifiable right now — the next launch's sync picks it up.
      });
  })
    .then((h) => {
      if (stopped) void h?.remove();
      else handle = h;
    })
    .catch(() => {});
  return () => {
    stopped = true;
    void handle?.remove();
  };
}

/** Whether the paywall can offer a purchase at all (iOS native only). */
export const canSubscribe = isAvailable;
