import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  reportContent,
  REPORT_REASONS,
  REPORT_RESPONSE_PROMISE,
  type ReportReason,
  type ReportTarget,
} from "@/lib/moderation";
import type { ToastState } from "./Toast";
import { sheetPanelScrollClass } from "./artwork-layout";

interface ReportSheetProps {
  /** What is being reported; `null` keeps the sheet closed. */
  target: { type: ReportTarget; id: string; label: string } | null;
  onClose: () => void;
  showToast: (message: string, variant?: ToastState["variant"]) => void;
}

/**
 * "Report this" for member-uploaded works (App Review guideline 1.2). Comments
 * have their own menu inside ArtDiscussion; both write to content_reports,
 * which admins review in Admin → Reports.
 */
export default function ReportSheet({ target, onClose, showToast }: ReportSheetProps) {
  const [busy, setBusy] = useState(false);

  const submit = async (reason: ReportReason) => {
    if (!target || busy) return;
    setBusy(true);
    try {
      await reportContent({ targetType: target.type, targetId: target.id, reason });
      showToast(`Thanks for reporting. ${REPORT_RESPONSE_PROMISE}`);
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Couldn't send the report.", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatePresence>
      {target && (
        <motion.div
          className="absolute inset-0 z-[75] flex items-end justify-center bg-black/60 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => !busy && onClose()}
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
            aria-label="Report"
          >
            <h2 className="font-serif text-xl">Report “{target.label}”</h2>
            <p className="mt-1 text-xs text-white/50">{REPORT_RESPONSE_PROMISE}</p>
            <div className="mt-3 space-y-1">
              {REPORT_REASONS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  disabled={busy}
                  onClick={() => void submit(r.id)}
                  className="w-full rounded-2xl px-3 py-3 text-left text-sm text-white hover:bg-white/[0.06] disabled:opacity-50"
                >
                  {r.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="mt-3 w-full py-2 text-center text-xs text-white/50"
            >
              Cancel
            </button>
          </motion.section>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
