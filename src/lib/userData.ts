/**
 * User-data access layer (saved / liked / following).
 * ---------------------------------------------------------------------------
 * Talks to Supabase when it's configured AND an (anonymous) session exists;
 * otherwise everything no-ops here and the caller keeps using localStorage.
 * AppState mirrors writes to localStorage too, so the app works offline and
 * survives Supabase being unreachable.
 */

import type { UserRole } from "@/data/types";
import { supabase } from "./supabase";

export type CollectionKind = "saved" | "liked";

export interface RemoteUserData {
  saved: string[];
  liked: string[];
  following: string[];
}

export interface Profile {
  id: string;
  full_name: string | null;
  email: string | null;
  avatar_url: string | null;
  role?: UserRole;
  terms_accepted_at?: string | null;
  terms_version?: string | null;
  onboarding_done?: boolean | null;
  tutorial_done?: boolean | null;
  auth_seen?: boolean | null;
  preferences?: ProfilePreferences | null;
}

/** Taste prefs mirrored on profiles.preferences (jsonb). */
export interface ProfilePreferences {
  artTypes?: string[];
  periods?: string[];
  empires?: string[];
  artists?: string[];
  interests?: string[];
  completed?: boolean;
}

/** Load the signed-in user's profile row (name/avatar) from Supabase. */
export async function fetchProfile(): Promise<Profile | null> {
  if (!supabase) return null;
  try {
    const { data: auth } = await supabase.auth.getUser();
    const uid = auth.user?.id;
    if (!uid) return null;
    const { data, error } = await supabase
      .from("profiles")
      .select(
        "id, full_name, email, avatar_url, role, terms_accepted_at, terms_version, onboarding_done, tutorial_done, auth_seen, preferences",
      )
      .eq("id", uid)
      .maybeSingle();
    if (error) {
      // Older projects may not have run profile-onboarding.sql yet — fall back.
      if (/column|does not exist|42703/i.test(error.message)) {
        const { data: basic, error: basicErr } = await supabase
          .from("profiles")
          .select(
            "id, full_name, email, avatar_url, role, terms_accepted_at, terms_version",
          )
          .eq("id", uid)
          .maybeSingle();
        if (basicErr) {
          console.warn("Supabase: profile load failed.", basicErr.message);
          return null;
        }
        return (basic as Profile | null) ?? null;
      }
      console.warn("Supabase: profile load failed.", error.message);
      return null;
    }
    return (data as Profile | null) ?? null;
  } catch (err) {
    console.warn("Supabase: profile load error.", err);
    return null;
  }
}

const AVATAR_BUCKET = "avatars";
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

/** Upload a photo and save its public URL on the signed-in user's profile. */
export async function setAvatarRemote(file: File): Promise<string> {
  if (!supabase) throw new Error("Sign-in is not configured.");
  if (file.size > MAX_AVATAR_BYTES) {
    throw new Error("Image too large (max 5 MB)");
  }
  const type = file.type || "image/jpeg";
  if (!/^image\/(jpeg|png|webp)$/i.test(type)) {
    throw new Error("Use a JPG, PNG, or WebP image");
  }

  const { data: auth } = await supabase.auth.getUser();
  const uid = auth.user?.id;
  if (!uid) throw new Error("You must be signed in.");

  const ext = type.split("/")[1] === "jpeg" ? "jpg" : type.split("/")[1] || "jpg";
  const path = `${uid}/${crypto.randomUUID()}.${ext}`;

  const { error: uploadError } = await supabase.storage
    .from(AVATAR_BUCKET)
    .upload(path, file, {
      cacheControl: "3600",
      upsert: false,
      contentType: type,
    });
  if (uploadError) {
    const detail = uploadError.message || "Upload failed";
    if (/bucket not found/i.test(detail)) {
      // Setup gap (run supabase/avatars.sql) — never shown to members as such.
      console.warn("Supabase: avatars bucket missing — run supabase/avatars.sql.");
      throw new Error("Profile photos aren't available right now. Please try again later.");
    }
    throw new Error(detail);
  }

  const avatarUrl = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(path)
    .data.publicUrl;

  const { error: updateError } = await supabase
    .from("profiles")
    .update({
      avatar_url: avatarUrl,
      updated_at: new Date().toISOString(),
    })
    .eq("id", uid);
  if (updateError) throw updateError;

  return avatarUrl;
}

/** Longest display name the app accepts (the database also trims, to 60). */
export const MAX_DISPLAY_NAME = 40;

/**
 * Set the signed-in member's public display name (shown on comments and the
 * Hall boards). Runs the same word filter the database applies, first, so a
 * rejected name gets a message instead of silently becoming "Member".
 * Returns the stored name; empty clears it (they then show as "Member").
 */
export async function setDisplayNameRemote(name: string): Promise<string | null> {
  if (!supabase) throw new Error("Sign-in is not configured.");
  const clean = name.replace(/\s+/g, " ").trim().slice(0, MAX_DISPLAY_NAME);

  const { data: auth } = await supabase.auth.getUser();
  const uid = auth.user?.id;
  if (!uid || auth.user?.is_anonymous) throw new Error("Sign in to set a display name.");

  if (clean) {
    const { data: blocked, error: checkError } = await supabase.rpc(
      "contains_blocked_language",
      { input: clean },
    );
    if (!checkError && blocked === true) {
      throw new Error("That name isn't allowed on Narsil. Please choose another.");
    }
  }

  const { data, error } = await supabase
    .from("profiles")
    .update({ full_name: clean || null, updated_at: new Date().toISOString() })
    .eq("id", uid)
    .select("full_name")
    .single();
  if (error) {
    console.warn("Supabase: display name update failed.", error.message);
    throw new Error("Couldn't save your name. Check your connection and try again.");
  }
  return (data as { full_name: string | null } | null)?.full_name ?? null;
}

/** Persist ToS acceptance on the signed-in user's profile. */
export async function acceptTermsRemote(version: string): Promise<void> {
  if (!supabase) return;
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth.user?.id;
  if (!uid) return;
  const { error } = await supabase
    .from("profiles")
    .update({
      terms_accepted_at: new Date().toISOString(),
      terms_version: version,
      updated_at: new Date().toISOString(),
    })
    .eq("id", uid);
  if (error) console.warn("Supabase: terms acceptance failed.", error.message);
}

/** Persist onboarding / prefs flags so they survive login on a new device. */
export async function syncOnboardingRemote(patch: {
  onboarding_done?: boolean;
  tutorial_done?: boolean;
  auth_seen?: boolean;
  preferences?: ProfilePreferences;
}): Promise<void> {
  if (!supabase) return;
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth.user?.id;
  if (!uid) return;
  const { error } = await supabase
    .from("profiles")
    .update({
      ...patch,
      updated_at: new Date().toISOString(),
    })
    .eq("id", uid);
  if (error) {
    console.warn("Supabase: onboarding sync failed.", error.message);
  }
}

/**
 * Make sure we have a user id. With anonymous sign-ins enabled in the Supabase
 * dashboard this transparently creates a per-device user. Returns null when
 * Supabase is disabled or anonymous sign-in is not available — callers then
 * stay on localStorage.
 */
type GuestSignIn = ReturnType<NonNullable<typeof supabase>["auth"]["signInAnonymously"]>;
let pendingGuestSignIn: GuestSignIn | null = null;

/**
 * Resolves once any guest sign-in already in flight has finished. Real
 * sign-ins (Apple, Google, email) await this first: a slow guest sign-in that
 * landed AFTER them would otherwise replace the member's session with a new
 * anonymous one.
 */
export async function waitForGuestSession(): Promise<void> {
  if (!pendingGuestSignIn) return;
  try {
    await pendingGuestSignIn;
  } catch {
    /* the guest sign-in failing is fine — nothing to wait for */
  }
}

export async function ensureSession(): Promise<string | null> {
  if (!supabase) return null;
  try {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (data.session?.user) return data.session.user.id;
    // An error here means a stored session exists but couldn't be refreshed
    // (offline, flaky network). Signing in anonymously now would overwrite
    // that member's session for good; wait for the network instead.
    if (sessionError) return null;
    if (!pendingGuestSignIn) {
      pendingGuestSignIn = supabase.auth
        .signInAnonymously()
        .finally(() => {
          pendingGuestSignIn = null;
        });
    }
    const { data: anon, error } = await pendingGuestSignIn;
    if (error) {
      console.warn(
        "Supabase: anonymous sign-in unavailable — using local storage.",
        error.message,
      );
      return null;
    }
    return anon.user?.id ?? null;
  } catch (err) {
    console.warn("Supabase: session check failed — using local storage.", err);
    return null;
  }
}

/** Load the signed-in user's collections + follows from Supabase. */
export async function fetchUserData(): Promise<RemoteUserData | null> {
  if (!supabase) return null;
  try {
    const [collections, follows] = await Promise.all([
      supabase.from("collections").select("artwork_id, kind"),
      supabase.from("follows").select("artist_id"),
    ]);

    if (collections.error || follows.error) {
      console.warn(
        "Supabase: failed to load user data — using local storage.",
        collections.error?.message ?? follows.error?.message,
      );
      return null;
    }

    const saved: string[] = [];
    const liked: string[] = [];
    for (const row of collections.data ?? []) {
      if (row.kind === "saved") saved.push(row.artwork_id);
      else if (row.kind === "liked") liked.push(row.artwork_id);
    }
    const following = (follows.data ?? []).map((r) => r.artist_id);

    return { saved, liked, following };
  } catch (err) {
    console.warn("Supabase: load error — using local storage.", err);
    return null;
  }
}

/** Add/remove an artwork to a collection (saved/liked) for the current user. */
export async function setCollection(
  kind: CollectionKind,
  artworkId: string,
  on: boolean,
): Promise<void> {
  if (!supabase) return;
  try {
    if (on) {
      await supabase.from("collections").upsert({ artwork_id: artworkId, kind });
    } else {
      await supabase
        .from("collections")
        .delete()
        .eq("artwork_id", artworkId)
        .eq("kind", kind);
    }
  } catch (err) {
    console.warn("Supabase: collection write failed.", err);
  }
}

/**
 * Load the set of artwork ids the current user has already seen in the feed.
 * Fails soft (returns []) so a missing `seen` table never breaks startup — run
 * `supabase/seen.sql` to enable cross-device seen tracking.
 */
export async function fetchSeen(): Promise<string[]> {
  if (!supabase) return [];
  try {
    const { data, error } = await supabase.from("seen").select("artwork_id");
    if (error) {
      console.warn("Supabase: seen load failed.", error.message);
      return [];
    }
    return (data ?? []).map((r) => r.artwork_id as string);
  } catch (err) {
    console.warn("Supabase: seen load error.", err);
    return [];
  }
}

/** Record that the current user has seen an artwork (idempotent upsert). */
export async function markSeenRemote(artworkId: string): Promise<void> {
  if (!supabase) return;
  try {
    await supabase.from("seen").upsert({ artwork_id: artworkId });
  } catch (err) {
    console.warn("Supabase: seen write failed.", err);
  }
}

/** Follow/unfollow an artist for the current user. */
export async function setFollow(artistId: string, on: boolean): Promise<void> {
  if (!supabase) return;
  try {
    if (on) {
      await supabase.from("follows").upsert({ artist_id: artistId });
    } else {
      await supabase.from("follows").delete().eq("artist_id", artistId);
    }
  } catch (err) {
    console.warn("Supabase: follow write failed.", err);
  }
}
