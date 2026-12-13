/**
 * Admin dashboard — Reports tab (App Review guideline 1.2).
 *
 * Every report a member or guest files on a comment, an uploaded work or a
 * user lands here. Apple expects "timely responses to concerns": the app
 * promises review within 24 hours, and the tab carries a badge while reports
 * are open. Remove deletes the comment (or hides the work); Remove + suspend
 * also stops the author posting. See supabase/moderation.sql.
 */
import { useCallback, useEffect, useState } from "react";
import {
  fetchAdminReports,
  REPORT_REASONS,
  resolveReport,
  type AdminReportRow,
  type ReportAction,
  type ReportStatus,
} from "@/lib/moderation";
import { AdminState, Chip, FilterTabs, Pager, fmtDate } from "./admin-ui";
import type { ToastState } from "./Toast";

const PAGE_SIZE = 20;

const STATUS_TABS: { id: ReportStatus | "all"; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "removed", label: "Removed" },
  { id: "dismissed", label: "Dismissed" },
  { id: "all", label: "All" },
];

const TARGET_LABEL: Record<AdminReportRow["target_type"], string> = {
  comment: "Comment",
  artwork: "Uploaded work",
  user: "Member",
};

function reasonLabel(reason: string): string {
  return REPORT_REASONS.find((r) => r.id === reason)?.label ?? reason;
}

interface AdminReportsProps {
  showToast: (message: string, variant?: ToastState["variant"]) => void;
  /** Called after a report is resolved so the tab badge can refresh. */
  onChanged?: () => void;
}

export default function AdminReports({ showToast, onChanged }: AdminReportsProps) {
  const [status, setStatus] = useState<ReportStatus | "all">("open");
  const [rows, setRows] = useState<AdminReportRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await fetchAdminReports({ status, offset, limit: PAGE_SIZE });
      setRows(page.rows);
      setTotal(page.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load reports.");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [status, offset]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (row: AdminReportRow, action: ReportAction) => {
    if (busy) return;
    setBusy(row.id);
    try {
      await resolveReport(row.id, action);
      showToast(
        action === "dismiss"
          ? "Report dismissed"
          : action === "remove"
            ? "Content removed"
            : "Content removed and author suspended",
      );
      onChanged?.();
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not update the report.", "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-5 space-y-3">
      <FilterTabs
        value={status}
        options={STATUS_TABS}
        onChange={(next) => {
          setStatus(next);
          setOffset(0);
        }}
      />

      <AdminState
        loading={loading}
        error={error}
        empty={rows.length === 0}
        emptyLabel={status === "open" ? "No open reports. All clear." : "No reports here."}
        onRetry={() => void load()}
      />

      {!loading &&
        rows.map((row) => {
          const who = row.reported_name || row.reported_email || "Unknown member";
          return (
            <div
              key={row.id}
              className="rounded-2xl border border-white/10 bg-white/[0.04] p-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium text-white">
                    {TARGET_LABEL[row.target_type]} · {reasonLabel(row.reason)}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-white/45">
                    {who}
                    {row.reported_suspended_at ? " (suspended)" : ""} · reported{" "}
                    {fmtDate(row.created_at)}
                    {row.report_count > 1 ? ` · ${row.report_count} reports` : ""}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                    row.status === "open"
                      ? "bg-amber-300/15 text-amber-200"
                      : row.status === "removed"
                        ? "bg-red-500/15 text-red-200"
                        : "bg-white/10 text-white/60"
                  }`}
                >
                  {row.status}
                </span>
              </div>

              <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-black/25 px-3 py-2 text-sm text-white/80">
                {row.content_snapshot || "(no text — open the item to review it)"}
              </p>
              {row.details && (
                <p className="mt-1.5 text-xs text-white/50">Reporter's note: {row.details}</p>
              )}
              {!row.content_live && row.status === "open" && (
                <p className="mt-1.5 text-xs text-white/45">
                  Already deleted or hidden — dismiss to close.
                </p>
              )}

              {row.status === "open" && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Chip
                    label="Remove"
                    tone="danger"
                    disabled={busy === row.id}
                    onClick={() => void act(row, "remove")}
                  />
                  {row.reported_user_id && !row.reported_suspended_at && (
                    <Chip
                      label="Remove + suspend"
                      tone="danger"
                      disabled={busy === row.id}
                      onClick={() => void act(row, "remove_and_suspend")}
                    />
                  )}
                  <Chip
                    label="Dismiss"
                    disabled={busy === row.id}
                    onClick={() => void act(row, "dismiss")}
                  />
                </div>
              )}
            </div>
          );
        })}

      <Pager offset={offset} limit={PAGE_SIZE} total={total} onOffset={setOffset} />
    </div>
  );
}
