/**
 * Canvas checkout client — talks to the Narsil backend, never to Stripe's
 * secret API or Printful directly.
 *
 * Flow: createPaymentIntent() → pay with Stripe.js (PaymentElement) →
 * finalizeOrder(). The backend's Stripe webhook also finalizes orders, so a
 * failed/skipped finalize call here only delays fulfillment, never loses it.
 */

import { loadStripe, type Stripe } from "@stripe/stripe-js";
import { Capacitor } from "@capacitor/core";
import { API_URL } from "./api";
import { ngrokFetch } from "./ngrok";
import { supabase } from "./supabase";
import { ensureSession } from "./userData";

/**
 * Fallback only. The backend sends the publishable key with every
 * PaymentIntent (`CheckoutIntent.publishableKey`), always the one matching the
 * secret key that created it, so test ↔ live is switched on the server
 * without a new app build. This baked-in key is used only when the server
 * sends none (STRIPE_PUBLISHABLE_KEY unset there).
 */
const BUILT_IN_STRIPE_KEY = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as
  | string
  | undefined;

/**
 * Apple Pay merchant id created in the Apple Developer portal (e.g.
 * "merchant.com.narsil.museum") and registered with Stripe. When unset, the
 * native sheet still works with card entry — only the Apple Pay button is
 * hidden.
 */
const APPLE_PAY_MERCHANT_ID = import.meta.env
  .VITE_APPLE_PAY_MERCHANT_ID as string | undefined;

/** True inside the packaged iOS/Android app (WebView), false in a browser. */
export const IS_NATIVE = Capacitor.isNativePlatform();

/** The publishable key to pay a given intent with. */
export function stripeKeyFor(intent: { publishableKey?: string }): string | undefined {
  return intent.publishableKey || BUILT_IN_STRIPE_KEY || undefined;
}

const stripeByKey = new Map<string, Promise<Stripe | null>>();

/** Stripe.js for a publishable key (loaded once per key). Web path only. */
export function getStripe(publishableKey: string | undefined): Promise<Stripe | null> {
  if (!publishableKey) return Promise.resolve(null);
  let promise = stripeByKey.get(publishableKey);
  if (!promise) {
    promise = loadStripe(publishableKey);
    stripeByKey.set(publishableKey, promise);
  }
  return promise;
}

// ── Native payment sheet (Apple Pay + card) ────────────────────────────────
// On the packaged app, Apple Pay JS is unavailable inside the WebView, so we
// drive Stripe's NATIVE iOS SDK via @capacitor-community/stripe. Same Stripe
// account, same PaymentIntent/clientSecret the backend already returns — only
// the confirmation UI is native. The plugin is imported lazily so it never
// enters the web bundle.

export type NativePayResult = "completed" | "canceled" | "failed";

let nativeInit: { key: string; ready: Promise<void> } | null = null;

/**
 * Initialise the native Stripe SDK with the intent's publishable key (again
 * only if the server switched keys, e.g. test → live, during the session).
 */
async function initNativeStripe(publishableKey: string | undefined): Promise<void> {
  if (!publishableKey) {
    throw new Error("Payments aren't available right now. Please try again later.");
  }
  if (!nativeInit || nativeInit.key !== publishableKey) {
    const { Stripe } = await import("@capacitor-community/stripe");
    const ready = Stripe.initialize({ publishableKey });
    nativeInit = { key: publishableKey, ready };
    ready.catch(() => {
      if (nativeInit?.ready === ready) nativeInit = null;
    });
  }
  return nativeInit.ready;
}

/**
 * Present the native Stripe payment sheet for the backend's PaymentIntent.
 * Shows Apple Pay (when a merchant id is set) alongside card entry. Native only
 * — call the web PaymentElement flow in a browser.
 */
export async function payWithNativeSheet(
  clientSecret: string,
  publishableKey: string | undefined,
): Promise<NativePayResult> {
  const { Stripe, PaymentSheetEventsEnum } = await import(
    "@capacitor-community/stripe"
  );
  await initNativeStripe(publishableKey);

  await Stripe.createPaymentSheet({
    paymentIntentClientSecret: clientSecret,
    merchantDisplayName: "Narsil",
    enableApplePay: Boolean(APPLE_PAY_MERCHANT_ID),
    applePayMerchantId: APPLE_PAY_MERCHANT_ID ?? "",
    countryCode: "US",
    style: "alwaysDark",
  });

  const { paymentResult } = await Stripe.presentPaymentSheet();
  if (paymentResult === PaymentSheetEventsEnum.Completed) return "completed";
  if (paymentResult === PaymentSheetEventsEnum.Canceled) return "canceled";
  return "failed";
}

export interface CheckoutIntent {
  orderId: string;
  clientSecret: string;
  amount: number;
  currency: string;
  /** What the customer pays. */
  price: number;
  /** Same as `price`. Older builds used this for a struck-through original. */
  listPrice: number;
  /** Always 0 — canvas is full price for everyone. */
  discountPct: number;
  /** Publishable key matching the server's secret key; see BUILT_IN_STRIPE_KEY. */
  publishableKey?: string;
}

export interface OrderStatus {
  orderId: string;
  status: string;
  printfulOrderId: string | null;
}

/**
 * The session to order with. Guests order with their anonymous guest session
 * — no sign-up needed (App Review 5.1.1(v)) — which is created here if the
 * launch-time one never finished.
 */
async function accessToken(): Promise<string> {
  const unavailable = "Couldn't start checkout. Check your connection and try again.";
  if (!supabase) throw new Error(unavailable);
  let { data } = await supabase.auth.getSession();
  if (!data.session) {
    await ensureSession();
    ({ data } = await supabase.auth.getSession());
  }
  const token = data.session?.access_token;
  if (!token) throw new Error(unavailable);
  return token;
}

async function postJson<T>(path: string, body?: unknown): Promise<T> {
  const token = await accessToken();
  const res = await ngrokFetch(`${API_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as
    | (T & { message?: string })
    | null;
  if (!res.ok) {
    throw new Error(json?.message ?? `Checkout request failed (${res.status})`);
  }
  return json as T;
}

/**
 * Create the order + PaymentIntent on the backend. The price is computed
 * server-side; the returned clientSecret drives the PaymentElement.
 */
export function createPaymentIntent(input: {
  artworkId: string;
  size: "Small" | "Medium" | "Large";
  addressId: string;
  product?: "canvas" | "poster";
  /** Guests only: where Stripe sends the receipt (accounts use their email). */
  receiptEmail?: string;
}): Promise<CheckoutIntent> {
  return postJson<CheckoutIntent>("/api/checkout/payment-intent", input);
}

/**
 * Tell the backend the payment went through so it verifies with Stripe and
 * submits the Printful order. Idempotent (the webhook races it safely).
 */
export function finalizeOrder(orderId: string): Promise<OrderStatus> {
  return postJson<OrderStatus>(
    `/api/checkout/orders/${encodeURIComponent(orderId)}/finalize`,
  );
}
