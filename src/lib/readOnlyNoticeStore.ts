/**
 * readOnlyNoticeStore — Remembers on this device which read-only notices were
 * already collapsed ("Öffentliche Ansicht.", "Nur ansehen.", "Snapshot.", the
 * Ablauf-Link …), so the same link opens with the notice collapsed next time.
 *
 * One localStorage entry, `sp:readonly-notice` → `{"v":1,"seen":{"<key>": <epochMs>}}`,
 * with at most 200 keys (the oldest go first). Device-local UI state, nothing
 * sensitive: link tokens are hashed, never stored as they are. Storage that is
 * missing, full or corrupt never throws; then only the current visit remembers.
 *
 * Used by: useReadOnlyNotice, WorkshopPlanner
 */
import type { WorkshopSource } from '@/lib/workshopServer';
import { hashString } from '@/lib/hash';

export const READ_ONLY_NOTICE_STORAGE_KEY = 'sp:readonly-notice';
export const READ_ONLY_NOTICE_MAX_ENTRIES = 200;

type SeenMap = Record<string, number>;

const readSeen = (): SeenMap => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(READ_ONLY_NOTICE_STORAGE_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object' || (raw as { v?: unknown }).v !== 1) return {};
    const seen = (raw as { seen?: unknown }).seen;
    if (!seen || typeof seen !== 'object' || Array.isArray(seen)) return {};
    const result: SeenMap = {};
    for (const [key, at] of Object.entries(seen)) {
      if (typeof at === 'number' && Number.isFinite(at)) result[key] = at;
    }
    return result;
  } catch {
    return {};
  }
};

/** The notice with this key was collapsed on this device before. */
export const isNoticeSeen = (key: string): boolean => Object.prototype.hasOwnProperty.call(readSeen(), key);

/** Remembers a collapsed notice; keeps the newest 200. Never throws. */
export const markNoticeSeen = (key: string, now: number = Date.now()): void => {
  try {
    const seen = readSeen();
    delete seen[key];
    seen[key] = now;
    const newest = Object.entries(seen)
      .sort((a, b) => a[1] - b[1])
      .slice(-READ_ONLY_NOTICE_MAX_ENTRIES);
    localStorage.setItem(READ_ONLY_NOTICE_STORAGE_KEY, JSON.stringify({ v: 1, seen: Object.fromEntries(newest) }));
  } catch {
    // Private mode or full storage: the notice stays collapsed for this visit only.
  }
};

/**
 * Key of a notice that belongs to a link token (`p` public link, `a` Ablauf-Link …).
 * The token is a bearer capability, so only its fingerprint is stored.
 */
export const tokenNoticeKey = (prefix: string, token: string): string => `${prefix}:${hashString(token)}`;

/**
 * Key of the read-only notice of a planner source: `s:<id>` for a session,
 * `p:<hash of the token>` for the public link, `snap:<hash of the plan>` for a snapshot,
 * `v:<id>:<version id>` for the preview of a saved version (its banner replaces the notice).
 * Compute it once per source: a snapshot plan can be large.
 */
export const noticeKeyOf = (source: WorkshopSource): string => {
  if (source.kind === 'session') return `s:${source.id}`;
  if (source.kind === 'public') return tokenNoticeKey('p', source.token);
  if (source.kind === 'version') return `v:${source.sessionId}:${source.version.id}`;
  return `snap:${hashString(JSON.stringify(source.data))}`;
};
