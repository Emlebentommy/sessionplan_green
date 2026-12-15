/**
 * userPrefsStore — per-person preferences (language, planner switches,
 * design) as one JSON object, kept in memory, cached on the device and
 * stored on the server via `PUT /api/me/prefs`.
 *
 * - {@link hydratePrefs} is called by the AuthProvider: with the server's
 *   prefs after login (server sync on) or with `null` when nobody is logged
 *   in (local only: changes stay on this device).
 * - {@link setPrefs} deep-merges a patch, notifies subscribers, refreshes the
 *   device cache (`localStorage['sp:prefs-cache']`, read again on the next
 *   start so the UI can be set up before the server answers) and — with sync
 *   on — sends the WHOLE object after a quiet period of {@link PREFS_SAVE_DEBOUNCE_MS}.
 * - Pending changes are sent with `keepalive` when the tab is hidden or
 *   closed. Failed saves are retried with backoff; the first failure of a
 *   streak shows one toast.
 *
 * Fields that are absent mean "default"; every consumer applies its own
 * defaults. Unknown fields from the server are kept and sent back unchanged.
 */
import { useSyncExternalStore } from 'react';
import i18next from 'i18next';
import { toast } from 'sonner';
import { ApiError, isApiError } from '@/lib/api/client';
import { putPrefs } from '@/lib/api/me';
import type { UserPrefs } from '@/lib/api/types';

export type { UserPrefs };

/** A patch for {@link setPrefs}: nested objects are merged; `undefined` removes a field. */
export type PrefsPatch = {
  locale?: UserPrefs['locale'];
  planner?: { [K in keyof NonNullable<UserPrefs['planner']>]?: NonNullable<UserPrefs['planner']>[K] | undefined };
  design?: { [K in keyof NonNullable<UserPrefs['design']>]?: NonNullable<UserPrefs['design']>[K] | undefined };
};

export const PREFS_CACHE_KEY = 'sp:prefs-cache';
export const PREFS_SAVE_DEBOUNCE_MS = 800;
/** Waits before the 1st, 2nd and every further retry of a failed save. */
export const PREFS_RETRY_DELAYS_MS = [2_000, 10_000, 30_000] as const;

const EMPTY_PREFS: UserPrefs = { v: 1 };

type Listener = () => void;
type PlainObject = Record<string, unknown>;

const isPlainObject = (value: unknown): value is PlainObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;

const bool = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);

const withoutUndefined = <T extends PlainObject>(object: T): T => {
  const result = { ...object };
  for (const key of Object.keys(result)) {
    if (result[key] === undefined) delete result[key];
  }
  return result;
};

/**
 * Turns any stored JSON into valid {@link UserPrefs}: known fields with an
 * invalid value are dropped, unknown fields are kept as they are.
 */
export const normalizePrefs = (raw: unknown): UserPrefs => {
  if (!isPlainObject(raw)) return EMPTY_PREFS;
  const result: PlainObject = { ...raw, v: 1 };
  const locale = oneOf(raw.locale, ['de', 'en'] as const);
  if (locale) result.locale = locale;
  else delete result.locale;

  if (isPlainObject(raw.planner)) {
    result.planner = withoutUndefined({
      ...raw.planner,
      showFullPreviewText: bool(raw.planner.showFullPreviewText),
      playModeSounds: bool(raw.planner.playModeSounds),
      timeVisualizationStrip: bool(raw.planner.timeVisualizationStrip),
      keyboardShortcutsEnabled: bool(raw.planner.keyboardShortcutsEnabled),
    });
  } else {
    delete result.planner;
  }

  if (isPlainObject(raw.design)) {
    const accent = raw.design.accentColor;
    result.design = withoutUndefined({
      ...raw.design,
      theme: oneOf(raw.design.theme, ['system', 'light', 'dark'] as const),
      accentColor: accent === null || (typeof accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(accent)) ? accent : undefined,
      fontScale: oneOf(raw.design.fontScale, ['sm', 'md', 'lg', 'xl'] as const),
      density: oneOf(raw.design.density, ['comfortable', 'compact'] as const),
      radius: oneOf(raw.design.radius, ['none', 'sm', 'md', 'lg'] as const),
      fontFamily: oneOf(raw.design.fontFamily, ['archivo', 'ptsans', 'system'] as const),
    });
  } else {
    delete result.design;
  }
  return result as unknown as UserPrefs;
};

/**
 * Deep merge that keeps the identity of every branch the patch does not
 * change (so `useUserPrefs(p => p.design)` only re-renders on design changes).
 * Returns `base` itself when nothing changed.
 */
export const mergePrefs = (base: UserPrefs, patch: PrefsPatch): UserPrefs => {
  const merge = (target: PlainObject, source: PlainObject): PlainObject => {
    let result: PlainObject | null = null;
    for (const [key, value] of Object.entries(source)) {
      const current = target[key];
      let next: unknown;
      if (value === undefined) {
        if (!(key in target)) continue;
        result ??= { ...target };
        delete result[key];
        continue;
      } else if (isPlainObject(value)) {
        next = merge(isPlainObject(current) ? current : {}, value);
      } else {
        next = value;
      }
      if (Object.is(next, current)) continue;
      result ??= { ...target };
      result[key] = next;
    }
    return result ?? target;
  };
  return merge(base as unknown as PlainObject, patch as PlainObject) as unknown as UserPrefs;
};

// ── Module state ─────────────────────────────────────────────────────────────

const readCache = (): UserPrefs | null => {
  try {
    const raw = localStorage.getItem(PREFS_CACHE_KEY);
    return raw ? normalizePrefs(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
};

const writeCache = (prefs: UserPrefs): void => {
  try {
    localStorage.setItem(PREFS_CACHE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage full or unavailable: the in-memory state still applies.
  }
};

const removeCache = (): void => {
  try {
    localStorage.removeItem(PREFS_CACHE_KEY);
  } catch {
    // Nothing cached.
  }
};

let state: UserPrefs = readCache() ?? EMPTY_PREFS;
let syncEnabled = false;
/** The newest state the server confirmed (or was hydrated from). */
let savedState: UserPrefs | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
let failureStreak = 0;
/** Bumped by hydrate/reset so answers to older requests are ignored. */
let generation = 0;
const listeners = new Set<Listener>();

const emit = () => listeners.forEach((listener) => listener());

const isDirty = () => syncEnabled && state !== savedState;

const clearSaveTimer = () => {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
};

const scheduleSave = (delay: number) => {
  clearSaveTimer();
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void sendPending(false);
  }, delay);
};

/** 4xx answers other than timeout/rate limit will not get better by retrying. */
const isPermanentFailure = (error: unknown): boolean =>
  isApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;

const sendPending = (keepalive: boolean): Promise<void> => {
  if (!isDirty()) return inFlight ?? Promise.resolve();
  if (inFlight && !keepalive) return inFlight;
  clearSaveTimer();
  const sent = state;
  const requestGeneration = generation;
  const request = putPrefs(sent, { keepalive }).then(
    () => {
      if (requestGeneration !== generation) return;
      savedState = sent;
      failureStreak = 0;
      if (isDirty()) scheduleSave(PREFS_SAVE_DEBOUNCE_MS);
    },
    (error: unknown) => {
      if (requestGeneration !== generation) return;
      // 401: the AuthProvider logs the person out and resets this store.
      if (error instanceof ApiError && error.status === 401) return;
      if (failureStreak === 0) toast.error(i18next.t('app:prefs.saveFailed'));
      failureStreak += 1;
      if (isPermanentFailure(error)) {
        // Keep the local state but stop sending what the server rejects.
        savedState = sent;
        return;
      }
      const retryAfter = isApiError(error) ? error.retryAfterMs : null;
      const delay = retryAfter ?? PREFS_RETRY_DELAYS_MS[Math.min(failureStreak - 1, PREFS_RETRY_DELAYS_MS.length - 1)];
      scheduleSave(delay);
    },
  );
  const tracked = request.finally(() => {
    if (inFlight === tracked) inFlight = null;
  });
  inFlight = tracked;
  return tracked;
};

// ── Public API ───────────────────────────────────────────────────────────────

/** Current prefs (stable reference until the next change). */
export const getPrefs = (): UserPrefs => state;

/** Deep-merges `patch`, caches it on the device and (when logged in) schedules the server save. */
export const setPrefs = (patch: PrefsPatch): void => {
  const next = mergePrefs(state, patch);
  if (next === state) return;
  state = next;
  writeCache(state);
  emit();
  if (syncEnabled) scheduleSave(PREFS_SAVE_DEBOUNCE_MS);
};

/** Calls `listener` after every change. Returns an unsubscribe function. */
export const subscribe = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Adopts the logged-in person's stored prefs and turns server sync on
 * (pass `{ v: 1 }` when the server has none yet). `null` = nobody is logged
 * in: sync off, the device cache stays in effect.
 */
export const hydratePrefs = (prefs: UserPrefs | null): void => {
  generation += 1;
  clearSaveTimer();
  inFlight = null;
  failureStreak = 0;
  if (prefs) {
    state = normalizePrefs(prefs);
    savedState = state;
    syncEnabled = true;
    writeCache(state);
  } else {
    syncEnabled = false;
    savedState = null;
    state = readCache() ?? EMPTY_PREFS;
  }
  emit();
};

/** Forgets everything (logout): defaults in memory, device cache removed, sync off. */
export const resetPrefs = (): void => {
  generation += 1;
  clearSaveTimer();
  inFlight = null;
  failureStreak = 0;
  syncEnabled = false;
  savedState = null;
  state = EMPTY_PREFS;
  removeCache();
  emit();
};

/** Sends pending changes now (e.g. before logout) and resolves when that request settled. */
export const flushPrefs = (): Promise<void> => sendPending(false);

/** True while there are changes the server has not confirmed yet. */
export const hasPendingPrefs = (): boolean => isDirty();

/**
 * Reads a slice of the prefs and re-renders when it changes. The selector
 * must return a stable value for the same prefs object (a primitive or an
 * existing sub-object, never a freshly built object or array).
 */
export function useUserPrefs<T>(selector: (prefs: UserPrefs) => T): T {
  const read = () => selector(state);
  return useSyncExternalStore(subscribe, read, read);
}

// ── Browser wiring ───────────────────────────────────────────────────────────

if (typeof window !== 'undefined') {
  const flushOnLeave = () => {
    if (isDirty()) void sendPending(true);
  };
  window.addEventListener('pagehide', flushOnLeave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushOnLeave();
  });
  // Another tab of the same person changed the prefs: adopt them unless this
  // tab has unsaved changes of its own (those win and are sent shortly).
  window.addEventListener('storage', (event) => {
    if (event.key !== PREFS_CACHE_KEY || isDirty()) return;
    const next = event.newValue ? normalizePrefs(safeParse(event.newValue)) : EMPTY_PREFS;
    state = next;
    if (syncEnabled) savedState = next;
    emit();
  });
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
