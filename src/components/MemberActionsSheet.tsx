import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  REPORT_REASONS,
  REPORT_RESPONSE_PROMISE,
  blockUser,
  reportContent,
  type ReportReason,
} from "@/lib/moderation";
import { sheetPanelScrollClass } from "./artwork-layout";

export interface MemberTarget {
  userId: string;
  name: string;
}

interface MemberActionsSheetProps {
  /** The member acted on; `null` keeps the sheet closed. */
  member: MemberTarget | null;
  onClose: () => void;
  /** Called after a successful block, so the caller can hide the member now. */
  onBlocked: (userId: string) => void;
}

type Step = "menu" | "report" | "done";

/**
 * Report or block another member from a Hall leaderboard row (App Review
 * guideline 1.2: names and avatars on the boards are user-generated content).
 * Self-contained — it shows its own confirmation rather than needing a toast,
 * because the boards render inside the quiz overlays.
 */
export default function MemberActionsSheet({ member, onClose, onBlocked }: MemberActionsSheetProps) {
  const [step, setStep] = useState<Step>("menu");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!member) return;
    setStep("menu");
    setMessage(null);
    setError(null);
  }, [member]);

  const report = async (reason: ReportReason) => {
    if (!member || busy) return;
    setBusy(true);
    setError(null);
    try {
      await reportContent({ targetType: "user", targetId: member.userId, reason });
      setMessage(`Thanks for reporting. ${REPORT_RESPONSE_PROMISE}`);
      setStep("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send the report.");
    } finally {
      setBusy(false);
    }
  };

  const block = async () => {
    if (!member || busy) return;
    setBusy(true);
    setError(null);
    try {
      await blockUser(member.userId);
      onBlocked(member.userId);
      setMessage(
        `${member.name} is blocked. You won't see their comments or their place on the boards.`,
      );
      setStep("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't block this member.");
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    if (!busy) onClose();
  };

  // Portalled to <body>: the boards sit inside scrolling, transformed quiz
  // frames that would otherwise clip a fixed overlay.
  return createPortal(
    <AnimatePresence>
      {member && (
        <motion.div
          className="fixed inset-0 z-[95] flex items-end justify-center bg-black/60 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={close}
        >
          <motion.section
            className={`w-full max-w-md rounded-t-3xl bg-[#1b1b1f] px-5 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] pt-5 text-white ${sheetPanelScrollClass}`}
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", damping: 30, stiffness: 300 }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={`Actions for ${member.name}`}
          >
            <h2 className="truncate font-serif text-xl">{member.name}</h2>

            {step === "menu" && (
              <div className="mt-3 space-y-1">
                <button
                  type="button"
                  onClick={() => setStep("report")}
                  className="w-full rounded-2xl px-3 py-3 text-left text-sm text-white hover:bg-white/[0.06]"
                >
                  Report this member
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void block()}
                  className="w-full rounded-2xl px-3 py-3 text-left text-sm text-red-300 hover:bg-white/[0.06] disabled:opacity-50"
                >
                  Block this member
                </button>
              </div>
            )}

            {step === "report" && (
              <>
                <p className="mt-1 text-xs text-white/50">
                  What's wrong with their name or photo? {REPORT_RESPONSE_PROMISE}
                </p>
                <div className="mt-3 space-y-1">
                  {REPORT_REASONS.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      disabled={busy}
                      onClick={() => void report(r.id)}
                      className="w-full rounded-2xl px-3 py-3 text-left text-sm text-white hover:bg-white/[0.06] disabled:opacity-50"
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </>
            )}

            {step === "done" && message && (
              <p className="mt-3 text-sm leading-relaxed text-white/80">{message}</p>
            )}

            {error && <p className="mt-3 text-sm text-red-300">{error}</p>}

            <button
              type="button"
              disabled={busy}
              onClick={close}
              className="mt-3 w-full py-2 text-center text-xs text-white/50"
            >
              {step === "done" ? "Done" : "Cancel"}
            </button>
          </motion.section>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
