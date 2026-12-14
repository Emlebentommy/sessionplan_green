/**
 * Shared test helpers: storage reset, fetch stubbing, location hashing,
 * provider wrapper, and WorkshopData fixture builders. API fixtures and the
 * in-memory API live in `./fake-api.ts`.
 */
import { vi } from 'vitest';
import { ReactNode } from 'react';
import { render, RenderOptions } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { AuthProvider } from '@/contexts/AuthContext';
import type { AuthState } from '@/lib/api/types';
import {
  WorkshopData,
  WorkshopItem,
  createEmptyWorkshop,
  generateId,
} from '@/types/workshop';

// ── Storage reset ──────────────────────────────────────────────────────────────

export const clearAllStorage = (): void => {
  if (typeof localStorage !== 'undefined') localStorage.clear();
  if (typeof sessionStorage !== 'undefined') sessionStorage.clear();
};

// ── History / location helpers ────────────────────────────────────────────────

export const setHash = (hash: string): void => {
  if (hash.startsWith('#')) {
    window.history.replaceState(null, '', `${window.location.pathname}${hash}`);
  } else {
    window.history.replaceState(null, '', `${window.location.pathname}#${hash}`);
  }
};

export const setSearch = (search: string): void => {
  const q = search.startsWith('?') ? search : `?${search}`;
  window.history.replaceState(null, '', `${window.location.pathname}${q}`);
};

// ── Clipboard mock ────────────────────────────────────────────────────────────

export const installClipboardMock = (impl?: (text: string) => Promise<void>) => {
  const writeText = vi.fn(impl ?? (async () => {}));
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return writeText;
};

// ── Fetch mock ────────────────────────────────────────────────────────────────

export interface FetchMockOptions {
  body?: unknown;
  status?: number;
  contentType?: string;
}

export const mockFetchResponse = (opts: FetchMockOptions = {}): ReturnType<typeof vi.fn> => {
  const status = opts.status ?? 200;
  const contentType = opts.contentType ?? 'application/json';
  const body = opts.body !== undefined ? JSON.stringify(opts.body) : '';
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => body,
    json: async () => JSON.parse(body),
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

// ── WorkshopData fixtures ─────────────────────────────────────────────────────

export const makeBlock = (overrides: Partial<WorkshopItem> = {}): WorkshopItem => ({
  id: generateId(),
  type: 'block',
  blockTypeId: null,
  title: 'Test Block',
  duration: 15,
  notes: '',
  material: '',
  ...overrides,
});

export const makeGroup = (children: WorkshopItem[] = [], overrides: Partial<WorkshopItem> = {}): WorkshopItem => ({
  id: generateId(),
  type: 'group',
  blockTypeId: null,
  title: 'Test Group',
  duration: children.reduce((s, c) => s + c.duration, 0),
  notes: '',
  material: '',
  children,
  durationLocked: false,
  ...overrides,
});

export const makeBreakout = (children: WorkshopItem[] = [], overrides: Partial<WorkshopItem> = {}): WorkshopItem => ({
  id: generateId(),
  type: 'breakout',
  blockTypeId: null,
  title: 'Test Breakout',
  duration: 30,
  notes: '',
  material: '',
  children,
  parallel: true,
  lanes: 2,
  sameInAllBreakouts: false,
  ...overrides,
});

export const makeWorkshop = (overrides: Partial<WorkshopData> = {}): WorkshopData => {
  const base = createEmptyWorkshop();
  return {
    ...base,
    ...overrides,
    workshop: { ...base.workshop, ...(overrides.workshop ?? {}) },
    blockTypes: overrides.blockTypes ?? base.blockTypes,
    persons: overrides.persons ?? base.persons,
    items: overrides.items ?? base.items,
  };
};

// ── Router / provider wrapper for integration tests ──────────────────────────

export interface WrapperOptions extends Omit<RenderOptions, 'wrapper'> {
  initialEntries?: string[];
  path?: string;
  withLibrary?: boolean;
  /**
   * Wrap in an AuthProvider that starts from this state (no start-up
   * request), e.g. `fakeApi.authState()` after `fakeApi.loginAs(id)`.
   */
  auth?: AuthState;
}

/** Renders `ui` inside a MemoryRouter plus Helmet, optional LibraryProvider and optional AuthProvider. */
export const renderWithProviders = (
  ui: ReactNode,
  { initialEntries, path, withLibrary = true, auth, ...options }: WrapperOptions = {}
) => {
  const entry = path ?? initialEntries?.[0] ?? '/';
  const router = initialEntries ?? [entry];

  const Wrapper = ({ children }: { children: ReactNode }) => {
    const routed = <MemoryRouter initialEntries={router}>{children}</MemoryRouter>;
    const withLib = withLibrary ? <LibraryProvider>{routed}</LibraryProvider> : routed;
    return (
      <HelmetProvider>
        {auth ? <AuthProvider initialState={auth}>{withLib}</AuthProvider> : withLib}
      </HelmetProvider>
    );
  };

  return render(ui, { wrapper: Wrapper, ...options });
};
