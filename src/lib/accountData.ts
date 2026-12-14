/**
 * Per-account data cached on this device, and wiping it.
 * ---------------------------------------------------------------------------
 * Saved and liked works, follows, seen works and quiz progress are mirrored
 * to localStorage so the app works offline. They belong to whoever is signed
 * in, so they must leave the device with that account:
 *
 *   - Sign out: the guest session that follows starts clean. Otherwise it
 *     inherits the member's streak and badges and, because quiz progress
 *     syncs up, re-uploads them under the guest's own id.
 *   - Delete account / Delete my data: the same, plus personal choices such
 *     as taste preferences, so Profile shows what was actually deleted and
 *     nothing of the erased account is uploaded again afterwards.
 *
 * Device settings stay: music, text size, the usage-data choice, accepted
 * Terms and finished onboarding describe the device, not the account.
 */
import { STORAGE_KEYS } from "./storage";
import { clearCooldowns } from "./quiz/cooldowns";

const ACCOUNT_KEYS: readonly string[] = [
  STORAGE_KEYS.saved,
  STORAGE_KEYS.liked,
  STORAGE_KEYS.following,
  STORAGE_KEYS.seen,
  STORAGE_KEYS.quizProgress,
  STORAGE_KEYS.quizDaily,
  STORAGE_KEYS.quizBadges,
  STORAGE_KEYS.quizScores,
  STORAGE_KEYS.quizSelectedBadge,
  STORAGE_KEYS.quizEngineSeen,
];

/** Cleared only when the data is deleted, not on a plain sign-out. */
const PERSONAL_KEYS: readonly string[] = [
  STORAGE_KEYS.preferences,
  STORAGE_KEYS.feedMatchMode,
  STORAGE_KEYS.feedMatchModeManual,
];

export function clearAccountData(opts: { personal?: boolean } = {}): void {
  if (typeof window === "undefined") return;
  const keys = opts.personal ? [...ACCOUNT_KEYS, ...PERSONAL_KEYS] : ACCOUNT_KEYS;
  for (const key of keys) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Storage unavailable — nothing persisted to remove.
    }
  }
  clearCooldowns();
}
