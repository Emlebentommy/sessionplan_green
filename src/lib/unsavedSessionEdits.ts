/**
 * @file unsavedSessionEdits — Safety net for edits that could not be saved
 * before the planner closed: the login ended (401 → redirect to the login
 * page), the network failed while leaving, or the tab was reloaded with a
 * save still pending.
 *
 * Kept in `sessionStorage`: it survives the trip through the login page and a
 * reload of the same tab, but not the end of the browser session, so a shared
 * computer does not keep plans around. The planner restores the stash the next
 * time it opens the session for the same person.
 */
import type { WorkshopData } from '@/types/workshop';
import { upgradePlanData } from '@/lib/plan-upgrade';

const KEY_PREFIX = 'sp:unsaved:';

export interface UnsavedSessionEdits {
  /** Person who made the edits; another login never gets them. */
  userId: number | null;
  data: WorkshopData;
  /** Server version the edits are based on. */
  baseVersion: number;
  /** `commitId` of a save of exactly this state that may have reached the server. */
  commitId: string | null;
  savedAt: string;
}

const keyFor = (sessionId: string) => `${KEY_PREFIX}${sessionId}`;

const isStash = (value: unknown): value is UnsavedSessionEdits => {
  if (!value || typeof value !== 'object') return false;
  const stash = value as Record<string, unknown>;
  return (
    (stash.userId === null || typeof stash.userId === 'number') &&
    !!stash.data && typeof stash.data === 'object' && Array.isArray((stash.data as WorkshopData).items) &&
    typeof stash.baseVersion === 'number' &&
    (stash.commitId === null || typeof stash.commitId === 'string') &&
    typeof stash.savedAt === 'string'
  );
};

/** Remembers unsaved edits of a session (replaces an older stash of it). */
export const stashUnsavedEdits = (sessionId: string, edits: Omit<UnsavedSessionEdits, 'savedAt'>): void => {
  try {
    sessionStorage.setItem(keyFor(sessionId), JSON.stringify({ ...edits, savedAt: new Date().toISOString() }));
  } catch (error) {
    // Storage full or disabled: nothing more can be done for these edits here.
    console.error('Could not keep unsaved edits:', error);
  }
};

/** The stash of this session made by `userId`, or null. */
export const readUnsavedEdits = (sessionId: string, userId: number | null): UnsavedSessionEdits | null => {
  try {
    const raw = sessionStorage.getItem(keyFor(sessionId));
    if (!raw) return null;
    const stash: unknown = JSON.parse(raw);
    // A stash from before an update may hold the old format (plan-upgrade.ts).
    return isStash(stash) && stash.userId === userId ? { ...stash, data: upgradePlanData(stash.data) } : null;
  } catch {
    return null;
  }
};

export const clearUnsavedEdits = (sessionId: string): void => {
  try {
    sessionStorage.removeItem(keyFor(sessionId));
  } catch {
    // Storage disabled: there is no stash either.
  }
};
