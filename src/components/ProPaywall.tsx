import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  canSubscribe,
  restorePurchases,
  subscribe,
  type PaywallReason,
  type SubscriptionState,
} from "@/lib/subscription";
import {
  getProducts,
  isPluginMissing,
  PRO_ANNUAL,
  type ProProductId,
  type StoreProduct,
} from "@/lib/storekit";
import { GUILD_PERKS, WORLD } from "@/data/worldCopy";
import { APPLE_STANDARD_EULA_URL, openExternal, openLegal } from "@/lib/legal";
import { useAppState } from "./AppState";
import { sheetPanelScrollClass } from "./artwork-layout";
import { CloseIcon, CheckIcon } from "./Icons";
import type { ToastState } from "./Toast";
import { track } from "@/lib/telemetry";

const REASON_COPY: Record<PaywallReason, { title: string; lead: string }> = {
  "practice-quiz": {
    title: "Keep exploring",
    lead: `You've used your five free questions. ${WORLD.explorersGuild} unlocks ${WORLD.unchartedArchives}.`,
  },
  "topic-quiz": {
    title: "Unlock every trial",
    lead: `Free members may trial Ancient Egypt. ${WORLD.explorersGuild} opens every age and empire quiz.`,
  },
  "hi-res-download": {
    title: `Extract the ${WORLD.masterFile}`,
    lead: "Get the museum's largest original image, not the Standard download (up to 2000 px).",
  },
  settings: {
    title: WORLD.explorersGuild,
    lead: WORLD.subscribePitch,
  },
  "create-upload": {
    title: "Publish with the Guild",
    lead: `Uploading artwork is part of ${WORLD.explorersGuild}. Subscribe to submit work for review.`,
  },
};

/** "year" → "year", for "then $159.99/year". */
function perPeriod(period: string): string {
  return period ? `/${period}` : "";
}

/** 7 → "7-day", 30 → "1-month", 365 → "1-year" — how the trial is named. */
function trialLength(days: number): string {
  if (days >= 365 && days % 365 === 0) return `${days / 365}-year`;
  if (days >= 28 && days % 30 === 0) return `${days / 30}-month`;
  if (days > 7 && days % 7 === 0) return `${days / 7}-week`;
  return `${days}-day`;
}

/**
 * The App Store sometimes answers slowly or not at all (notably in the
 * sandbox App Review uses). A plan list that never arrives must turn into a
 * "try again" state, never an endless "Loading plans…".
 */
const PRODUCTS_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

interface ProPaywallProps {
  /** `null` keeps the sheet closed. */
  reason: PaywallReason | null;
  onClose: () => void;
  onSubscribed: (subscription: SubscriptionState) => void;
  showToast: (message: string, variant?: ToastState["variant"]) => void;
}

/**
 * The Explorer's Guild paywall.
 *
 * The layout is shaped by App Review guideline 3.1.2 as much as by design: a
 * subscription paywall MUST show the title, duration, price and an auto-renew
 * disclosure, and MUST link to Terms of Use and the Privacy Policy and offer
 * Restore Purchases. None of it is optional decoration.
 *
 * Guests can buy here without an account (5.1.1(v)); the sheet says an
 * account is optional and only adds access on other devices.
 *
 * Prices are never formatted here — `displayPrice` comes from StoreKit already
 * localised to the user's storefront currency. Formatting it ourselves would
 * show the wrong currency abroad, which is itself a rejection.
 */
export default function ProPaywall({
  reason,
  onClose,
  onSubscribed,
  showToast,
}: ProPaywallProps) {
  const { isGuest, resyncSubscription } = useAppState();
  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [selected, setSelected] = useState<ProProductId>(PRO_ANNUAL);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pluginMissing, setPluginMissing] = useState(false);
  /** Bumped by "Try again" to refetch the plans. */
  const [attempt, setAttempt] = useState(0);

  const available = canSubscribe();

  useEffect(() => {
    if (!reason) return;
    track("paywall_open", { reason: String(reason) });
    let cancelled = false;

    setLoading(true);
    setPluginMissing(false);
    withTimeout(getProducts(), PRODUCTS_TIMEOUT_MS)
      .then((list) => {
        if (cancelled) return;
        setProducts(list);
        if (list.length > 0 && !list.some((p) => p.id === selected)) {
          setSelected(list[0].id as ProProductId);
        }
      })
      .catch((err) => {
        // Left in release builds on purpose — this is the only trace of WHY
        // the paywall is empty (plugin missing vs. App Store returning
        // nothing), and it is invisible outside Safari's Web Inspector.
        console.error("[ProPaywall] getProducts failed:", err);
        if (!cancelled) {
          setProducts([]);
          setPluginMissing(isPluginMissing(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // `selected` intentionally omitted — refetching on selection would reset it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reason, attempt]);

  const handleSubscribe = async () => {
    setBusy(true);
    try {
      const outcome = await subscribe(selected);
      if (outcome.result === "cancelled") return; // silent — a normal choice
      if (outcome.result === "pending") {
        // Ask to Buy: the approval arrives on its own and unlocks the Guild.
        showToast(
          `Waiting for approval. ${WORLD.explorersGuild} unlocks as soon as the purchase is approved.`,
        );
        onClose();
        return;
      }
      if (outcome.result === "unconfirmed") {
        // Apple has taken the payment; only our confirmation is missing. The
        // purchase stays in the device's App Store entitlements, so keep
        // retrying in the background rather than asking them to pay again.
        track("pro_unconfirmed", { product: selected });
        showToast(
          `Payment received. ${WORLD.explorersGuild} unlocks as soon as the App Store confirms it, usually within a minute.`,
        );
        resyncSubscription();
        onClose();
        return;
      }
      track("pro_subscribed", { product: selected });
      onSubscribed(outcome.subscription);
      showToast(
        isGuest
          ? `${WORLD.explorersGuild} is active. Create a free account any time to use it on your other devices.`
          : `${WORLD.explorersGuild} is active`,
      );
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Purchase failed");
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    setBusy(true);
    try {
      const state = await restorePurchases();
      if (state.active) {
        onSubscribed(state);
        showToast(`${WORLD.explorersGuild} restored`);
        onClose();
      } else {
        showToast("No subscription found on this Apple Account");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Restore failed");
    } finally {
      setBusy(false);
    }
  };

  const copy = reason ? REASON_COPY[reason] : null;
  const chosen = products.find((p) => p.id === selected);
  const trialDays = chosen?.trialDays ?? 0;

  return (
    <AnimatePresence>
      {reason && copy && (
        <motion.div
          /* `absolute`, not `fixed` — every overlay in this app positions
             against MobileShell's `relative h-[100dvh]` root, which keeps the
             desktop phone-frame preview intact. z-index sits ABOVE QuizOverlay
             (65), since the practice gate leaves the quiz open underneath, and
             BELOW TermsView (82) so the Terms link opens on top of this. */
          className="absolute inset-0 z-[80] flex items-end justify-center bg-black/60 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.section
            className={`w-full max-w-md rounded-t-3xl bg-[#1b1b1f] px-6 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] pt-5 text-white ${sheetPanelScrollClass}`}
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", damping: 30, stiffness: 300 }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={WORLD.explorersGuild}
          >
            <header className="mb-5 flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300">
                  {WORLD.explorersGuild}
                </p>
                <h2 className="mt-1 text-2xl font-semibold">{copy.title}</h2>
                <p className="mt-1 text-sm text-white/60">{copy.lead}</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="rounded-full p-2 text-white/50 transition hover:bg-white/10 hover:text-white"
              >
                <CloseIcon />
              </button>
            </header>

            <ul className="mb-6 space-y-2.5">
              {GUILD_PERKS.map((perk) => (
                <li key={perk} className="flex items-start gap-3 text-sm">
                  <span className="mt-0.5 shrink-0 text-amber-300">
                    <CheckIcon />
                  </span>
                  <span className="text-white/80">{perk}</span>
                </li>
              ))}
            </ul>

            {!available ? (
              <p className="rounded-2xl bg-white/5 p-4 text-center text-sm text-white/60">
                {WORLD.explorersGuild} is available in the Narsil iPhone app.
              </p>
            ) : loading ? (
              <p className="py-6 text-center text-sm text-white/50">
                Loading plans…
              </p>
            ) : products.length === 0 ? (
              <div className="rounded-2xl bg-white/5 p-4 text-center text-sm text-white/60">
                <p>
                  {pluginMissing
                    ? // A build without NarsilStoreKit.swift compiled in — see
                      // native/ios/README.md. Only reachable in broken builds,
                      // never in a correctly assembled release.
                      "Subscriptions aren't available in this build of the app."
                    : "Couldn't load the plans from the App Store. Check your connection and try again."}
                </p>
                {!pluginMissing && (
                  <button
                    type="button"
                    onClick={() => setAttempt((n) => n + 1)}
                    className="mt-3 rounded-full border border-white/20 px-5 py-2 text-sm font-semibold text-white"
                  >
                    Try again
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="mb-4 space-y-2">
                  {products.map((product) => {
                    const isSelected = product.id === selected;
                    return (
                      <button
                        key={product.id}
                        type="button"
                        onClick={() => setSelected(product.id as ProProductId)}
                        aria-pressed={isSelected}
                        className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3.5 text-left transition ${
                          isSelected
                            ? "border-accent bg-accent/15"
                            : "border-white/10 bg-white/5"
                        }`}
                      >
                        <span>
                          <span className="block text-sm font-medium">
                            {product.displayName}
                          </span>
                          {/* Duration is a required disclosure, not a detail. */}
                          <span className="block text-xs text-white/50">
                            Billed every {product.period}
                            {product.trialDays > 0 &&
                              ` · ${trialLength(product.trialDays)} free trial`}
                          </span>
                        </span>
                        <span className="text-base font-semibold">
                          {product.displayPrice}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* With a free trial, the price billed afterwards must be the
                    most prominent pricing element — never just "free". */}
                {chosen && trialDays > 0 && (
                  <p className="mb-3 text-center text-white">
                    <span className="block text-lg font-semibold">
                      {chosen.displayPrice}
                      {perPeriod(chosen.period)}
                    </span>
                    <span className="block text-xs text-white/60">
                      after a {trialLength(trialDays)} free trial
                    </span>
                  </p>
                )}

                <button
                  type="button"
                  onClick={handleSubscribe}
                  disabled={busy}
                  className="w-full rounded-2xl bg-accent py-3.5 text-base font-semibold text-ink transition disabled:opacity-50"
                >
                  {busy
                    ? "Working…"
                    : trialDays > 0
                      ? `Start ${trialLength(trialDays)} free trial`
                      : chosen
                        ? `Subscribe for ${chosen.displayPrice}${perPeriod(chosen.period)}`
                        : "Subscribe"}
                </button>

                {/* Buying never requires an account (guideline 5.1.1(v)). */}
                {isGuest && (
                  <p className="mt-3 text-center text-[12px] leading-relaxed text-white/55">
                    No account needed. Your membership is tied to your Apple
                    Account. You can create a free Narsil account any time to
                    use it on your other devices.
                  </p>
                )}

                {/* Guideline 3.1.2 — the auto-renew terms must be on this screen,
                    not only in the App Store listing. */}
                <p className="mt-4 text-[11px] leading-relaxed text-white/45">
                  {chosen
                    ? `${chosen.displayName} renews automatically at ${chosen.displayPrice} per ${chosen.period} until cancelled. `
                    : "Your subscription renews automatically until cancelled. "}
                  {trialDays > 0
                    ? `Payment is charged to your Apple Account when the ${trialLength(trialDays)} free trial ends, unless you cancel at least 24 hours before it ends. Any unused portion of a free trial is forfeited when you purchase a subscription.`
                    : "Payment is charged to your Apple Account at confirmation of purchase."}{" "}
                  Cancel any time in Settings → [your name] → Subscriptions, at
                  least 24 hours before the current period ends.
                </p>
              </>
            )}

            {/* Restore and both legal links are on every state of the sheet,
                including "plans couldn't load", not only beside a price. */}
            <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-white/50">
              {available && (
                <>
                  <button
                    type="button"
                    onClick={handleRestore}
                    disabled={busy}
                    className="underline underline-offset-2 disabled:opacity-50"
                  >
                    Restore Purchases
                  </button>
                  <span aria-hidden>·</span>
                </>
              )}
              <button
                type="button"
                onClick={() => void openExternal(APPLE_STANDARD_EULA_URL)}
                className="underline underline-offset-2"
              >
                Terms of Use (EULA)
              </button>
              <span aria-hidden>·</span>
              <button
                type="button"
                onClick={() => void openLegal("privacy")}
                className="underline underline-offset-2"
              >
                Privacy Policy
              </button>
            </div>
          </motion.section>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
