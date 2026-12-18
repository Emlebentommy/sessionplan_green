import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { setCsrfToken } from '@/lib/api/client';
import {
  flushPrefs,
  getPrefs,
  hasPendingPrefs,
  hydratePrefs,
  mergePrefs,
  normalizePrefs,
  PREFS_CACHE_KEY,
  PREFS_SAVE_DEBOUNCE_MS,
  resetPrefs,
  setPrefs,
  useUserPrefs,
} from '@/lib/userPrefsStore';
import type { UserPrefs } from '@/lib/api/types';
import { createFakeApi, type FakeApi } from './fake-api';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

let api: FakeApi;

const prefPuts = () => api.requestsTo('PUT', '/me/prefs');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  api = createFakeApi({ users: [{ name: 'Alex' }] });
  api.install();
  setCsrfToken(api.loginAs(1));
  resetPrefs();
});

afterEach(() => {
  resetPrefs();
  setCsrfToken(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('merging', () => {
  it('deep-merges nested objects and removes fields set to undefined', () => {
    const base: UserPrefs = { v: 1, locale: 'de', planner: { playModeSounds: true, showFullPreviewText: false } };
    expect(mergePrefs(base, { planner: { playModeSounds: false }, design: { theme: 'dark' } })).toEqual({
      v: 1,
      locale: 'de',
      planner: { playModeSounds: false, showFullPreviewText: false },
      design: { theme: 'dark' },
    });
    expect(mergePrefs(base, { locale: undefined, planner: { showFullPreviewText: undefined } })).toEqual({
      v: 1,
      planner: { playModeSounds: true },
    });
  });

  it('keeps the identity of untouched branches and of the whole object when nothing changes', () => {
    const base: UserPrefs = { v: 1, planner: { playModeSounds: true }, design: { theme: 'light' } };
    const next = mergePrefs(base, { design: { theme: 'dark' } });
    expect(next.planner).toBe(base.planner);
    expect(next.design).not.toBe(base.design);
    expect(mergePrefs(base, { planner: { playModeSounds: true } })).toBe(base);
  });

  it('normalizes stored JSON: drops invalid known values, keeps unknown fields', () => {
    expect(normalizePrefs({ v: 7, locale: 'fr', design: { theme: 'sepia', accentColor: '#12ab34', radius: 'lg' }, future: { x: 1 } }))
      .toEqual({ v: 1, design: { accentColor: '#12ab34', radius: 'lg' }, future: { x: 1 } });
    expect(normalizePrefs(null)).toEqual({ v: 1 });
    expect(normalizePrefs({ design: { accentColor: null } })).toEqual({ v: 1, design: { accentColor: null } });
  });

  it('keeps the font choices archivo, ptsans and system and drops unknown fonts', () => {
    for (const fontFamily of ['archivo', 'ptsans', 'system']) {
      expect(normalizePrefs({ design: { fontFamily } })).toEqual({ v: 1, design: { fontFamily } });
    }
    expect(normalizePrefs({ design: { fontFamily: 'comic-sans', radius: 'sm' } })).toEqual({ v: 1, design: { radius: 'sm' } });
  });
});

describe('without login', () => {
  it('keeps changes on this device only', async () => {
    hydratePrefs(null);
    setPrefs({ locale: 'en' });
    await vi.advanceTimersByTimeAsync(PREFS_SAVE_DEBOUNCE_MS * 2);

    expect(getPrefs().locale).toBe('en');
    expect(JSON.parse(localStorage.getItem(PREFS_CACHE_KEY)!)).toEqual({ v: 1, locale: 'en' });
    expect(prefPuts()).toHaveLength(0);
    expect(hasPendingPrefs()).toBe(false);
  });

  it('falls back to the device cache when hydrated without a login', () => {
    localStorage.setItem(PREFS_CACHE_KEY, JSON.stringify({ v: 1, design: { theme: 'dark' } }));
    hydratePrefs(null);
    expect(getPrefs()).toEqual({ v: 1, design: { theme: 'dark' } });
  });
});

describe('with login', () => {
  beforeEach(() => hydratePrefs({ v: 1, locale: 'de' }));

  it('sends the whole object once after a quiet period', async () => {
    setPrefs({ planner: { playModeSounds: true } });
    await vi.advanceTimersByTimeAsync(PREFS_SAVE_DEBOUNCE_MS - 100);
    setPrefs({ design: { theme: 'dark' } });
    await vi.advanceTimersByTimeAsync(PREFS_SAVE_DEBOUNCE_MS - 100);
    expect(prefPuts()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(100);
    expect(prefPuts()).toHaveLength(1);
    expect(prefPuts()[0].body).toEqual({ v: 1, locale: 'de', planner: { playModeSounds: true }, design: { theme: 'dark' } });
    expect(prefPuts()[0].headers.get('X-CSRF-Token')).toBe(api.csrfToken);
    expect(api.users.get(1)!.prefs).toEqual(prefPuts()[0].body);
    expect(hasPendingPrefs()).toBe(false);
  });

  it('does not send anything for a change that changes nothing', async () => {
    setPrefs({ locale: 'de' });
    await vi.advanceTimersByTimeAsync(PREFS_SAVE_DEBOUNCE_MS * 2);
    expect(prefPuts()).toHaveLength(0);
  });

  it('sends pending changes with keepalive when the tab is hidden', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    setPrefs({ locale: 'en' });
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    visibility.mockRestore();
    await vi.advanceTimersByTimeAsync(0);

    expect(prefPuts()).toHaveLength(1);
    expect(fetchSpy.mock.calls[0][1]).toMatchObject({ method: 'PUT', keepalive: true });
    await vi.advanceTimersByTimeAsync(PREFS_SAVE_DEBOUNCE_MS * 2);
    expect(prefPuts()).toHaveLength(1);
  });

  it('flushPrefs sends right away', async () => {
    setPrefs({ locale: 'en' });
    await flushPrefs();
    expect(prefPuts()).toHaveLength(1);
    expect(hasPendingPrefs()).toBe(false);
  });

  it('retries failed saves with backoff and stops on a permanent rejection', async () => {
    api.fail({ method: 'PUT', path: '/me/prefs', status: 500, times: 2 });
    setPrefs({ locale: 'en' });
    await vi.advanceTimersByTimeAsync(PREFS_SAVE_DEBOUNCE_MS);
    expect(prefPuts()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(prefPuts()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(prefPuts()).toHaveLength(3);
    expect(api.users.get(1)!.prefs).toEqual({ v: 1, locale: 'en' });
    expect(hasPendingPrefs()).toBe(false);

    api.fail({ method: 'PUT', path: '/me/prefs', status: 413 });
    setPrefs({ locale: 'de' });
    await vi.advanceTimersByTimeAsync(PREFS_SAVE_DEBOUNCE_MS + 60_000);
    expect(prefPuts()).toHaveLength(4);
    expect(getPrefs().locale).toBe('de');
  });

  it('forgets everything on reset (logout)', async () => {
    setPrefs({ design: { theme: 'dark' } });
    resetPrefs();
    await vi.advanceTimersByTimeAsync(PREFS_SAVE_DEBOUNCE_MS * 2);
    expect(getPrefs()).toEqual({ v: 1 });
    expect(localStorage.getItem(PREFS_CACHE_KEY)).toBeNull();
    expect(prefPuts()).toHaveLength(0);
  });
});

describe('useUserPrefs', () => {
  it('re-renders with the selected slice', () => {
    hydratePrefs({ v: 1, planner: { playModeSounds: false } });
    const { result, unmount } = renderHook(() => useUserPrefs((prefs) => prefs.planner?.playModeSounds ?? false));
    expect(result.current).toBe(false);
    act(() => setPrefs({ planner: { playModeSounds: true } }));
    expect(result.current).toBe(true);
    unmount();
  });
});
