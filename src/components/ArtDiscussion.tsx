import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { Artwork } from "@/data";
import { SUPABASE_ENABLED } from "@/lib/supabase";
import {
  addComment,
  deleteComment,
  fetchComments,
  subscribeComments,
  COMMENT_MAX,
  type Comment,
} from "@/lib/comments";
import {
  blockUser,
  fetchBlockedUserIds,
  reportContent,
  REPORT_REASONS,
  REPORT_RESPONSE_PROMISE,
  type ReportReason,
} from "@/lib/moderation";
import { useAppState } from "./AppState";
import ArtistAvatar from "./ArtistAvatar";
import { CommentIcon, CloseIcon, FlagIcon, MoreIcon, TrashIcon } from "./Icons";

interface ArtDiscussionProps {
  artwork: Artwork;
  open: boolean;
  onClose: () => void;
}

/** Monogram initials from a display name (up to two letters). */
function initialsOf(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Compact relative time: "now", "5m", "2h", "3d", or a date beyond a week. */
function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (secs < 45) return "now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.round(hrs / 24);
  if (days < 7) return `${days}d`;
  return new Date(then).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

/** The word filter's rejection (supabase/moderation.sql) is shown verbatim. */
function postErrorMessage(err: unknown): string {
  const message =
    err && typeof err === "object" && "message" in err
      ? String((err as { message?: unknown }).message ?? "")
      : "";
  if (/isn't allowed on Narsil/i.test(message)) return message;
  if (/row-level security|violates row-level/i.test(message)) {
    return "Your account can't post comments right now.";
  }
  return "Couldn't post your comment. Please try again.";
}

/** What the per-comment menu is showing. */
type MenuState =
  | { kind: "actions"; comment: Comment }
  | { kind: "report"; comment: Comment }
  | { kind: "block"; comment: Comment };

/**
 * Public per-artwork discussion.
 *
 * App Review guideline 1.2 (user-generated content): every comment can be
 * reported and its author blocked; a word filter runs on the server; posting
 * needs a real account (guests can read, report and block); reports reach
 * Admin → Reports. See supabase/moderation.sql.
 */
export default function ArtDiscussion({
  artwork,
  open,
  onClose,
}: ArtDiscussionProps) {
  const { user, profile, isGuest, requestSignIn } = useAppState();

  const [comments, setComments] = useState<Comment[]>([]);
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [menuBusy, setMenuBusy] = useState(false);
  /** Authors the viewer blocked, and single comments they reported. */
  const [blocked, setBlocked] = useState<ReadonlySet<string>>(new Set());
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(new Set());

  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;

  // Merge helper — keep the thread ordered and free of duplicate ids (a comment
  // can arrive both from our own POST response and from the realtime stream).
  const upsert = useCallback((incoming: Comment) => {
    if (blockedRef.current.has(incoming.user_id)) return;
    setComments((prev) => {
      if (prev.some((c) => c.id === incoming.id)) return prev;
      const next = [...prev, incoming];
      next.sort((a, b) => a.created_at.localeCompare(b.created_at));
      return next;
    });
  }, []);

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }, []);

  // Load the thread + subscribe to live inserts while the sheet is open.
  useEffect(() => {
    if (!open || !SUPABASE_ENABLED) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setNotice(null);
    setMenu(null);

    void (async () => {
      const [rows, blockedIds] = await Promise.all([
        fetchComments(artwork.id),
        fetchBlockedUserIds(),
      ]);
      if (cancelled) return;
      const blockedSet = new Set(blockedIds);
      setBlocked(blockedSet);
      blockedRef.current = blockedSet;
      setComments(rows.filter((c) => !blockedSet.has(c.user_id)));
      setLoading(false);
      scrollToBottom();
    })();

    const unsubscribe = subscribeComments(artwork.id, (c) => {
      if (!cancelled) upsert(c);
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [open, artwork.id, upsert, scrollToBottom]);

  // Close on Escape for keyboard users.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (menu) setMenu(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, menu]);

  const meta = (user?.user_metadata ?? {}) as { full_name?: string; name?: string };
  // Shown publicly next to the comment. Never "You" (that's what everyone
  // else would read) and never the email address.
  const displayName =
    profile?.full_name?.trim() || meta.full_name?.trim() || meta.name?.trim() || "Member";

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const body = text.trim();
      if (!body || submitting || isGuest) return;

      setSubmitting(true);
      setError(null);
      setNotice(null);

      // Optimistic row so the comment shows instantly; reconciled on response.
      const tempId = `temp-${Date.now()}`;
      const optimistic: Comment = {
        id: tempId,
        artwork_id: artwork.id,
        user_id: user?.id ?? "me",
        author_name: displayName,
        author_avatar: profile?.avatar_url ?? null,
        body,
        created_at: new Date().toISOString(),
      };
      setComments((prev) => [...prev, optimistic]);
      setText("");
      scrollToBottom();

      try {
        const saved = await addComment({
          artworkId: artwork.id,
          body,
          authorName: displayName,
          authorAvatar: profile?.avatar_url ?? null,
        });
        setComments((prev) => {
          const withoutTemp = prev.filter((c) => c.id !== tempId);
          if (!saved || withoutTemp.some((c) => c.id === saved.id)) {
            return withoutTemp;
          }
          const next = [...withoutTemp, saved];
          next.sort((a, b) => a.created_at.localeCompare(b.created_at));
          return next;
        });
      } catch (err) {
        // Roll back the optimistic row and let the user retry.
        setComments((prev) => prev.filter((c) => c.id !== tempId));
        setText(body);
        setError(postErrorMessage(err));
      } finally {
        setSubmitting(false);
      }
    },
    [text, submitting, isGuest, artwork.id, user?.id, displayName, profile?.avatar_url, scrollToBottom],
  );

  const handleDelete = useCallback(async (id: string) => {
    setComments((prev) => prev.filter((c) => c.id !== id));
    try {
      await deleteComment(id);
    } catch {
      // Best-effort: reload to resync on failure.
      const rows = await fetchComments(artwork.id);
      setComments(rows.filter((c) => !blockedRef.current.has(c.user_id)));
    }
  }, [artwork.id]);

  const handleReport = async (comment: Comment, reason: ReportReason) => {
    setMenuBusy(true);
    try {
      await reportContent({ targetType: "comment", targetId: comment.id, reason });
      // Hide it for the reporter straight away; admins decide the rest.
      setHiddenIds((prev) => new Set(prev).add(comment.id));
      setMenu(null);
      setError(null);
      setNotice(`Thanks for reporting. ${REPORT_RESPONSE_PROMISE}`);
    } catch (err) {
      setMenu(null);
      setError(err instanceof Error ? err.message : "Couldn't send the report.");
    } finally {
      setMenuBusy(false);
    }
  };

  const handleBlock = async (comment: Comment) => {
    setMenuBusy(true);
    try {
      await blockUser(comment.user_id);
      setBlocked((prev) => new Set(prev).add(comment.user_id));
      setComments((prev) => prev.filter((c) => c.user_id !== comment.user_id));
      setMenu(null);
      setError(null);
      setNotice(
        `You won't see comments from ${comment.author_name || "this member"} any more.`,
      );
    } catch (err) {
      setMenu(null);
      setError(err instanceof Error ? err.message : "Couldn't block this member.");
    } finally {
      setMenuBusy(false);
    }
  };

  const visible = comments.filter(
    (c) => !hiddenIds.has(c.id) && !blocked.has(c.user_id),
  );
  const hasComments = visible.length > 0;

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
            onClick={onClose}
            className="absolute inset-0 z-40 bg-black/50"
          />
          <motion.div
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", stiffness: 320, damping: 36 }}
            drag={menu ? false : "y"}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.4 }}
            onDragEnd={(_, info) => {
              if (info.offset.y > 120 || info.velocity.y > 500) onClose();
            }}
            className={`absolute inset-x-0 bottom-0 z-50 flex max-h-[80%] flex-col rounded-t-[28px] border-t border-white/10 bg-ink-soft/95 text-white shadow-placard backdrop-blur-2xl ${
              // A short thread is smaller than the report menu; grow so the
              // menu opens inside the sheet instead of spilling over its top.
              menu ? "min-h-[min(80%,30rem)]" : ""
            }`}
          >
            <div className="flex flex-col items-center pb-1 pt-3">
              <div className="h-1.5 w-11 rounded-full bg-white/15" />
            </div>

            {/* Header */}
            <div className="flex items-start justify-between gap-3 px-6 pt-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <CommentIcon className="h-[18px] w-[18px] text-white/70" />
                  <h2 className="font-serif text-lg leading-none text-white">
                    Art Discussion
                  </h2>
                </div>
                <p className="mt-1.5 truncate text-xs text-white/45">
                  {hasComments
                    ? `${visible.length} comment${visible.length === 1 ? "" : "s"} · `
                    : ""}
                  <span className="text-white/65">{artwork.title}</span>
                </p>
              </div>
              <button
                onClick={onClose}
                aria-label="Close discussion"
                className="relative -mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/55 transition-colors hover:bg-white/10 hover:text-white after:absolute after:-inset-2 after:content-['']"
              >
                <CloseIcon className="h-4 w-4" />
              </button>
            </div>

            {/* Comments */}
            <div
              ref={listRef}
              className="mt-3 flex-1 space-y-0.5 overflow-y-auto px-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {loading && !hasComments ? (
                <div className="space-y-2 px-3 py-2">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="flex animate-pulse gap-3 py-1.5">
                      <div className="h-9 w-9 shrink-0 rounded-full bg-white/10" />
                      <div className="flex-1 space-y-2 py-1">
                        <div className="h-2.5 w-24 rounded bg-white/10" />
                        <div className="h-2.5 w-3/4 rounded bg-white/[0.07]" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : !hasComments ? (
                <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                  <CommentIcon className="h-8 w-8 text-white/20" />
                  <p className="mt-3 text-sm text-white/55">
                    No comments yet
                  </p>
                  <p className="mt-1 text-xs text-white/50">
                    Be the first to start the discussion.
                  </p>
                </div>
              ) : (
                visible.map((comment) => {
                  const mine = !!user && comment.user_id === user.id;
                  const pending = comment.id.startsWith("temp-");
                  return (
                    <div
                      key={comment.id}
                      className={`flex gap-3 rounded-2xl px-3 py-2.5 transition-opacity ${
                        pending ? "opacity-60" : ""
                      }`}
                    >
                      <ArtistAvatar
                        src={comment.author_avatar ?? undefined}
                        name={comment.author_name ?? "Member"}
                        initials={initialsOf(comment.author_name)}
                        lookup={false}
                        size={36}
                        className="h-9 w-9 shrink-0 rounded-full text-[11px] font-semibold"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-white">
                            {comment.author_name || "Member"}
                          </span>
                          <span className="shrink-0 text-[11px] text-white/50">
                            {pending ? "sending…" : relativeTime(comment.created_at)}
                          </span>
                          {!pending &&
                            (mine ? (
                              <button
                                onClick={() => void handleDelete(comment.id)}
                                aria-label="Delete your comment"
                                className="relative ml-auto shrink-0 rounded-full p-1 text-white/40 transition-colors hover:text-rose-400 after:absolute after:-inset-2 after:content-['']"
                              >
                                <TrashIcon className="h-3.5 w-3.5" />
                              </button>
                            ) : (
                              <button
                                onClick={() => setMenu({ kind: "actions", comment })}
                                aria-label={`Report or block ${comment.author_name || "this member"}`}
                                className="relative ml-auto shrink-0 rounded-full p-1 text-white/40 transition-colors hover:text-white after:absolute after:-inset-2 after:content-['']"
                              >
                                <MoreIcon className="h-4 w-4" />
                              </button>
                            ))}
                        </div>
                        <p className="mt-1 whitespace-pre-wrap break-words text-[14px] leading-relaxed text-white/75">
                          {comment.body}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer — composer */}
            <div className="border-t border-white/10 px-4 pb-7 pt-3">
              {notice && (
                <p className="mb-2.5 rounded-xl bg-emerald-400/10 px-3 py-2 text-center text-[12px] text-emerald-200">
                  {notice}
                </p>
              )}
              {!SUPABASE_ENABLED ? (
                <p className="py-2 text-center text-[12px] text-white/50">
                  The discussion is unavailable right now.
                </p>
              ) : isGuest ? (
                // Posting is public and attributed, so it needs a real account
                // (an account-based feature — guideline 5.1.1(v) allows it).
                <button
                  type="button"
                  onClick={requestSignIn}
                  className="w-full rounded-full border border-white/15 bg-white/[0.05] py-3 text-sm font-medium text-white transition-colors hover:bg-white/10"
                >
                  Sign in to join the discussion
                </button>
              ) : (
                <>
                  <form
                    onSubmit={handleSubmit}
                    className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] py-2.5 pl-4 pr-2.5 focus-within:border-white/25"
                  >
                    <input
                      ref={inputRef}
                      value={text}
                      onChange={(e) => setText(e.target.value.slice(0, COMMENT_MAX))}
                      maxLength={COMMENT_MAX}
                      enterKeyHint="send"
                      placeholder="Join the discussion…"
                      className="min-w-0 flex-1 bg-transparent text-sm text-white placeholder:text-white/45 outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!text.trim() || submitting}
                      className="shrink-0 rounded-full bg-white px-3.5 py-1.5 text-[12px] font-semibold text-ink transition-opacity disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-white/35"
                    >
                      {submitting ? "…" : "Post"}
                    </button>
                  </form>
                  {error ? (
                    <p className="mt-2.5 text-center text-[11px] text-rose-300/80">
                      {error}
                    </p>
                  ) : (
                    <p className="mt-2.5 text-center text-[11px] text-white/50">
                      Posting as {displayName} · Be respectful. Abuse is removed.
                    </p>
                  )}
                </>
              )}
              {isGuest && error && (
                <p className="mt-2.5 text-center text-[11px] text-rose-300/80">{error}</p>
              )}
            </div>

            {/* Report / block menu — inside the sheet so it stacks correctly */}
            <AnimatePresence>
              {menu && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="absolute inset-0 z-10 flex items-end rounded-t-[28px] bg-black/55"
                  onClick={() => !menuBusy && setMenu(null)}
                >
                  <motion.div
                    initial={{ y: 24 }}
                    animate={{ y: 0 }}
                    exit={{ y: 24 }}
                    onClick={(e) => e.stopPropagation()}
                    role="dialog"
                    aria-modal="true"
                    aria-label="Comment options"
                    className="w-full rounded-t-[24px] border-t border-white/10 bg-[#1b1b1f] px-5 pb-8 pt-5"
                  >
                    {menu.kind === "actions" && (
                      <>
                        <p className="mb-3 truncate text-xs text-white/50">
                          {menu.comment.author_name || "Member"}: “{menu.comment.body}”
                        </p>
                        <button
                          type="button"
                          onClick={() => setMenu({ kind: "report", comment: menu.comment })}
                          className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm text-white hover:bg-white/[0.06]"
                        >
                          <FlagIcon className="h-4 w-4 text-rose-300" />
                          Report comment
                        </button>
                        <button
                          type="button"
                          onClick={() => setMenu({ kind: "block", comment: menu.comment })}
                          className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-sm text-white hover:bg-white/[0.06]"
                        >
                          <CloseIcon className="h-4 w-4 text-rose-300" />
                          Block {menu.comment.author_name || "this member"}
                        </button>
                      </>
                    )}

                    {menu.kind === "report" && (
                      <>
                        <h3 className="font-serif text-lg text-white">Why are you reporting this?</h3>
                        <p className="mt-1 text-xs text-white/50">{REPORT_RESPONSE_PROMISE}</p>
                        <div className="mt-3 space-y-1">
                          {REPORT_REASONS.map((r) => (
                            <button
                              key={r.id}
                              type="button"
                              disabled={menuBusy}
                              onClick={() => void handleReport(menu.comment, r.id)}
                              className="w-full rounded-2xl px-3 py-3 text-left text-sm text-white hover:bg-white/[0.06] disabled:opacity-50"
                            >
                              {r.label}
                            </button>
                          ))}
                        </div>
                      </>
                    )}

                    {menu.kind === "block" && (
                      <>
                        <h3 className="font-serif text-lg text-white">
                          Block {menu.comment.author_name || "this member"}?
                        </h3>
                        <p className="mt-1 text-sm leading-relaxed text-white/60">
                          You won&apos;t see their comments anywhere in Narsil. They
                          aren&apos;t told. To also flag abuse to us, report the comment.
                        </p>
                        <button
                          type="button"
                          disabled={menuBusy}
                          onClick={() => void handleBlock(menu.comment)}
                          className="mt-4 w-full rounded-2xl bg-red-500/90 py-3 text-sm font-semibold text-white disabled:opacity-50"
                        >
                          {menuBusy ? "Blocking…" : "Block"}
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      disabled={menuBusy}
                      onClick={() => setMenu(null)}
                      className="mt-3 w-full py-2 text-center text-xs text-white/50"
                    >
                      Cancel
                    </button>
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
