import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isAuthApiError, type User } from "@supabase/supabase-js";
import type { Artwork } from "@/data";
import { STORAGE_KEYS, readJSON, writeJSON } from "@/lib/storage";
import { clearAccountData } from "@/lib/accountData";
import {
  hasTastePreferences,
  type FeedMatchMode,
} from "@/lib/personalize";
import { supabase } from "@/lib/supabase";
import {
  initNativeAuthListener,
  completeAuthFromUrl,
  signOut as authSignOut,
} from "@/lib/auth";
import { TERMS_VERSION } from "@/lib/terms";
import {
  ensureSession,
  fetchUserData,
  fetchProfile,
  fetchSeen,
  markSeenRemote,
  setCollection,
  setFollow,
  acceptTermsRemote,
  syncOnboardingRemote,
  setAvatarRemote,
  setDisplayNameRemote,
  type CollectionKind,
  type Profile,
} from "@/lib/userData";
import {
  fetchSubscription,
  NO_SUBSCRIPTION,
  syncEntitlements,
  watchTransactionUpdates,
  type PaywallReason,
  type SubscriptionState,
} from "@/lib/subscription";
import { tapHaptic } from "@/lib/haptics";

/** User preferences captured by the "Personalize your museum" modal. */
export interface Preferences {
  artTypes: string[];
  periods: string[];
  empires: string[];
  artists: string[];
  interests: string[];
  /** Set once the user has answered (or dismissed) the modal. */
  completed: boolean;
}

const EMPTY_PREFS: Preferences = {
  artTypes: [],
  periods: [],
  empires: [],
  artists: [],
  interests: [],
  completed: false,
};

/** Fill missing preference fields from older localStorage shapes. */
function normalizePreferences(raw: Partial<Preferences> | null | undefined): Preferences {
  return {
    artTypes: Array.isArray(raw?.artTypes) ? raw.artTypes : [],
    periods: Array.isArray(raw?.periods) ? raw.periods : [],
    empires: Array.isArray(raw?.empires) ? raw.empires : [],
    artists: Array.isArray(raw?.artists) ? raw.artists : [],
    interests: Array.isArray(raw?.interests) ? raw.interests : [],
    completed: Boolean(raw?.completed),
  };
}

function readFeedMatchMode(): FeedMatchMode {
  const stored = readJSON<FeedMatchMode | null>(STORAGE_KEYS.feedMatchMode, null);
  if (stored === "normal" || stored === "strong" || stored === "aggressive") {
    return stored;
  }
  return "normal";
}

interface AppStateValue {
  /** True after localStorage has hydrated — guard UI that depends on persisted state. */
  ready: boolean;

  saved: string[];
  liked: string[];
  following: string[];
  isSaved: (id: string) => boolean;
  isLiked: (id: string) => boolean;
  isFollowing: (id: string) => boolean;
  toggleSaved: (id: string) => void;
  toggleLiked: (id: string) => void;
  toggleFollowing: (id: string) => void;
  /** Drop collection ids that no longer exist in the catalog. */
  forgetArtworks: (ids: string[]) => void;

  /** Artwork ids the user has already viewed in the feed. */
  seen: string[];
  isSeen: (id: string) => boolean;
  /** Record that an artwork has been viewed (idempotent, mirrored to cloud). */
  markSeen: (id: string) => void;

  preferences: Preferences;
  savePreferences: (prefs: Omit<Preferences, "completed">) => void;
  dismissPreferences: () => void;

  /** How strongly For You boosts saved taste. Default is Normal. */
  feedMatchMode: FeedMatchMode;
  /** Persist a profile choice. Marks the mode as user-selected. */
  setFeedMatchMode: (mode: FeedMatchMode) => void;

  tutorialDone: boolean;
  completeTutorial: () => void;
  restartTutorial: () => void;

  /** True once the full onboarding flow (personalization + tutorial + paywall) is done. */
  onboardingDone: boolean;
  completeOnboarding: () => void;
  restartOnboarding: () => void;

  /** True once the sign-in gate has been shown (and signed in or dismissed). */
  authSeen: boolean;
  /** Mark the sign-in gate as handled so it won't auto-open again. */
  markAuthSeen: () => void;
  /** True when the sign-in overlay was opened from a gated action (not first launch). */
  authPrompt: boolean;
  /** Open the sign-in screen from a guest tap. Does not hide the museum. */
  requestSignIn: () => void;
  /** Dismiss a requested sign-in overlay (Continue as guest / close). */
  dismissSignIn: () => void;

  /** True once the user accepted the current Terms of Service version. */
  termsAccepted: boolean;
  acceptTerms: () => void;
  isAdmin: boolean;

  /** The current Supabase user (null when auth is disabled or not loaded). */
  user: User | null;
  /** The current user's profile row (name/avatar), when loaded. */
  profile: Profile | null;
  /** Upload a photo and persist it as the signed-in user's avatar. */
  setAvatar: (file: File) => Promise<void>;
  /** Change the public display name (comments, Hall boards). */
  setDisplayName: (name: string) => Promise<void>;
  /** True when there is no real (non-anonymous) account signed in. */
  isGuest: boolean;
  /**
   * True once we know whether the signed-in member is an admin: their
   * profile loaded, the lookup failed, or it timed out. Guests are always
   * resolved. The shell waits on this, never on the profile itself, so a
   * failed lookup (offline launch) can't hold the splash screen forever.
   */
  roleResolved: boolean;
  /**
   * Sign the current user out and return to a guest session. Per-account
   * data cached on the device goes with them; `deleteData` (after account
   * deletion) also clears personal choices such as taste preferences.
   */
  signOut: (opts?: { deleteData?: boolean }) => Promise<void>;

  /**
   * Narsil Pro entitlement, as reported by the backend. Use `isPro` to decide
   * what the UI OFFERS; never to decide what it delivers — every paid perk is
   * re-checked server-side, so a stale or tampered value here can only change
   * which buttons appear, never what the user actually receives.
   */
  subscription: SubscriptionState;
  isPro: boolean;
  /** Adopt a freshly purchased or restored entitlement without a round trip. */
  setSubscription: (subscription: SubscriptionState) => void;
  /** Re-read entitlement from the backend (after a purchase, or on resume). */
  refreshSubscription: () => Promise<void>;
  /**
   * Re-send the device's App Store entitlements to the backend, now and again
   * shortly after if the Guild still isn't active. Used when Apple took a
   * payment that our server couldn't confirm at the time.
   */
  resyncSubscription: () => void;

  /**
   * The paywall lives here rather than being prop-drilled: the things that
   * trigger it (the action rail inside the feed, the quiz overlay) sit several
   * levels below the shell that renders it. `null` means closed.
   */
  proPrompt: PaywallReason | null;
  requestPro: (reason: PaywallReason) => void;
  dismissPro: () => void;

  /**
   * The download resolution picker, raised from the action rail. Held here for
   * the same reason as the paywall, plus a positioning one: the rail's own root
   * is an `absolute` 44px-wide column, so a sheet rendered inside it would size
   * itself to the rail rather than the screen.
   */
  downloadRequest: Artwork | null;
  requestDownload: (artwork: Artwork) => void;
  dismissDownload: () => void;
}

const AppStateContext = createContext<AppStateValue | null>(null);

/**
 * How long a signed-in launch waits for the profile (which carries the admin
 * role) before showing the member app anyway. Admin access is enforced by
 * the server, so guessing "member" can't expose anything.
 */
const ROLE_LOOKUP_TIMEOUT_MS = 8000;

interface GuestLists {
  saved: string[];
  liked: string[];
  following: string[];
}

function readGuestLists(): GuestLists {
  return {
    saved: readJSON<string[]>(STORAGE_KEYS.saved, []),
    liked: readJSON<string[]>(STORAGE_KEYS.liked, []),
    following: readJSON<string[]>(STORAGE_KEYS.following, []),
  };
}

/**
 * The account's lists plus whatever the guest had, with the guest's extras
 * written to the account (best-effort; each write fails soft).
 */
function carryGuestListsInto<T extends GuestLists>(remote: T, guest: GuestLists): T {
  const add = (have: string[], extra: string[], write: (id: string) => void) => {
    const seen = new Set(have);
    const missing = extra.filter((id) => !seen.has(id));
    for (const id of missing) write(id);
    return [...have, ...missing];
  };
  return {
    ...remote,
    saved: add(remote.saved, guest.saved, (id) => void setCollection("saved", id, true)),
    liked: add(remote.liked, guest.liked, (id) => void setCollection("liked", id, true)),
    following: add(remote.following, guest.following, (id) => void setFollow(id, true)),
  };
}

export function AppStateProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);
  const [liked, setLiked] = useState<string[]>([]);
  const [following, setFollowing] = useState<string[]>([]);
  const [seen, setSeen] = useState<string[]>([]);
  const [preferences, setPreferences] = useState<Preferences>(EMPTY_PREFS);
  const [feedMatchMode, setFeedMatchModeState] =
    useState<FeedMatchMode>("normal");
  const [feedMatchModeManual, setFeedMatchModeManual] = useState(false);
  const [tutorialDone, setTutorialDone] = useState(false);
  const [onboardingDone, setOnboardingDone] = useState(false);
  const [authSeen, setAuthSeen] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [subscription, setSubscription] =
    useState<SubscriptionState>(NO_SUBSCRIPTION);
  const [proPrompt, setProPrompt] = useState<PaywallReason | null>(null);
  const [downloadRequest, setDownloadRequest] = useState<Artwork | null>(null);
  const [authPrompt, setAuthPrompt] = useState(false);
  /** The user whose profile lookup finished (loaded, failed or timed out). */
  const [roleCheckedFor, setRoleCheckedFor] = useState<string | null>(null);

  // True once a Supabase (anonymous) session exists — gates cloud writes.
  const cloudReady = useRef(false);
  /** Skip duplicate cloud pulls when ensureSession and INITIAL_SESSION race. */
  const hydratedUserIdRef = useRef<string | null>(null);

  // Union incoming ids into the local seen set (and cache) without dropping any.
  const mergeSeen = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setSeen((prev) => {
      const next = Array.from(new Set([...prev, ...ids]));
      if (next.length === prev.length) return prev;
      writeJSON(STORAGE_KEYS.seen, next);
      return next;
    });
  }, []);

  const applyRemoteUserData = useCallback((remote: Awaited<ReturnType<typeof fetchUserData>>) => {
    if (!remote) return;
    setSaved(remote.saved);
    setLiked(remote.liked);
    setFollowing(remote.following);
    writeJSON(STORAGE_KEYS.saved, remote.saved);
    writeJSON(STORAGE_KEYS.liked, remote.liked);
    writeJSON(STORAGE_KEYS.following, remote.following);
  }, []);

  /** Restore terms / onboarding / prefs from the signed-in profile. */
  const applyProfileOnboarding = useCallback((profile: Profile) => {
    if (profile.terms_version === TERMS_VERSION && profile.terms_accepted_at) {
      setTermsAccepted(true);
      writeJSON(STORAGE_KEYS.termsAccepted, true);
      writeJSON(STORAGE_KEYS.termsVersion, TERMS_VERSION);
    }
    if (profile.auth_seen) {
      setAuthSeen(true);
      writeJSON(STORAGE_KEYS.authSeen, true);
    }
    if (profile.tutorial_done) {
      setTutorialDone(true);
      writeJSON(STORAGE_KEYS.tutorialDone, true);
    }
    if (profile.onboarding_done) {
      setOnboardingDone(true);
      writeJSON(STORAGE_KEYS.onboardingDone, true);
    }
    if (profile.preferences && typeof profile.preferences === "object") {
      const next = normalizePreferences(profile.preferences);
      // Cloud prefs win when marked completed so a returning member skips the gate.
      if (next.completed) {
        setPreferences(next);
        writeJSON(STORAGE_KEYS.preferences, next);
        if (!profile.onboarding_done) {
          // Prefs already finished elsewhere — don't force personalization again.
          setOnboardingDone(true);
          writeJSON(STORAGE_KEYS.onboardingDone, true);
        }
      }
    }
  }, []);

  const hydrateFromCloud = useCallback(
    async (
      userId: string,
      opts?: { includeProfile?: boolean; user?: User | null; carryOver?: GuestLists },
    ) => {
      if (hydratedUserIdRef.current === userId) return;
      hydratedUserIdRef.current = userId;
      cloudReady.current = true;
      const [remote, remoteSeen, profile] = await Promise.all([
        fetchUserData(),
        fetchSeen(),
        // Always try — signed-in members restore terms/prefs/onboarding;
        // guests get null or an empty row and we no-op.
        fetchProfile(),
      ]);
      mergeSeen(remoteSeen);
      applyRemoteUserData(
        remote && opts?.carryOver ? carryGuestListsInto(remote, opts.carryOver) : remote,
      );
      if (profile) {
        setProfile(profile);
        applyProfileOnboarding(profile);
      } else if (opts?.includeProfile && opts.user && !opts.user.is_anonymous) {
        setProfile(null);
      }
      // Loaded or not, the lookup is over — never leave the shell waiting.
      setRoleCheckedFor(userId);
    },
    [applyRemoteUserData, applyProfileOnboarding, mergeSeen],
  );

  // Hydrate from localStorage immediately (instant + offline cache), then, if
  // Supabase is configured, sign in anonymously and replace with cloud data.
  useEffect(() => {
    setSaved(readJSON<string[]>(STORAGE_KEYS.saved, []));
    setLiked(readJSON<string[]>(STORAGE_KEYS.liked, []));
    setFollowing(readJSON<string[]>(STORAGE_KEYS.following, []));
    setSeen(readJSON<string[]>(STORAGE_KEYS.seen, []));
    setPreferences(
      normalizePreferences(
        readJSON<Partial<Preferences>>(STORAGE_KEYS.preferences, EMPTY_PREFS),
      ),
    );
    setFeedMatchModeState(readFeedMatchMode());
    setFeedMatchModeManual(
      readJSON<boolean>(STORAGE_KEYS.feedMatchModeManual, false),
    );
    setTutorialDone(readJSON<boolean>(STORAGE_KEYS.tutorialDone, false));
    setOnboardingDone(readJSON<boolean>(STORAGE_KEYS.onboardingDone, false));
    setAuthSeen(readJSON<boolean>(STORAGE_KEYS.authSeen, false));
    const localTermsVersion = readJSON<string | null>(STORAGE_KEYS.termsVersion, null);
    const localTermsAccepted = readJSON<boolean>(STORAGE_KEYS.termsAccepted, false);
    setTermsAccepted(localTermsAccepted && localTermsVersion === TERMS_VERSION);
    setReady(true);

    let cancelled = false;
    (async () => {
      const userId = await ensureSession();
      if (cancelled || !userId) return;
      await hydrateFromCloud(userId);
    })();

    return () => {
      cancelled = true;
    };
  }, [hydrateFromCloud]);

  // Track the Supabase auth session so the UI can reflect who's signed in and
  // re-pull cloud data when a real account logs in (or out). Native OAuth is
  // completed by the deep-link listener registered here.
  useEffect(() => {
    if (!supabase) return;

    initNativeAuthListener();

    let cancelled = false;
    void (async () => {
      try {
        // Finish any redirect sign-in (OAuth / email confirmation) before we
        // read the current user, so a fresh confirmation lands as signed-in.
        await completeAuthFromUrl();

        // `getUser()` validates the token over the network. Offline (or behind
        // a blocking proxy) it does NOT throw: it returns `{ user: null, error }`.
        // Only an answer from the auth server itself (invalid or deleted user)
        // means "nobody is signed in"; any other failure falls back to the
        // cached session, read locally, so a member stays a member offline.
        // (Treating a network error as "signed out" showed members as guests,
        // and their "Delete my data" then deleted the real account.)
        let currentUser: User | null = null;
        try {
          const { data, error } = await supabase.auth.getUser();
          if (!error) {
            currentUser = data.user ?? null;
          } else if (!isAuthApiError(error)) {
            const { data: cached } = await supabase.auth.getSession();
            currentUser = cached.session?.user ?? null;
          }
        } catch {
          const { data } = await supabase.auth.getSession();
          currentUser = data.session?.user ?? null;
        }

        if (cancelled) return;
        setUser(currentUser);
        if (currentUser && !currentUser.is_anonymous) {
          const p = await fetchProfile();
          if (!cancelled) {
            setProfile(p);
            if (p) applyProfileOnboarding(p);
            // A failed lookup (offline, slow network) returns null; the shell
            // must still open rather than wait for a role that isn't coming.
            setRoleCheckedFor(currentUser.id);
          }
        }
      } catch (err) {
        // Never let an auth/network failure surface as an uncaught rejection —
        // the app runs fine on localStorage until connectivity returns.
        if (!cancelled) {
          console.warn("Auth: could not load current user (offline?).", err);
        }
      }
    })();

    // Who was signed in before this event — to tell a guest becoming a member.
    let previousUser: User | null = null;
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      const nextUser = session?.user ?? null;
      const before = previousUser;
      previousUser = nextUser;
      setUser(nextUser);
      if (!nextUser && event !== "SIGNED_OUT") {
        // INITIAL_SESSION without a session: either a true first launch
        // (nothing cached) or a token refresh that failed offline, where the
        // session is still stored and TOKEN_REFRESHED follows once the network
        // is back. Keep the cached lists either way; only a real sign-out
        // (SIGNED_OUT, also emitted when the server revokes the session)
        // clears them.
        cloudReady.current = false;
        return;
      }
      if (!nextUser) {
        cloudReady.current = false;
        hydratedUserIdRef.current = null;
        setProfile(null);
        setSaved([]);
        setLiked([]);
        setFollowing([]);
        writeJSON(STORAGE_KEYS.saved, []);
        writeJSON(STORAGE_KEYS.liked, []);
        writeJSON(STORAGE_KEYS.following, []);
        return;
      }
      cloudReady.current = true;
      if (event === "INITIAL_SESSION" && hydratedUserIdRef.current === nextUser.id) {
        return;
      }
      // A guest who signs in with Apple, Google or an existing email account
      // gets a NEW user id (only a fresh email sign-up upgrades the guest in
      // place). Their Vault, likes and follows would otherwise be replaced by
      // the account's empty lists, although sign-in promises to keep them.
      const carryOver =
        before?.is_anonymous && !nextUser.is_anonymous && before.id !== nextUser.id
          ? readGuestLists()
          : undefined;
      void hydrateFromCloud(nextUser.id, {
        includeProfile: true,
        user: nextUser,
        carryOver,
      });
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [hydrateFromCloud, applyProfileOnboarding]);

  const requestSignIn = useCallback(() => {
    setAuthPrompt(true);
  }, []);

  const dismissSignIn = useCallback(() => {
    setAuthPrompt(false);
  }, []);

  const signOut = useCallback(async (opts?: { deleteData?: boolean }) => {
    setAuthPrompt(false);
    // Stay in the museum as a guest — do not re-open the first-launch auth gate.
    setAuthSeen(true);
    writeJSON(STORAGE_KEYS.authSeen, true);
    // The account's cached data leaves with it, before the guest session
    // that follows can merge it in and upload it under its own id.
    clearAccountData({ personal: opts?.deleteData });
    setSaved([]);
    setLiked([]);
    setFollowing([]);
    setSeen([]);
    if (opts?.deleteData) {
      setPreferences(EMPTY_PREFS);
      setFeedMatchModeState("normal");
      setFeedMatchModeManual(false);
    }
    await authSignOut();
    await ensureSession();
  }, []);

  const setAvatar = useCallback(async (file: File) => {
    const avatarUrl = await setAvatarRemote(file);
    setProfile((prev) => {
      if (prev) return { ...prev, avatar_url: avatarUrl };
      if (!user) return prev;
      const meta = (user.user_metadata ?? {}) as { full_name?: string; name?: string };
      return {
        id: user.id,
        full_name: meta.full_name ?? meta.name ?? null,
        email: user.email ?? null,
        avatar_url: avatarUrl,
      };
    });
  }, [user]);

  const setDisplayName = useCallback(async (name: string) => {
    const fullName = await setDisplayNameRemote(name);
    setProfile((prev) => {
      if (prev) return { ...prev, full_name: fullName };
      if (!user) return prev;
      return {
        id: user.id,
        full_name: fullName,
        email: user.email ?? null,
        avatar_url: null,
      };
    });
  }, [user]);

  const markAuthSeen = useCallback(() => {
    setAuthSeen(true);
    writeJSON(STORAGE_KEYS.authSeen, true);
    if (cloudReady.current) void syncOnboardingRemote({ auth_seen: true });
  }, []);

  const acceptTerms = useCallback(() => {
    setTermsAccepted(true);
    writeJSON(STORAGE_KEYS.termsAccepted, true);
    writeJSON(STORAGE_KEYS.termsVersion, TERMS_VERSION);
    if (cloudReady.current) void acceptTermsRemote(TERMS_VERSION);
  }, []);

  const isAdmin = profile?.role === "admin";

  // A profile lookup that neither loads nor fails (a stalled request) still
  // ends: after ROLE_LOOKUP_TIMEOUT_MS the member app opens.
  const memberId = user && !user.is_anonymous ? user.id : null;
  useEffect(() => {
    if (!memberId) return;
    const timer = setTimeout(() => setRoleCheckedFor(memberId), ROLE_LOOKUP_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [memberId]);
  const roleResolved =
    !memberId || roleCheckedFor === memberId || profile?.id === memberId;

  const markSeen = useCallback((id: string) => {
    setSeen((prev) => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      writeJSON(STORAGE_KEYS.seen, next);
      if (cloudReady.current) void markSeenRemote(id);
      return next;
    });
  }, []);

  // Build a toggle that updates state, mirrors to localStorage, and (when a
  // cloud session exists) persists the change to Supabase.
  const makeToggle = useCallback(
    (
      setter: React.Dispatch<React.SetStateAction<string[]>>,
      key: string,
      persist: (id: string, on: boolean) => void
    ) =>
      (id: string) => {
        // A light tick for like / save / follow — the iPhone's own feel.
        tapHaptic();
        setter((prev) => {
          const on = !prev.includes(id);
          const next = on ? [...prev, id] : prev.filter((x) => x !== id);
          writeJSON(key, next);
          if (cloudReady.current) persist(id, on);
          return next;
        });
      },
    []
  );

  const toggleSaved = useMemo(
    () =>
      makeToggle(setSaved, STORAGE_KEYS.saved, (id, on) =>
        setCollection("saved", id, on)
      ),
    [makeToggle]
  );
  const toggleLiked = useMemo(
    () =>
      makeToggle(setLiked, STORAGE_KEYS.liked, (id, on) =>
        setCollection("liked", id, on)
      ),
    [makeToggle]
  );
  const toggleFollowing = useMemo(
    () =>
      makeToggle(setFollowing, STORAGE_KEYS.following, (id, on) =>
        setFollow(id, on)
      ),
    [makeToggle]
  );

  const forgetArtworks = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    const gone = new Set(ids);
    const drop = (
      setter: React.Dispatch<React.SetStateAction<string[]>>,
      key: string,
      kind: CollectionKind,
    ) => {
      setter((prev) => {
        const next = prev.filter((id) => !gone.has(id));
        if (next.length === prev.length) return prev;
        writeJSON(key, next);
        if (cloudReady.current) {
          for (const id of ids) {
            if (prev.includes(id)) void setCollection(kind, id, false);
          }
        }
        return next;
      });
    };
    drop(setSaved, STORAGE_KEYS.saved, "saved");
    drop(setLiked, STORAGE_KEYS.liked, "liked");
  }, []);

  const refreshSubscription = useCallback(async () => {
    // A failed read keeps what we had: a member on a flaky connection must
    // not drop to the free tier for the rest of the session.
    const state = await fetchSubscription();
    if (state) setSubscription(state);
  }, []);

  /**
   * Fetch, then re-send the device's App Store entitlements if the server
   * doesn't show the Guild. Silent (no password prompt) and never throws.
   */
  const syncNow = useCallback(async (): Promise<boolean> => {
    const state = await fetchSubscription();
    if (state) setSubscription(state);
    if (state?.active) return true;
    const synced = await syncEntitlements();
    if (synced.active) {
      setSubscription(synced);
      return true;
    }
    return false;
  }, []);

  const resyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resyncSubscription = useCallback(() => {
    if (resyncTimer.current) clearTimeout(resyncTimer.current);
    const delays = [0, 15_000, 45_000, 120_000];
    const step = (i: number) => {
      resyncTimer.current = setTimeout(() => {
        void syncNow().then((ok) => {
          if (!ok && i + 1 < delays.length) step(i + 1);
        });
      }, delays[i]);
    };
    step(0);
  }, [syncNow]);
  useEffect(
    () => () => {
      if (resyncTimer.current) clearTimeout(resyncTimer.current);
    },
    [],
  );

  /**
   * Open the paywall — for guests too. Apple rejected build 1.0 (3) under
   * guideline 5.1.1(v) because guests were sent to sign-in before they could
   * buy. The Guild isn't an account-based feature, so buying must never
   * require registration; an account is offered as optional instead.
   */
  const requestPro = useCallback((reason: PaywallReason) => {
    setProPrompt(reason);
  }, []);

  const dismissPro = useCallback(() => setProPrompt(null), []);

  const requestDownload = useCallback((artwork: Artwork) => {
    setDownloadRequest(artwork);
  }, []);

  const dismissDownload = useCallback(() => setDownloadRequest(null), []);

  /**
   * A real account (email/OAuth) counts as having passed the sign-in gate, even
   * when AuthView never called onClose (OAuth redirects away). Signing out must
   * not send them back through first-launch auth.
   */
  useEffect(() => {
    if (!user || user.is_anonymous) return;
    setAuthSeen(true);
    writeJSON(STORAGE_KEYS.authSeen, true);
    if (cloudReady.current) void syncOnboardingRemote({ auth_seen: true });
    setAuthPrompt(false);
  }, [user]);

  /**
   * One-shot backfill: members who finished onboarding on this device before
   * profiles gained these columns push local flags up so the next login skips
   * Terms / personalization.
   */
  const onboardingBackfilled = useRef<string | null>(null);
  useEffect(() => {
    if (!user || user.is_anonymous) return;
    if (onboardingBackfilled.current === user.id) return;
    onboardingBackfilled.current = user.id;
    if (!cloudReady.current) return;
    const localOnboarding = readJSON<boolean>(STORAGE_KEYS.onboardingDone, false);
    const localTutorial = readJSON<boolean>(STORAGE_KEYS.tutorialDone, false);
    const localPrefs = normalizePreferences(
      readJSON<Partial<Preferences>>(STORAGE_KEYS.preferences, EMPTY_PREFS),
    );
    if (!localOnboarding && !localPrefs.completed && !localTutorial) return;
    void syncOnboardingRemote({
      onboarding_done: localOnboarding || localPrefs.completed,
      tutorial_done: localTutorial,
      auth_seen: true,
      ...(localPrefs.completed ? { preferences: localPrefs } : {}),
    });
  }, [user]);

  /**
   * Re-read entitlement whenever the user changes — guests included, since a
   * guest can subscribe without an account. Signing out must clear it
   * immediately: a stale `isPro` would show the next user of the device a
   * Guild badge that the server then refuses to honour.
   *
   * When the server has no Guild for this user, the device's own App Store
   * entitlements are re-sent (silently, no password prompt). That is what
   * carries a guest's purchase into an account created later, and restores
   * the Guild after a reinstall, without pressing Restore.
   *
   * It runs on EVERY change of user, not once per user per session: the
   * server moves the subscription to whoever last sent it, so signing out
   * hands it to the new guest session, and signing back in must take it
   * back. (Once-per-session left a member who signed out and in again on
   * the free tier until they relaunched or pressed Restore.)
   */
  const userId = user?.id ?? null;
  useEffect(() => {
    setSubscription(NO_SUBSCRIPTION);
    if (!userId) return;
    let cancelled = false;
    void (async () => {
      const state = await fetchSubscription();
      if (cancelled) return;
      if (state) setSubscription(state);
      if (state?.active) return;
      const synced = await syncEntitlements();
      if (!cancelled && synced.active) setSubscription(synced);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  /**
   * Coming back to the app re-checks the Guild when it isn't active: covers a
   * purchase our server couldn't confirm at the time, a renewal or an Ask to
   * Buy approval that landed while the app was in the background, and a
   * launch that happened offline.
   */
  const subscriptionActive = subscription.active;
  useEffect(() => {
    if (!userId || subscriptionActive) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void syncNow();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [userId, subscriptionActive, syncNow]);

  // Purchases that finish outside the purchase sheet (Ask to Buy approval,
  // offer codes, renewals) are verified and applied as they arrive.
  useEffect(() => watchTransactionUpdates(setSubscription), []);

  const applyFeedMatchMode = useCallback(
    (mode: FeedMatchMode, manual: boolean) => {
      setFeedMatchModeState(mode);
      writeJSON(STORAGE_KEYS.feedMatchMode, mode);
      if (manual) {
        setFeedMatchModeManual(true);
        writeJSON(STORAGE_KEYS.feedMatchModeManual, true);
      }
    },
    [],
  );

  const setFeedMatchMode = useCallback(
    (mode: FeedMatchMode) => {
      applyFeedMatchMode(mode, true);
    },
    [applyFeedMatchMode],
  );

  const savePreferences = useCallback(
    (prefs: Omit<Preferences, "completed">) => {
      const next: Preferences = normalizePreferences({ ...prefs, completed: true });
      setPreferences(next);
      writeJSON(STORAGE_KEYS.preferences, next);
      // First personalization → Strong, unless the user already picked a mode.
      if (hasTastePreferences(next) && !feedMatchModeManual) {
        applyFeedMatchMode("strong", false);
      }
      if (cloudReady.current) {
        void syncOnboardingRemote({ preferences: next });
      }
    },
    [applyFeedMatchMode, feedMatchModeManual],
  );

  const dismissPreferences = useCallback(() => {
    setPreferences((prev) => {
      const next = normalizePreferences({ ...prev, completed: true });
      writeJSON(STORAGE_KEYS.preferences, next);
      if (cloudReady.current) {
        void syncOnboardingRemote({ preferences: next });
      }
      return next;
    });
  }, []);

  const completeTutorial = useCallback(() => {
    setTutorialDone(true);
    writeJSON(STORAGE_KEYS.tutorialDone, true);
    if (cloudReady.current) void syncOnboardingRemote({ tutorial_done: true });
  }, []);

  const restartTutorial = useCallback(() => {
    setTutorialDone(false);
    writeJSON(STORAGE_KEYS.tutorialDone, false);
    if (cloudReady.current) void syncOnboardingRemote({ tutorial_done: false });
  }, []);

  const completeOnboarding = useCallback(() => {
    setOnboardingDone(true);
    writeJSON(STORAGE_KEYS.onboardingDone, true);
    if (cloudReady.current) {
      void syncOnboardingRemote({ onboarding_done: true, auth_seen: true });
    }
  }, []);

  const restartOnboarding = useCallback(() => {
    setOnboardingDone(false);
    writeJSON(STORAGE_KEYS.onboardingDone, false);
    if (cloudReady.current) void syncOnboardingRemote({ onboarding_done: false });
  }, []);

  const savedSet = useMemo(() => new Set(saved), [saved]);
  const likedSet = useMemo(() => new Set(liked), [liked]);
  const followingSet = useMemo(() => new Set(following), [following]);
  const seenSet = useMemo(() => new Set(seen), [seen]);

  const isSaved = useCallback((id: string) => savedSet.has(id), [savedSet]);
  const isLiked = useCallback((id: string) => likedSet.has(id), [likedSet]);
  const isFollowing = useCallback(
    (id: string) => followingSet.has(id),
    [followingSet],
  );
  const isSeen = useCallback((id: string) => seenSet.has(id), [seenSet]);

  const value = useMemo<AppStateValue>(
    () => ({
      ready,
      saved,
      liked,
      following,
      isSaved,
      isLiked,
      isFollowing,
      toggleSaved,
      toggleLiked,
      toggleFollowing,
      forgetArtworks,
      seen,
      isSeen,
      markSeen,
      preferences,
      savePreferences,
      dismissPreferences,
      feedMatchMode,
      setFeedMatchMode,
      tutorialDone,
      completeTutorial,
      restartTutorial,
      onboardingDone,
      completeOnboarding,
      restartOnboarding,
      authSeen,
      markAuthSeen,
      authPrompt,
      requestSignIn,
      dismissSignIn,
      termsAccepted,
      acceptTerms,
      isAdmin,
      user,
      profile,
      setAvatar,
      setDisplayName,
      isGuest: !user || user.is_anonymous === true,
      roleResolved,
      signOut,
      subscription,
      isPro: subscription.active,
      setSubscription,
      refreshSubscription,
      resyncSubscription,
      proPrompt,
      requestPro,
      dismissPro,
      downloadRequest,
      requestDownload,
      dismissDownload,
    }),
    [
      ready,
      saved,
      liked,
      following,
      isSaved,
      isLiked,
      isFollowing,
      toggleSaved,
      toggleLiked,
      toggleFollowing,
      forgetArtworks,
      seen,
      isSeen,
      markSeen,
      preferences,
      savePreferences,
      dismissPreferences,
      feedMatchMode,
      setFeedMatchMode,
      tutorialDone,
      completeTutorial,
      restartTutorial,
      onboardingDone,
      completeOnboarding,
      restartOnboarding,
      authSeen,
      markAuthSeen,
      authPrompt,
      requestSignIn,
      dismissSignIn,
      termsAccepted,
      acceptTerms,
      isAdmin,
      user,
      profile,
      setAvatar,
      setDisplayName,
      roleResolved,
      signOut,
      subscription,
      setSubscription,
      refreshSubscription,
      resyncSubscription,
      proPrompt,
      requestPro,
      dismissPro,
      downloadRequest,
      requestDownload,
      dismissDownload,
    ],
  );

  return (
    <AppStateContext.Provider value={value}>
      {children}
    </AppStateContext.Provider>
  );
}

export function useAppState(): AppStateValue {
  const ctx = useContext(AppStateContext);
  if (!ctx) {
    throw new Error("useAppState must be used within an AppStateProvider");
  }
  return ctx;
}
