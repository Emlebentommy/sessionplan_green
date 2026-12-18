/**
 * Sessions that earlier versions (before accounts) kept in this browser.
 *
 * They are listed in `localStorage['sp:sessions']`; entries of type `local`
 * carry the whole plan as compressed snapshot hash (`urlHash`). The overview
 * offers to take them over once as new own sessions and then removes them
 * from the device. Entries of type `dynamic` only pointed at the former link
 * server and hold no plan, so they cannot be taken over and are cleaned up
 * together with the rest.
 */
import { createSession } from '@/lib/api/sessions';
import { planStats } from '@/lib/workshopServer';
import { KEYS } from '@/lib/workshopLocalStorage';
import { decodeWorkshopFromUrl } from '@/lib/workshopUrl';
import type { WorkshopData } from '@/types/workshop';

export interface LegacyLocalSession {
  /** Id of the entry in `sp:sessions` (not a server id). */
  id: string;
  title: string;
  /** When the plan was last changed on this device (ms), or null if unknown. */
  updatedAt: number | null;
  /** Top-level items of all days. */
  itemCount: number;
  data: WorkshopData;
}

interface RawEntry {
  id: string;
  type: 'local';
  urlHash: string;
  title?: unknown;
  updatedAt?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readRaw = (): unknown[] => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEYS.sessions) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const isLocalEntry = (value: unknown): value is RawEntry =>
  isRecord(value) && value.type === 'local' && typeof value.id === 'string' && typeof value.urlHash === 'string' && value.urlHash !== '';

/**
 * The plans of earlier versions on this device that can still be read,
 * most recently changed first.
 */
export const readLegacyLocalSessions = (): LegacyLocalSession[] => {
  const sessions: LegacyLocalSession[] = [];
  for (const entry of readRaw().filter(isLocalEntry)) {
    const data = decodeWorkshopFromUrl(entry.urlHash);
    if (!data) continue;
    const title = typeof data.workshop?.title === 'string' && data.workshop.title.trim()
      ? data.workshop.title.trim()
      : typeof entry.title === 'string' ? entry.title : '';
    sessions.push({
      id: entry.id,
      title,
      updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : null,
      itemCount: planStats(data).itemCount,
      data,
    });
  }
  return sessions.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
};

/**
 * Removes the given entries from the device, and with them the entries that
 * cannot be taken over anyway (other types). Once no readable plan is left,
 * the whole list is removed.
 */
export const removeLegacyLocalSessions = (ids: readonly string[]): void => {
  const removed = new Set(ids);
  const remaining = readRaw().filter((entry): entry is RawEntry => isLocalEntry(entry) && !removed.has(entry.id));
  try {
    if (!remaining.some((entry) => decodeWorkshopFromUrl(entry.urlHash) !== null)) localStorage.removeItem(KEYS.sessions);
    else localStorage.setItem(KEYS.sessions, JSON.stringify(remaining));
  } catch {
    // Storage unavailable: the entries are offered again next time.
  }
};

/** Removes all sessions of earlier versions from the device. */
export const discardLegacyLocalSessions = (): void => {
  try {
    localStorage.removeItem(KEYS.sessions);
  } catch {
    // Storage unavailable: nothing to discard.
  }
};

export interface LegacyImportResult {
  /** Entry ids that are now server sessions (and were removed from the device). */
  imported: string[];
  /** Entries that could not be created, with the error of the last attempt. */
  failed: { id: string; error: unknown }[];
}

/**
 * Creates one own session per plan, one after another, and removes each
 * taken-over entry from the device right away (so a reload in between cannot
 * import it twice). `onProgress` reports how many are done.
 */
export const importLegacyLocalSessions = async (
  sessions: readonly LegacyLocalSession[],
  onProgress?: (done: number) => void,
): Promise<LegacyImportResult> => {
  const result: LegacyImportResult = { imported: [], failed: [] };
  for (const session of sessions) {
    try {
      await createSession({ data: session.data, stats: planStats(session.data) });
      result.imported.push(session.id);
      removeLegacyLocalSessions([session.id]);
    } catch (error) {
      result.failed.push({ id: session.id, error });
    }
    onProgress?.(result.imported.length + result.failed.length);
  }
  return result;
};
