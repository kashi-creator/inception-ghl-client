import { DNC_TAG, type Tag } from './schema.js';

/**
 * True iff the contact carries the `compliance:dnc` tag.
 *
 * Used by every mutating contact method as a short-circuit: a contact who
 * has explicitly opted out (or generated a spam complaint) must never be
 * mutated, tagged further, or have custom fields written. Removing tags
 * (including the DNC tag itself, for re-opt-in) is still allowed.
 *
 * Reason: CAN-SPAM + the 2026 Google/Yahoo bulk-sender requirements
 * (List-Unsubscribe, < 0.1% complaint rate, 2-day unsub processing) — see
 * INTEGRATION-SOURCE-OF-TRUTH.md §10.
 */
export function isDnc(tags: readonly string[] | undefined): boolean {
  if (!tags) return false;
  for (const t of tags) {
    if (t === DNC_TAG) return true;
  }
  return false;
}

export { DNC_TAG };
export type { Tag };
