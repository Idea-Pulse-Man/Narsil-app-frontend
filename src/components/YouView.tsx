import { Fragment, useEffect, useRef, useState } from "react";
import { useCatalog } from "@/data/catalog";
import { WORLD } from "@/data/worldCopy";
import { FEED_MATCH_MODES, FEED_MATCH_COPY } from "@/lib/personalize";
import { useAppState } from "./AppState";
import { screenScrollClass, screenContentClass } from "./artwork-layout";
import { FlameIcon, SparkleIcon } from "./Icons";
import {
  effectiveStreak,
  hasPlayedToday,
  loadProgress,
  resetQuizData,
  EMPTY_PROGRESS,
  levelTitle,
  useQuizBadges,
  useQuizScores,
  type QuizProgress,
} from "@/lib/quiz";
import { useAudio } from "@/lib/audio/AudioProvider";
import ArtworkTile from "./ArtworkTile";
import AddressManager from "./AddressManager";
import ContactAdminSheet from "./ContactAdminSheet";
import DeleteAccountSheet from "./DeleteAccountSheet";
import { enablePush, pushPermission, type PushPermission } from "@/lib/push";
import { openExternal, openLegal } from "@/lib/legal";
import { MAX_DISPLAY_NAME } from "@/lib/userData";
import { isTelemetryEnabled, setTelemetryEnabled } from "@/lib/telemetry";
import NewsSheet from "./NewsSheet";
import OrdersSheet from "./OrdersSheet";
import ProStatusSheet from "./ProStatusSheet";
import BadgeCase from "./BadgeCase";
import ProfileAvatar from "./ProfileAvatar";
import type { ToastState } from "./Toast";
import type { Screen } from "./navigation";

interface YouViewProps {
  onOpenArtwork: (artworkId: string) => void;
  onOpenArtist: (artistId: string) => void;
  onEditPreferences: () => void;
  onRestartTutorial: () => void;
  onNavigate: (screen: Screen) => void;
  onSignIn: () => void;
  onOpenTerms: () => void;
  onOpenQuiz: () => void;
  /** Opens Study badge picker to wear a frame on the avatar. */
  onOpenQuizBadges: () => void;
  /** Bumped when the quiz overlay closes so the streak re-reads. */
  quizRefresh: number;
  /** Called after the quiz streak is reset so entry cards re-read it. */
  onQuizReset: () => void;
  showToast: (message: string, variant?: ToastState["variant"]) => void;
}

export default function YouView({
  onOpenArtwork,
  onOpenArtist,
  onEditPreferences,
  onRestartTutorial,
  onNavigate,
  onSignIn,
  onOpenTerms,
  onOpenQuiz,
  onOpenQuizBadges,
  quizRefresh,
  onQuizReset,
  showToast,
}: YouViewProps) {
  const {
    saved,
    liked,
    following,
    preferences,
    feedMatchMode,
    setFeedMatchMode,
    user,
    profile,
    isGuest,
    signOut,
    isPro,
    requestPro,
    setAvatar,
    setDisplayName,
  } = useAppState();
  const {
    enabled: musicOn,
    setEnabled: setMusicOn,
    credits: musicCredits,
    unavailable,
  } = useAudio();
  const { getArtist, getArtwork, searchFacets } = useCatalog();
  const [addressOpen, setAddressOpen] = useState(false);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [proOpen, setProOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [newsOpen, setNewsOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [usageData, setUsageData] = useState(isTelemetryEnabled);
  const [push, setPush] = useState<PushPermission>("unsupported");
  useEffect(() => {
    void pushPermission().then(setPush).catch(() => setPush("unsupported"));
  }, []);

  const handleNotifications = async () => {
    if (push === "denied") {
      showToast("Turn them on in Settings → Narsil → Notifications");
      return;
    }
    const on = await enablePush().catch(() => false);
    setPush(on ? "granted" : "denied");
    showToast(on ? "Notifications are on" : "Notifications are off");
  };
  const [quizProgress, setQuizProgress] =
    useState<QuizProgress>(EMPTY_PROGRESS);
  const { badges } = useQuizBadges(user?.id ?? null, quizRefresh);
  const { scores } = useQuizScores(user?.id ?? null, quizRefresh);
  const [avatarBusy, setAvatarBusy] = useState(false);
  /** Display-name editor: null = closed, string = the draft being typed. */
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [nameBusy, setNameBusy] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setQuizProgress(loadProgress());
  }, [quizRefresh]);

  const quizStreak = effectiveStreak(quizProgress);
  const quizDoneToday = hasPlayedToday(quizProgress);
  const hasQuizData =
    quizStreak > 0 ||
    quizProgress.lastPlayedDate != null ||
    quizProgress.totalAnswered > 0;

  // Resetting erases the streak, points and level for good, so the first tap
  // only arms it; a second tap within a few seconds resets.
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => {
    if (!confirmReset) return;
    const timer = setTimeout(() => setConfirmReset(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmReset]);

  const handleResetQuiz = async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    await resetQuizData();
    setQuizProgress(EMPTY_PROGRESS); // reflect immediately, don't await the cloud
    onQuizReset(); // bump the shared token so the Discover card re-reads too
    showToast("Quiz streak reset");
  };

  // Guests can order prints without an account, so they can see their orders
  // and saved addresses too (both belong to their guest session).
  const openAddresses = () => setAddressOpen(true);
  const openOrders = () => setOrdersOpen(true);

  // Everyone can reach support — guests included (guideline 1.5).
  const openContact = () => setContactOpen(true);

  /**
   * Subscribers get their status; everyone else — guests included — gets the
   * offer directly. No sign-in first: Apple rejected that under 5.1.1(v). A
   * guest's purchase lives on their Apple Account and follows them into an
   * account if they ever create one (see syncEntitlements).
   */
  const openPro = () => {
    if (isPro) {
      setProOpen(true);
      return;
    }
    requestPro("settings");
  };

  const email = profile?.email ?? user?.email ?? null;
  const meta = (user?.user_metadata ?? {}) as {
    full_name?: string;
    name?: string;
    avatar_url?: string;
    picture?: string;
  };
  const displayName = isGuest
    ? "Guest"
    : profile?.full_name ??
      meta.full_name ??
      meta.name ??
      email?.split("@")[0] ??
      "Member";
  const avatarUrl =
    profile?.avatar_url ?? meta.avatar_url ?? meta.picture ?? null;
  const initial = (displayName.charAt(0) || "?").toUpperCase();

  const handlePickAvatar = () => {
    if (isGuest) {
      onSignIn();
      return;
    }
    if (avatarBusy) return;
    avatarInputRef.current?.click();
  };

  const handleAvatarFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setAvatarBusy(true);
    try {
      await setAvatar(file);
      showToast("Avatar updated");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Could not update avatar",
        "error",
      );
    } finally {
      setAvatarBusy(false);
    }
  };

  const saveName = async () => {
    if (nameDraft === null || nameBusy) return;
    setNameBusy(true);
    try {
      await setDisplayName(nameDraft);
      setNameDraft(null);
      showToast("Name updated");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Couldn't save your name",
        "error",
      );
    } finally {
      setNameBusy(false);
    }
  };

  const handleSignOut = async () => {
    await signOut();
    showToast("Signed out");
  };

  const likedArtworks = liked
    .map((id) => getArtwork(id))
    .filter((a): a is NonNullable<typeof a> => !!a)
    .slice(0, 4);

  const vaultCount = saved.filter((id) => getArtwork(id)).length;
  const likedCount = liked.filter((id) => getArtwork(id)).length;

  const followedArtists = following
    .map((id) => getArtist(id))
    .filter((a): a is NonNullable<typeof a> => !!a);

  const prefTags = [
    ...(preferences.artTypes ?? []),
    ...(preferences.periods ?? []),
    ...(preferences.empires ?? []),
    ...(preferences.artists ?? []),
    ...(preferences.interests ?? []),
  ];

  return (
    <div className={screenScrollClass}>
      <div className={screenContentClass}>
        {/* Identity — centered so the avatar ring reads clearly */}
        <div className="flex flex-col items-center text-center">
          <input
            ref={avatarInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={handleAvatarFile}
            className="hidden"
          />
          <ProfileAvatar
            avatarUrl={avatarUrl}
            initial={initial}
            levelId={quizProgress.levelId}
            seals={badges}
            size={128}
            busy={avatarBusy}
            editLabel={isGuest ? "Sign in to set avatar" : "Edit avatar"}
            onEditPhoto={handlePickAvatar}
            onChooseBadge={onOpenQuizBadges}
            refreshKey={quizRefresh}
          />
          <div className="mt-4 w-full min-w-0 max-w-full px-2">
            {nameDraft === null ? (
              <>
                <h1 className="truncate font-serif text-2xl leading-none text-white">
                  {displayName}
                </h1>
                <p className="mt-1.5 truncate text-sm text-white/55">
                  {isGuest ? "Browsing as a guest" : email}
                </p>
                {!isGuest && (
                  <button
                    type="button"
                    onClick={() => setNameDraft(profile?.full_name ?? "")}
                    className="mt-2 rounded-full px-3 py-1.5 text-xs font-medium text-accent"
                  >
                    {profile?.full_name ? "Edit display name" : "Set a display name"}
                  </button>
                )}
              </>
            ) : (
              <form
                className="mx-auto max-w-xs"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveName();
                }}
              >
                <label htmlFor="display-name" className="block text-xs text-white/55">
                  Display name · shown on comments and Hall leaderboards
                </label>
                <input
                  id="display-name"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  maxLength={MAX_DISPLAY_NAME}
                  autoComplete="nickname"
                  autoFocus
                  placeholder="Member"
                  className="mt-2 w-full rounded-xl border border-white/15 bg-white/[0.06] px-3 py-2.5 text-center text-base text-white outline-none focus:border-accent"
                />
                <div className="mt-2 flex justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setNameDraft(null)}
                    disabled={nameBusy}
                    className="rounded-full border border-white/15 px-4 py-2 text-xs font-medium text-white/70 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={nameBusy}
                    className="rounded-full bg-accent px-4 py-2 text-xs font-semibold text-ink disabled:opacity-50"
                  >
                    {nameBusy ? "Saving…" : "Save"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>

        {/* Sign in prompt */}
        {isGuest && (
          <button
            onClick={onSignIn}
            className="mt-5 flex w-full items-center justify-between rounded-2xl border border-white/12 bg-white/[0.05] px-4 py-4 text-left transition-colors hover:bg-white/[0.08]"
          >
            <span>
              <span className="block text-sm font-medium text-white">
                Sign in or create an account
              </span>
              <span className="mt-0.5 block text-xs text-white/50">
                Optional — sync your vault and Guild membership across devices
              </span>
            </span>
            <span className="text-white/50">›</span>
          </button>
        )}

        {/* Stats */}
        <div className="mt-6 grid grid-cols-3 gap-3">
          <Stat label={WORLD.vault} value={vaultCount} onClick={() => onNavigate("saved")} />
          <Stat label="Liked" value={likedCount} />
          <Stat label="Following" value={following.length} />
        </div>

        {/* Daily quiz CTA — hidden once today's assessment is done; the
            worn badge frame lives on the avatar above. */}
        {!quizDoneToday && (
          <button
            type="button"
            onClick={onOpenQuiz}
            className="mt-6 flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-4 text-left transition-colors hover:bg-white/[0.05]"
          >
            <FlameIcon
              filled={quizStreak > 0}
              className={`h-6 w-6 shrink-0 ${
                quizStreak > 0 ? "text-amber-300" : "text-white/50"
              }`}
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-white">
                {quizStreak > 0
                  ? `${quizStreak} day assessment streak`
                  : WORLD.royalAssessment}
              </p>
              <p className="mt-0.5 text-xs text-white/50">
                {quizProgress.lastDailyScore != null
                  ? `${levelTitle(quizProgress.levelId)} · ${quizProgress.totalPoints.toLocaleString()} pts · last ${quizProgress.lastDailyScore}/${quizProgress.lastDailyTotal}`
                  : `${levelTitle(quizProgress.levelId)} · ${quizProgress.totalPoints.toLocaleString()} pts`}
              </p>
            </div>
            <span className="shrink-0 text-xs font-medium text-emerald-300/90">
              Play ›
            </span>
          </button>
        )}

        <BadgeCase
          badges={badges}
          scores={scores}
          extraEmpires={searchFacets.empires}
        />

        {/* Preferences */}
        <section className="mt-8 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <SparkleIcon className="h-4 w-4 text-amber-300" />
              <h2 className="font-serif text-lg text-white">Your taste</h2>
            </div>
            <button
              onClick={onEditPreferences}
              className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-medium text-white/80 transition-colors hover:text-white"
            >
              {preferences.completed ? "Edit" : "Set up"}
            </button>
          </div>
          {prefTags.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {prefTags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full border border-white/12 bg-white/[0.04] px-3 py-1 text-xs text-white/75"
                >
                  {tag}
                </span>
              ))}
            </div>
          ) : (
            <p className="mt-3 text-sm text-white/50">
              Personalize your museum to tune the For You feed.
            </p>
          )}

          <div className="mt-5">
            <p className="text-[13px] font-medium text-white/80">For You match</p>
            <p className="mt-1 text-xs leading-relaxed text-white/45">
              {FEED_MATCH_COPY[feedMatchMode].hint}
            </p>
            <div className="mt-3 flex gap-2">
              {FEED_MATCH_MODES.map((mode) => {
                const active = feedMatchMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setFeedMatchMode(mode)}
                    className={`flex-1 rounded-full px-2 py-2 text-center text-xs font-medium transition-colors ${
                      active
                        ? "bg-accent text-ink"
                        : "border border-white/15 bg-white/5 text-white/70 hover:text-white"
                    }`}
                  >
                    {FEED_MATCH_COPY[mode].label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Following */}
        {followedArtists.length > 0 && (
          <section className="mt-8">
            <h2 className="font-serif text-lg text-white">Following</h2>
            <div className="mt-3 flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {followedArtists.map((artist) => (
                <button
                  key={artist.id}
                  onClick={() => onOpenArtist(artist.id)}
                  className="flex w-20 shrink-0 flex-col items-center gap-2"
                >
                  <span
                    className="flex h-14 w-14 items-center justify-center rounded-full border border-white/15 text-sm font-semibold text-white"
                    style={{ backgroundColor: artist.accent ?? "rgba(255,255,255,0.1)" }}
                  >
                    {artist.initials}
                  </span>
                  <span className="line-clamp-2 text-center text-[11px] leading-tight text-white/60">
                    {artist.name}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Liked */}
        {likedArtworks.length > 0 && (
          <section className="mt-8">
            <h2 className="font-serif text-lg text-white">Recently liked</h2>
            <div className="mt-3 grid grid-cols-2 gap-3">
              {likedArtworks.map((art, i) => (
                <ArtworkTile
                  key={art.id}
                  artwork={art}
                  index={i}
                  onOpen={onOpenArtwork}
                  showSave={false}
                />
              ))}
            </div>
          </section>
        )}

        {/* Settings */}
        <section className="mt-8 space-y-2">
          <h2 className="font-serif text-lg text-white">Settings</h2>
          <Row
            label="Background music"
            hint={unavailable ? "Unavailable" : musicOn ? "On" : "Off"}
            onClick={() => {
              setMusicOn(!musicOn);
              if (!musicOn && unavailable) {
                showToast("Music unavailable right now", "error");
              }
            }}
          />
          {/* First in the list: the only entry point that isn't reached by
              hitting a paywall, so anyone willing to pay without being blocked
              can actually find it. */}
          <Row
            label={WORLD.explorersGuild}
            hint={isPro ? "Active" : "Subscribe"}
            onClick={openPro}
            accent={!isPro}
          />
          <Row label="Terms of Service" onClick={onOpenTerms} />
          <Row label="Privacy Policy" onClick={() => void openLegal("privacy")} />
          <Row
            label="News"
            hint="Updates from Narsil"
            onClick={() => setNewsOpen(true)}
          />
          <Row
            label="Contact admin"
            hint="Email or live chat"
            onClick={openContact}
          />
          {push !== "unsupported" && (
            <Row
              label="Notifications"
              hint={push === "granted" ? "On" : "Off"}
              onClick={() => void handleNotifications()}
            />
          )}
          <Row
            label="Share anonymous usage data"
            hint={usageData ? "On" : "Off"}
            onClick={() => {
              const next = !usageData;
              setTelemetryEnabled(next);
              setUsageData(next);
              showToast(
                next
                  ? "Thanks — anonymous usage data helps us improve Narsil"
                  : "Usage data is off",
              );
            }}
          />
          <Row label="Print orders" onClick={openOrders} />
          <Row label="Delivery addresses" onClick={openAddresses} />
          <Row label="Replay the tutorial" onClick={onRestartTutorial} />
          {hasQuizData && (
            <Row
              label="Reset assessment streak"
              hint={
                confirmReset
                  ? "Tap again to reset"
                  : quizStreak > 0
                    ? `${quizStreak} days`
                    : undefined
              }
              onClick={() => void handleResetQuiz()}
              destructive
            />
          )}
          {!isGuest && (
            <Row label="Sign out" onClick={handleSignOut} destructive />
          )}
          {/* Guests have an automatically created account too, and Apple's
              account-deletion rules cover those: they can erase it here. */}
          <Row
            label={isGuest ? "Delete my data" : "Delete account"}
            onClick={() => setDeleteOpen(true)}
            destructive
          />
        </section>

        <p className="mt-6 text-center text-[11px] leading-relaxed text-white/50">
          Music by{" "}
          {musicCredits.map((c, i) => (
            <Fragment key={c.url}>
              {i > 0 && " and "}
              {/* In-app browser; a target="_blank" link would leave for Safari. */}
              <button
                type="button"
                onClick={() => void openExternal(c.url)}
                className="underline-offset-2 hover:underline"
              >
                {c.label}
              </button>
            </Fragment>
          ))}
          , released into the public domain (CC0).
        </p>

        <p className="mt-8 flex items-center justify-center gap-3 text-center text-[11px] leading-relaxed text-white/50">
          <button
            type="button"
            onClick={() => void openLegal("privacy")}
            className="underline-offset-2 hover:underline"
          >
            Privacy Policy
          </button>
          <span aria-hidden>·</span>
          <button
            type="button"
            onClick={() => void openLegal("terms")}
            className="underline-offset-2 hover:underline"
          >
            Terms of Use
          </button>
          <span aria-hidden>·</span>
          <button
            type="button"
            onClick={() => void openLegal("support")}
            className="underline-offset-2 hover:underline"
          >
            Support
          </button>
        </p>
      </div>

      <AddressManager
        open={addressOpen}
        onClose={() => setAddressOpen(false)}
        showToast={showToast}
      />
      <ContactAdminSheet
        open={contactOpen}
        onClose={() => setContactOpen(false)}
        showToast={showToast}
      />
      <NewsSheet open={newsOpen} onClose={() => setNewsOpen(false)} />
      <DeleteAccountSheet
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        showToast={showToast}
      />
      <OrdersSheet open={ordersOpen} onClose={() => setOrdersOpen(false)} />
      <ProStatusSheet
        open={proOpen}
        onClose={() => setProOpen(false)}
        showToast={showToast}
      />
    </div>
  );
}

function Stat({
  label,
  value,
  onClick,
}: {
  label: string;
  value: number;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={!onClick}
      className="rounded-2xl border border-white/10 bg-white/[0.03] py-4 text-center transition-colors enabled:hover:bg-white/[0.06] disabled:cursor-default"
    >
      <p className="font-serif text-2xl text-white">{value}</p>
      <p className="mt-0.5 text-[11px] uppercase tracking-[0.14em] text-white/45">
        {label}
      </p>
    </button>
  );
}

function Row({
  label,
  hint,
  onClick,
  destructive = false,
  accent = false,
}: {
  label: string;
  hint?: string;
  onClick: () => void;
  destructive?: boolean;
  /** Highlights the row as an offer rather than a setting. */
  accent?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3.5 text-left text-sm transition-colors ${
        accent
          ? "border-amber-300/25 bg-gradient-to-br from-amber-300/12 to-amber-300/[0.04] text-white hover:border-amber-300/45"
          : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]"
      } ${destructive ? "text-red-400" : accent ? "" : "text-white/85"}`}
    >
      <span>{label}</span>
      <span className={accent ? "font-medium text-amber-300" : "text-white/50"}>
        {hint ? hint : "›"}
      </span>
    </button>
  );
}
