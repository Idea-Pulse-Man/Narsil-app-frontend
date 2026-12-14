/**
 * StoreKit 2 bridge — the native half of Narsil Pro.
 * ---------------------------------------------------------------------------
 * Deliberately a hand-rolled Capacitor plugin rather than RevenueCat or
 * cordova-plugin-purchase. The backend verifies purchases against Apple's
 * servers itself, and to do that it needs the raw **JWS representation** of the
 * transaction (`VerificationResult.jwsRepresentation`). StoreKit 2 hands that
 * to native code; the wrapper libraries reshape it into their own formats and
 * don't reliably expose it.
 *
 * The native implementation lives in `native/ios/NarsilStoreKit.swift` — see
 * `native/ios/README.md` for how to add it to the Xcode project.
 *
 * Everything here degrades gracefully off-iOS: `isAvailable()` is false on web
 * and Android, and the paywall renders an explanatory state instead of a buy
 * button. Narsil Pro is iOS-only by product decision, not by accident.
 */
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { Capacitor } from "@capacitor/core";

/** Product ids as configured in App Store Connect. */
export const PRO_MONTHLY = "com.narsil.museum.pro.monthly";
export const PRO_ANNUAL = "com.narsil.museum.pro.annual";
export const PRO_PRODUCT_IDS = [PRO_MONTHLY, PRO_ANNUAL] as const;

export type ProProductId = (typeof PRO_PRODUCT_IDS)[number];

export interface StoreProduct {
  id: string;
  /** Localised, currency-formatted price string — display this, never format it yourself. */
  displayPrice: string;
  displayName: string;
  description: string;
  /** "month" | "year" — the renewal period. */
  period: string;
  /** Free-trial length in days when an introductory offer applies, else 0. */
  trialDays: number;
}

export interface StoreTransaction {
  /** The signed JWS the backend verifies against Apple's root certificates. */
  jws: string;
  productId: string;
}

export interface NarsilStoreKitPlugin {
  /** Fetch the subscription products from App Store Connect. */
  getProducts(options: { productIds: string[] }): Promise<{
    products: StoreProduct[];
  }>;
  /**
   * Present Apple's purchase sheet. Resolves with no transaction if cancelled
   * or pending (Ask to Buy). `pending` is missing on older native builds.
   */
  purchase(options: { productId: string }): Promise<{
    transaction: StoreTransaction | null;
    cancelled: boolean;
    pending?: boolean;
  }>;
  /**
   * Re-read entitlements already attached to this Apple Account. Required by
   * App Review — an app that sells a subscription must offer Restore
   * Purchases. May show Apple's password prompt (it runs AppStore.sync()).
   */
  restore(): Promise<{ transactions: StoreTransaction[] }>;
  /**
   * The same entitlements without AppStore.sync(): never prompts, so it can
   * run silently at launch and after sign-in. Older native builds don't have
   * it — callers must treat UNIMPLEMENTED as "nothing found".
   */
  entitlements(): Promise<{ transactions: StoreTransaction[] }>;
  /**
   * Apple's own "Manage subscriptions" sheet, shown inside the app
   * (StoreKit `AppStore.showManageSubscriptions`). Older native builds don't
   * have it — callers fall back to the App Store's subscriptions page.
   */
  manageSubscriptions(): Promise<void>;
  /**
   * Renewals and purchases completed outside the purchase sheet (Ask to Buy
   * approvals, offer codes, the App Store's subscription page).
   */
  addListener(
    eventName: "transactionUpdated",
    listener: (transaction: StoreTransaction) => void,
  ): Promise<PluginListenerHandle>;
}

const StoreKit = registerPlugin<NarsilStoreKitPlugin>("NarsilStoreKit");

/**
 * True when a plugin call failed because the native side isn't in the build —
 * `NarsilStoreKit.swift` was never copied into the Xcode target. That is a
 * build mistake, not a transient App Store hiccup, and the paywall shows a
 * different message for it so the two aren't confused during testing.
 */
export function isPluginMissing(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const { code, message } = err as { code?: string; message?: string };
  return code === "UNIMPLEMENTED" || /not implemented/i.test(message ?? "");
}

/** True only where StoreKit actually exists — native iOS. */
export function isAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "ios";
}

export async function getProducts(): Promise<StoreProduct[]> {
  if (!isAvailable()) return [];
  const { products } = await StoreKit.getProducts({
    productIds: [...PRO_PRODUCT_IDS],
  });
  // Keep App Store Connect's ordering intentional rather than incidental:
  // annual first, so the better-value option is what the eye lands on.
  return [...products].sort((a, b) =>
    a.id === PRO_ANNUAL ? -1 : b.id === PRO_ANNUAL ? 1 : 0,
  );
}

export interface PurchaseResult {
  /** The signed transaction for the backend to verify; null otherwise. */
  transaction: StoreTransaction | null;
  /** Waiting for approval (Ask to Buy / SCA); it arrives on `transactionUpdated`. */
  pending: boolean;
}

/**
 * Buy a subscription. Cancellation (no transaction, not pending) is a normal
 * outcome, not an error, and must not surface as one.
 */
export async function purchase(productId: ProProductId): Promise<PurchaseResult> {
  if (!isAvailable()) {
    throw new Error("The Explorer's Guild is available in the iPhone app.");
  }
  const { transaction, cancelled, pending } = await StoreKit.purchase({ productId });
  if (pending) return { transaction: null, pending: true };
  return { transaction: cancelled ? null : transaction, pending: false };
}

/** Every entitlement Apple still recognises for the device's Apple Account. */
export async function restore(): Promise<StoreTransaction[]> {
  if (!isAvailable()) return [];
  const { transactions } = await StoreKit.restore();
  return transactions;
}

/**
 * The device's current subscription entitlements, read silently (no password
 * prompt). Returns [] off-iOS, and on a native build that predates the
 * `entitlements` method.
 */
export async function currentEntitlements(): Promise<StoreTransaction[]> {
  if (!isAvailable()) return [];
  try {
    const { transactions } = await StoreKit.entitlements();
    return transactions;
  } catch (err) {
    if (isPluginMissing(err)) return [];
    throw err;
  }
}

/**
 * Show Apple's subscription management sheet inside the app. Resolves false
 * where it can't be shown (web, Android, a native build without the method),
 * so the caller can fall back to the App Store's page.
 */
export async function showManageSubscriptions(): Promise<boolean> {
  if (!isAvailable()) return false;
  try {
    await StoreKit.manageSubscriptions();
    return true;
  } catch (err) {
    if (!isPluginMissing(err)) console.warn("[StoreKit] manageSubscriptions failed:", err);
    return false;
  }
}

/** Subscribe to transactions that arrive outside the purchase sheet. */
export async function onTransactionUpdated(
  listener: (transaction: StoreTransaction) => void,
): Promise<PluginListenerHandle | null> {
  if (!isAvailable()) return null;
  return StoreKit.addListener("transactionUpdated", listener);
}
