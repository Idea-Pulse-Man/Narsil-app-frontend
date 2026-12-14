/**
 * Privacy Policy, Terms of Use and Support pages.
 * ---------------------------------------------------------------------------
 * App Review requires a privacy policy link inside the app (guideline
 * 5.1.1(i)), Terms of Use and Privacy links on the subscription paywall
 * (3.1.2), and an easy way to contact support (1.5).
 *
 * The pages are served by the Narsil backend (narsil-museum-backend
 * `public/legal/`), on the same host the app already talks to, so they are up
 * whenever the app works. The same URLs go into App Store Connect:
 *   Privacy Policy URL → {API_URL}/privacy
 *   Support URL        → {API_URL}/support
 */
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { API_URL } from "./api";

export type LegalPage = "privacy" | "terms" | "support";

export const LEGAL_URLS: Record<LegalPage, string> = {
  privacy: `${API_URL}/privacy`,
  terms: `${API_URL}/terms`,
  support: `${API_URL}/support`,
};

/**
 * Apple's standard licence agreement. Narsil uses it for App Store purchases;
 * our own Terms of Use page links to it as well.
 */
export const APPLE_STANDARD_EULA_URL =
  "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/";

/** Licence of Wikipedia text (artist bios), linked wherever a bio is shown. */
export const CC_BY_SA_URL = "https://creativecommons.org/licenses/by-sa/4.0/";

/** Open a URL in the in-app browser on iOS, or a new tab on the web. */
export async function openExternal(url: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    try {
      await Browser.open({ url });
      return;
    } catch {
      // Fall through to a plain window.open.
    }
  }
  window.open(url, "_blank", "noopener");
}

export function openLegal(page: LegalPage): Promise<void> {
  return openExternal(LEGAL_URLS[page]);
}
