/**
 * Moderation for user-generated content (App Review guideline 1.2).
 * ---------------------------------------------------------------------------
 * Members and guests can REPORT a comment or an uploaded artwork and BLOCK
 * another member (their comments disappear for the blocker). Admins review
 * reports in Admin → Reports and can remove the content and suspend the
 * author. The rules live in `supabase/moderation.sql`; the word filter there
 * also rejects slurs and strong profanity when a comment is posted.
 */
import { supabase } from "./supabase";
import { API_URL } from "./api";

export type ReportTarget = "comment" | "artwork" | "user";

export type ReportReason =
  | "spam"
  | "harassment"
  | "hate"
  | "sexual"
  | "violence"
  | "other";

export const REPORT_REASONS: { id: ReportReason; label: string }[] = [
  { id: "harassment", label: "Harassment or bullying" },
  { id: "hate", label: "Hate speech or slurs" },
  { id: "sexual", label: "Sexual content" },
  { id: "violence", label: "Violence or threats" },
  { id: "spam", label: "Spam or scam" },
  { id: "other", label: "Something else" },
];

/** How fast reports are reviewed — said in the app, the Terms and /support. */
export const REPORT_RESPONSE_PROMISE = "We review every report within 24 hours.";

function client() {
  if (!supabase) throw new Error("Reporting isn't available right now.");
  return supabase;
}

/** Postgres unique violation: already reported / already blocked. */
const UNIQUE_VIOLATION = "23505";

/** Send a report. Reporting the same item twice counts as success. */
export async function reportContent(input: {
  targetType: ReportTarget;
  targetId: string;
  reason: ReportReason;
  details?: string;
}): Promise<void> {
  const { error } = await client()
    .from("content_reports")
    .insert({
      target_type: input.targetType,
      target_id: input.targetId,
      reason: input.reason,
      details: input.details?.trim().slice(0, 500) || null,
    });
  if (error && error.code !== UNIQUE_VIOLATION) {
    console.warn("Supabase: report failed.", error.message);
    throw new Error("Couldn't send the report. Please try again, or email us from Profile → Contact admin.");
  }
  // Tell the moderators now rather than whenever they next open the console.
  // Best-effort: the report itself is already saved.
  if (!error) void alertModerators();
}

async function alertModerators(): Promise<void> {
  try {
    const { data } = await client().auth.getSession();
    const token = data.session?.access_token;
    if (!token) return;
    await fetch(`${API_URL}/api/me/reported`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    /* the admin console still shows the report */
  }
}

/** Hide everything a user posts, for the current user only. */
export async function blockUser(userId: string): Promise<void> {
  const { error } = await client().from("user_blocks").insert({ blocked_id: userId });
  if (error && error.code !== UNIQUE_VIOLATION) {
    console.warn("Supabase: block failed.", error.message);
    throw new Error("Couldn't block this member. Please try again.");
  }
}

export async function unblockUser(userId: string): Promise<void> {
  const { error } = await client().from("user_blocks").delete().eq("blocked_id", userId);
  if (error) {
    console.warn("Supabase: unblock failed.", error.message);
    throw new Error("Couldn't unblock this member. Please try again.");
  }
}

/** Ids the current user has blocked. [] when signed out or not set up. */
export async function fetchBlockedUserIds(): Promise<string[]> {
  if (!supabase) return [];
  try {
    const { data, error } = await supabase.from("user_blocks").select("blocked_id");
    if (error) return [];
    return (data ?? []).map((row) => row.blocked_id as string);
  } catch {
    return [];
  }
}

// --- Admin -----------------------------------------------------------------

export type ReportStatus = "open" | "removed" | "dismissed";
export type ReportAction = "remove" | "remove_and_suspend" | "dismiss";

export interface AdminReportRow {
  id: string;
  target_type: ReportTarget;
  target_id: string;
  reason: ReportReason;
  details: string | null;
  content_snapshot: string | null;
  status: ReportStatus;
  created_at: string;
  resolved_at: string | null;
  reported_user_id: string | null;
  reported_name: string | null;
  reported_email: string | null;
  reported_suspended_at: string | null;
  reporter_id: string;
  reporter_name: string | null;
  report_count: number;
  content_live: boolean;
}

export async function fetchAdminReports(opts: {
  status: ReportStatus | "all";
  offset: number;
  limit: number;
}): Promise<{ total: number; rows: AdminReportRow[] }> {
  const { data, error } = await client().rpc("admin_list_reports", {
    filter_status: opts.status,
    page_limit: opts.limit,
    page_offset: opts.offset,
  });
  if (error) {
    if (/admin_list_reports|function .* does not exist|PGRST202/i.test(error.message)) {
      throw new Error("Reports aren't set up yet. In Supabase, run supabase/moderation.sql.");
    }
    throw new Error(error.message);
  }
  const page = (data ?? {}) as { total?: number; rows?: AdminReportRow[] };
  return { total: page.total ?? 0, rows: page.rows ?? [] };
}

export async function resolveReport(reportId: string, action: ReportAction): Promise<void> {
  const { error } = await client().rpc("admin_resolve_report", {
    report_id: reportId,
    action,
  });
  if (error) throw new Error(error.message);
}

/** Open reports, for the admin tab badge. 0 when not set up. */
export async function fetchOpenReportCount(): Promise<number> {
  if (!supabase) return 0;
  try {
    const { data, error } = await supabase.rpc("admin_open_report_count");
    if (error) return 0;
    return typeof data === "number" ? data : 0;
  } catch {
    return 0;
  }
}
