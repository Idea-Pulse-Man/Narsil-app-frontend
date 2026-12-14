/**
 * Authentication helpers (email/password + Google/Apple OAuth).
 * ---------------------------------------------------------------------------
 * The app already signs users in anonymously (see `userData.ensureSession`) so
 * saved/liked/following work before login. These helpers UPGRADE that guest to
 * a real account when possible so their data carries over.
 *
 * Google on iOS: `signInWithOAuth` can't redirect a native WebView the way a
 * browser tab can, so we open Google in an in-app Safari view and let it
 * deep-link back into the app via the `com.narsil.museum://auth-callback`
 * scheme. `initNativeAuthListener` (called once at startup) catches that
 * redirect and exchanges the PKCE `code` for a session.
 *
 * Apple on iOS: native Sign in with Apple (`NarsilAppleSignIn.swift`) — Apple's
 * own sheet returns an identity token and we hand it to Supabase with
 * `signInWithIdToken`. No browser, no redirect, and no OAuth client secret to
 * rotate every six months. Supabase only needs the Apple provider enabled
 * with the bundle id `com.narsil.museum` under Client IDs.
 */

import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { supabase, IS_NATIVE as isNative } from "./supabase";
import { waitForGuestSession } from "./userData";

export type OAuthProvider = "google" | "apple";

interface AppleSignInResult {
  idToken: string;
  user: string;
  authorizationCode?: string;
  email?: string;
  givenName?: string;
  familyName?: string;
}

interface NarsilAppleSignInPlugin {
  signIn(options: { nonce: string }): Promise<AppleSignInResult>;
}

const NativeAppleSignIn = registerPlugin<NarsilAppleSignInPlugin>("NarsilAppleSignIn");

/** True where the native Sign in with Apple sheet exists (the iOS app). */
function hasNativeAppleSignIn(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "ios";
}

/** 32 random bytes as hex — the raw nonce for one Sign in with Apple request. */
function randomNonce(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function pluginErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  return (err as { code?: string }).code;
}

/** Custom URL scheme registered in the iOS project (see Info.plist). */
const NATIVE_REDIRECT = "com.narsil.museum://auth-callback";

function ensureClient() {
  if (!supabase) throw new Error("Authentication is not configured.");
  return supabase;
}

/** Sign in with an existing email + password. */
export async function signInWithEmail(email: string, password: string) {
  const client = ensureClient();
  await waitForGuestSession();
  return client.auth.signInWithPassword({ email, password });
}

/**
 * Create an account. If the current session is an anonymous guest we upgrade it
 * in place (`updateUser`) so their saved art carries over; otherwise we do a
 * fresh sign-up. `fullName` is stored in user metadata, which the database
 * trigger copies into `profiles.full_name`.
 */
export async function signUpWithEmail(
  email: string,
  password: string,
  fullName?: string,
) {
  const client = ensureClient();
  const metadata = fullName?.trim() ? { full_name: fullName.trim() } : undefined;
  // Upgrading the guest in place needs the guest session to exist first.
  await waitForGuestSession();
  const { data } = await client.auth.getSession();
  if (data.session?.user?.is_anonymous) {
    return client.auth.updateUser({ email, password, data: metadata });
  }
  return client.auth.signUp({
    email,
    password,
    options: metadata ? { data: metadata } : undefined,
  });
}

/**
 * Sign in with Apple.
 *
 * iOS app: Apple's native sheet, then `signInWithIdToken`. Resolves
 * `{ completed: true }` once the session exists, or `{ completed: false }`
 * when the person closes the sheet (not an error). Elsewhere it falls back to
 * the web OAuth redirect, which needs a Services ID configured in Supabase.
 */
export async function signInWithApple(): Promise<{ completed: boolean }> {
  const client = ensureClient();
  if (!hasNativeAppleSignIn()) {
    await signInWithProvider("apple");
    return { completed: false };
  }

  const nonce = randomNonce();
  let result: AppleSignInResult;
  try {
    result = await NativeAppleSignIn.signIn({ nonce });
  } catch (err) {
    const code = pluginErrorCode(err);
    if (code === "CANCELLED") return { completed: false };
    if (code === "UNIMPLEMENTED") {
      // A build without NarsilAppleSignIn.swift registered — see
      // native/ios/README.md. Only reachable in a broken build.
      throw new Error("Sign in with Apple isn't available in this build of the app.");
    }
    throw new Error("Sign in with Apple didn't complete. Please try again.");
  }

  // A launch-time guest sign-in still in flight would land after this one
  // and replace the member's session with a new guest.
  await waitForGuestSession();
  const { error } = await client.auth.signInWithIdToken({
    provider: "apple",
    token: result.idToken,
    nonce,
  });
  if (error) {
    console.warn("Auth: Apple ID token rejected.", error.message);
    throw new Error("Sign in with Apple didn't complete. Please try again.");
  }

  // Apple shares the name only on the very first sign-in, so save it now.
  // The profiles trigger copies `full_name` from user metadata.
  const fullName = [result.givenName, result.familyName]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(" ")
    .trim();
  if (fullName) {
    const { error: nameError } = await client.auth.updateUser({
      data: {
        full_name: fullName,
        given_name: result.givenName ?? null,
        family_name: result.familyName ?? null,
      },
    });
    if (nameError) console.warn("Auth: could not save Apple name.", nameError.message);
  }
  return { completed: true };
}

/** Start an OAuth sign-in. On iOS this opens an in-app browser. */
export async function signInWithProvider(provider: OAuthProvider) {
  const client = ensureClient();
  const { data, error } = await client.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: isNative ? NATIVE_REDIRECT : window.location.origin,
      // On native we open the URL ourselves instead of a full-page redirect.
      skipBrowserRedirect: isNative,
    },
  });
  if (error) throw error;
  if (isNative && data?.url) {
    await Browser.open({ url: data.url, presentationStyle: "popover" });
  }
}

/**
 * Sign the user out (returns them to an anonymous/guest state on next load).
 * Offline, the server-side sign-out fails and supabase-js then keeps the
 * session; drop it locally anyway, or "Signed out" would be untrue.
 */
export async function signOut() {
  if (!supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) await supabase.auth.signOut({ scope: "local" });
}

/**
 * Complete a web sign-in that returned via a redirect (OAuth, magic link, or an
 * email-confirmation link). Reads the `?code=` from the current URL, exchanges
 * it for a session, then strips the auth params so a refresh can't reuse a
 * spent code. Returns true when a session was established. No-ops on native.
 */
export async function completeAuthFromUrl(): Promise<boolean> {
  if (!supabase || isNative || typeof window === "undefined") return false;
  try {
    const parsed = new URL(window.location.href);
    const errorDescription = parsed.searchParams.get("error_description");
    if (errorDescription) {
      console.warn("Auth: redirect returned an error.", errorDescription);
    }
    const code = parsed.searchParams.get("code");
    if (!code) return false;

    const { error } = await supabase.auth.exchangeCodeForSession(code);

    // Clean the URL regardless, so the spent code doesn't linger / retry.
    for (const key of ["code", "error", "error_code", "error_description"]) {
      parsed.searchParams.delete(key);
    }
    window.history.replaceState(
      {},
      "",
      parsed.pathname + parsed.search + parsed.hash,
    );

    if (error) {
      console.warn("Auth: code exchange failed.", error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn("Auth: failed to complete redirect sign-in.", err);
    return false;
  }
}

let listenerRegistered = false;

/**
 * Register the deep-link listener that completes native OAuth. Safe to call
 * multiple times; only the first call takes effect and it no-ops on web.
 */
export function initNativeAuthListener() {
  if (!isNative || listenerRegistered || !supabase) return;
  listenerRegistered = true;
  const client = supabase;

  void App.addListener("appUrlOpen", async ({ url }) => {
    if (!url.startsWith(NATIVE_REDIRECT)) return;
    try {
      const parsed = new URL(url);
      const code = parsed.searchParams.get("code");
      if (code) {
        await waitForGuestSession();
        const { error } = await client.auth.exchangeCodeForSession(code);
        if (error) console.warn("Auth: OAuth code exchange failed.", error.message);
      }
    } catch (err) {
      console.warn("Auth: failed to complete OAuth redirect.", err);
    } finally {
      // Close the in-app Safari view now that we're back in the app.
      try {
        await Browser.close();
      } catch {
        /* browser already closed */
      }
    }
  });
}
