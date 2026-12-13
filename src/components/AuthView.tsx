import { useState } from "react";
import { motion } from "framer-motion";
import {
  signInWithApple,
  signInWithEmail,
  signUpWithEmail,
  signInWithProvider,
} from "@/lib/auth";
import { openLegal } from "@/lib/legal";
import { GoogleGlyph, AppleGlyph, CloseIcon } from "./Icons";
import BrandMark from "./BrandMark";

type Mode = "signin" | "signup";

interface AuthViewProps {
  /** Called after a successful sign-in / sign-up, or when dismissed as guest. */
  onClose: () => void;
}

export default function AuthView({ onClose }: AuthViewProps) {
  const [mode, setMode] = useState<Mode>("signin");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submitEmail = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "signin") {
        const { error } = await signInWithEmail(email, password);
        if (error) setError(error.message);
        else onClose();
      } else {
        const { data, error } = await signUpWithEmail(email, password, fullName);
        const session = "session" in data ? data.session : null;
        if (error) setError(error.message);
        else if (data.user && !session) {
          setNotice("Check your inbox to confirm your email, then sign in.");
        } else {
          onClose();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  const apple = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      // Native sheet on iOS: the session exists as soon as this resolves.
      const { completed } = await signInWithApple();
      if (completed) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  };

  const google = async () => {
    setError(null);
    setNotice(null);
    try {
      await signInWithProvider("google");
      // Native flow resolves via the deep-link listener; web redirects away.
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    }
  };

  const canSubmit = email.trim() !== "" && password.trim() !== "" && !busy;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="absolute inset-0 z-[90] flex flex-col overflow-y-auto bg-ink px-6 pb-10 pt-[calc(env(safe-area-inset-top)+2.5rem)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <button
        onClick={onClose}
        aria-label="Close"
        className="absolute right-5 top-[calc(env(safe-area-inset-top)+1.5rem)] flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/70 transition-colors hover:text-white after:absolute after:-inset-2 after:content-['']"
      >
        <CloseIcon className="h-4 w-4" />
      </button>

      {/* Brand */}
      <BrandMark
        size={56}
        showWordmark
        wordmarkClassName="text-[11px] font-semibold uppercase tracking-[0.28em] text-white"
      />

      <h1 className="mt-10 font-serif text-[2rem] leading-tight text-white">
        {mode === "signin" ? "Welcome back" : "Create your account"}
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-white/55">
        Optional. Sync your saved art, likes, follows and Guild membership
        across your devices. You can keep exploring as a guest.
      </p>

      {/* OAuth */}
      <div className="mt-8 space-y-3">
        {/* Apple's HIG: a custom Sign in with Apple button must be black or
            white (white on dark backgrounds) with a matching logo and title. */}
        <button
          onClick={() => void apple()}
          disabled={busy}
          className="flex w-full items-center justify-center gap-2.5 rounded-full bg-white py-3.5 text-sm font-semibold text-black transition-transform active:scale-[0.98] disabled:opacity-60"
        >
          <AppleGlyph className="h-[18px] w-[18px] -mt-0.5" />
          Continue with Apple
        </button>
        <button
          onClick={() => void google()}
          className="flex w-full items-center justify-center gap-2.5 rounded-full border border-white/15 bg-white/5 py-3.5 text-sm font-medium text-white transition-colors hover:bg-white/10"
        >
          <GoogleGlyph className="h-[18px] w-[18px]" />
          Continue with Google
        </button>
      </div>

      {/* Divider */}
      <div className="my-6 flex items-center gap-3 text-[11px] font-medium uppercase tracking-[0.18em] text-white/50">
        <span className="h-px flex-1 bg-white/10" />
        or
        <span className="h-px flex-1 bg-white/10" />
      </div>

      {/* Name (sign-up only) + email + password */}
      <div className="space-y-3">
        {mode === "signup" && (
          <input
            type="text"
            autoComplete="name"
            placeholder="Full name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="w-full rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3.5 text-sm text-white placeholder:text-white/45 transition-colors focus:border-white/25 focus:outline-none"
          />
        )}
        <input
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3.5 text-sm text-white placeholder:text-white/45 transition-colors focus:border-white/25 focus:outline-none"
        />
        <input
          type="password"
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && canSubmit && submitEmail()}
          className="w-full rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3.5 text-sm text-white placeholder:text-white/45 transition-colors focus:border-white/25 focus:outline-none"
        />
      </div>

      {error && <p className="mt-3 text-sm text-red-400">{error}</p>}
      {notice && <p className="mt-3 text-sm text-emerald-300">{notice}</p>}

      <button
        onClick={submitEmail}
        disabled={!canSubmit}
        className="mt-5 w-full rounded-full bg-accent py-3.5 text-sm font-semibold text-ink transition-transform active:scale-[0.98] disabled:cursor-default disabled:opacity-40"
      >
        {busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Sign up"}
      </button>

      <button
        onClick={() => {
          setMode(mode === "signin" ? "signup" : "signin");
          setError(null);
          setNotice(null);
        }}
        className="mt-6 text-center text-sm text-white/55 transition-colors hover:text-white/80"
      >
        {mode === "signin" ? (
          <>
            New to Narsil?{" "}
            <span className="font-medium text-white">Create an account</span>
          </>
        ) : (
          <>
            Already have an account?{" "}
            <span className="font-medium text-white">Sign in</span>
          </>
        )}
      </button>

      <button
        onClick={onClose}
        className="mx-auto mt-4 text-center text-[13px] text-white/50 transition-colors hover:text-white/60"
      >
        Continue as guest
      </button>

      <p className="mt-auto pt-8 text-center text-[11px] leading-relaxed text-white/50">
        By continuing you agree to Narsil&apos;s{" "}
        <button
          type="button"
          onClick={() => void openLegal("terms")}
          className="underline underline-offset-2"
        >
          Terms of Use
        </button>{" "}
        and acknowledge our{" "}
        <button
          type="button"
          onClick={() => void openLegal("privacy")}
          className="underline underline-offset-2"
        >
          Privacy Policy
        </button>
        .
      </p>
    </motion.div>
  );
}
