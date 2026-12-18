import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider, useLibrary } from '@/contexts/LibraryContext';
import { setCsrfToken } from '@/lib/api/client';
import type { LibraryDocument } from '@/lib/libraryApi';
import { resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi } from './fake-api';
import { makeBlock, makeWorkshop } from './test-helpers';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const DEFAULT_DE = JSON.parse(readFileSync('public/data/defaultLibrary.json', 'utf8'));

const storedLibrary = (overrides: Partial<LibraryDocument> = {}): LibraryDocument => ({
  v: 1,
  seededLocale: 'de',
  blocks: [
    { id: 'b1', name: 'Begrüßung', createdAt: '2026-01-01T00:00:00Z', item: makeBlock({ id: 'i1', title: 'Begrüßung' }) },
    { id: 'b2', name: 'Pause', createdAt: '2026-01-01T00:00:00Z', item: makeBlock({ id: 'i2', title: 'Pause' }) },
  ],
  templates: [{ id: 't1', name: 'Retro', createdAt: '2026-01-01T00:00:00Z', data: makeWorkshop() }],
  ...overrides,
});

/** The fake API for `/api/…` plus the built-in library files. */
const setup = (library: LibraryDocument | null, prepare?: (api: FakeApi) => void) => {
  const api = createFakeApi({ users: [{ name: 'Alex', library: library as unknown as Record<string, unknown> | null }] });
  api.loginAs(1);
  prepare?.(api);
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/data/defaultLibrary')) {
      return Promise.resolve(new Response(readFileSync(`public${url}`, 'utf8'), { status: 200 }));
    }
    return api.fetch(input, init);
  });
  vi.stubGlobal('fetch', fetchMock);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AuthProvider initialState={api.authState()}>
      <LibraryProvider>{children}</LibraryProvider>
    </AuthProvider>
  );
  const hook = renderHook(() => useLibrary(), { wrapper });
  return { api, fetchMock, hook };
};

const libraryOf = (api: FakeApi) => api.users.get(1)!.library as unknown as LibraryDocument;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('LibraryProvider', () => {
  it('loads the stored library once per login', async () => {
    const { api, hook } = setup(storedLibrary());
    expect(hook.result.current.isLoading).toBe(true);
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));
    expect(hook.result.current.blocks.map((b) => b.id)).toEqual(['b1', 'b2']);
    expect(hook.result.current.templates.map((t) => t.id)).toEqual(['t1']);
    expect(api.requestsTo('GET', '/me/library')).toHaveLength(1);
    expect(api.requestsTo('PUT', '/me/library')).toHaveLength(0);
  });

  it('seeds the built-in library in the current language and stores it', async () => {
    const { api, hook } = setup(null);
    await waitFor(() => expect(api.requestsTo('PUT', '/me/library')).toHaveLength(1));
    expect(hook.result.current.blocks.map((b) => b.id)).toEqual(DEFAULT_DE.blocks.map((b: { id: string }) => b.id));
    const stored = libraryOf(api);
    expect(stored.seededLocale).toBe('de');
    expect(stored.blocks).toHaveLength(DEFAULT_DE.blocks.length);
    expect(stored.templates).toHaveLength(DEFAULT_DE.templates.length);
    expect(stored.blocks.every((b) => typeof b.createdAt === 'string' && b.createdAt !== '')).toBe(true);
  });

  it('replaces unchanged built-in entries of an older library once, keeping own entries', async () => {
    const legacy = JSON.parse(readFileSync('public/data/defaultLibrary.v1.json', 'utf8'));
    const own = storedLibrary().blocks[0];
    const old: LibraryDocument = {
      v: 1,
      seededLocale: 'de',
      blocks: [...legacy.blocks.map((b: object) => ({ ...b, createdAt: '2026-01-01T00:00:00Z' })), own],
      templates: legacy.templates.map((t: object) => ({ ...t, createdAt: '2026-01-01T00:00:00Z' })),
    };
    const { api, hook } = setup(old);

    await waitFor(() => expect(api.requestsTo('PUT', '/me/library')).toHaveLength(1));
    const stored = libraryOf(api);
    expect(stored.defaultsVersion).toBe(3);
    expect(stored.blocks.map((b) => b.id)).toEqual([...DEFAULT_DE.blocks.map((b: { id: string }) => b.id), own.id]);
    expect(stored.templates.map((t) => t.id)).toEqual(DEFAULT_DE.templates.map((t: { id: string }) => t.id));
    expect(hook.result.current.blocks.map((b) => b.id)).toEqual(stored.blocks.map((b) => b.id));

    // Once migrated, a reload neither migrates nor stores again.
    await act(() => hook.result.current.refreshAll());
    expect(api.requestsTo('PUT', '/me/library')).toHaveLength(1);
  });

  it('replaces unchanged built-in entries of version 2 (with material) and upgrades own blocks with material on load', async () => {
    const v2 = JSON.parse(readFileSync('public/data/defaultLibrary.v2.json', 'utf8'));
    const own = { id: 'own', name: 'Abstimmung', createdAt: '2026-01-01T00:00:00Z', item: { ...makeBlock({ id: 'o1', title: 'Abstimmung' }), material: 'Stimmkarten und Urne' } };
    const old: LibraryDocument = {
      v: 1,
      seededLocale: 'de',
      defaultsVersion: 2,
      blocks: [...v2.blocks.map((b: object) => ({ ...b, createdAt: '2026-01-01T00:00:00Z' })), own as never],
      templates: v2.templates.map((t: object) => ({ ...t, createdAt: '2026-01-01T00:00:00Z' })),
    };
    const { api, hook } = setup(old);
    await waitFor(() => expect(api.requestsTo('PUT', '/me/library')).toHaveLength(1));
    const stored = libraryOf(api);
    expect(stored.defaultsVersion).toBe(3);
    expect(stored.blocks.map((b) => b.id)).toEqual([...DEFAULT_DE.blocks.map((b: { id: string }) => b.id), 'own']);
    expect(stored.templates.map((t) => t.id)).toEqual(DEFAULT_DE.templates.map((t: { id: string }) => t.id));
    // The own block keeps its material, now as a value of the field „Material“, and is stored that way.
    const kept = stored.blocks.find((b) => b.id === 'own')!;
    expect(kept.item).not.toHaveProperty('material');
    expect(kept.item.fieldValues).toEqual({ 'material-field': 'Stimmkarten und Urne' });
    expect(JSON.stringify(stored)).not.toContain('"material"');
    expect(hook.result.current.blocks.find((b) => b.id === 'own')!.item.fieldValues).toEqual({ 'material-field': 'Stimmkarten und Urne' });
  });

  it('keeps an older library usable, unmigrated and unsaved, when the built-in files cannot be loaded', async () => {
    const legacy = JSON.parse(readFileSync('public/data/defaultLibrary.v1.json', 'utf8'));
    const old: LibraryDocument = { v: 1, seededLocale: 'de', blocks: legacy.blocks, templates: [] };
    const { api, hook, fetchMock } = setup(old);
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('/data/') ? Promise.resolve(new Response('', { status: 503 })) : api.fetch(input, init));

    await waitFor(() => expect(hook.result.current.status).toBe('ready'));
    expect(hook.result.current.blocks.map((b) => b.id)).toEqual(legacy.blocks.map((b: { id: string }) => b.id));
    expect(api.requestsTo('PUT', '/me/library')).toHaveLength(0);
  });

  it('saves a block optimistically with fresh IDs', async () => {
    const { api, hook } = setup(storedLibrary());
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));

    const item = makeBlock({ id: 'source', title: 'Check-out' });
    let saving: Promise<void>;
    act(() => {
      saving = hook.result.current.saveBlock('Check-out', item);
    });
    expect(hook.result.current.blocks.map((b) => b.name)).toEqual(['Begrüßung', 'Pause', 'Check-out']);
    await act(() => saving!);

    const saved = libraryOf(api).blocks.at(-1)!;
    expect(saved.name).toBe('Check-out');
    expect(saved.item.title).toBe('Check-out');
    expect(saved.item.id).not.toBe('source');
    expect(api.requestsTo('PUT', '/me/library').at(-1)!.headers.get('X-CSRF-Token')).toBe(api.csrfToken);
  });

  it('stores blocks and templates without files, which belong to their session', async () => {
    const { api, hook } = setup(storedLibrary());
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));
    const pdf = { attachmentId: 'a1B2c3D4e5F6g7H8', name: 'A1.pdf', size: 1, mime: 'application/pdf' };
    const fields = [
      { id: 'f-text', name: 'Ansprechperson', type: 'longtext' as const },
      { id: 'f-file', name: 'Anhänge', type: 'file' as const },
    ];
    const block = makeBlock({ title: 'Antrag', fieldValues: { 'f-text': 'Alex', 'f-file': [pdf] } });

    await act(() => hook.result.current.saveBlock('Antrag', block));
    await act(() => hook.result.current.saveTemplate('Parteitag', makeWorkshop({ fields, items: [block] })));

    const stored = libraryOf(api);
    expect(stored.blocks.at(-1)!.item.fieldValues).toEqual({ 'f-text': 'Alex' });
    const template = stored.templates.at(-1)!.data;
    expect(template.fields).toEqual(fields);
    expect(template.items[0].fieldValues).toEqual({ 'f-text': 'Alex' });
  });

  it('a template carries the session settings „Breite Ansicht“ and the notes width', async () => {
    const { api, hook } = setup(storedLibrary());
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));
    await act(() => hook.result.current.saveTemplate('Breit', makeWorkshop({
      layout: { wide: true },
      builtinFields: { notes: { width: 'half' } },
    })));
    const template = libraryOf(api).templates.at(-1)!.data;
    expect(template.layout).toEqual({ wide: true });
    expect(template.builtinFields).toEqual({ notes: { width: 'half' } });
    expect(hook.result.current.templates.at(-1)!.data.layout).toEqual({ wide: true });
  });

  it('reads before writing, so changes from another device are kept', async () => {
    const { api, hook } = setup(storedLibrary());
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));

    // Another device adds a template meanwhile.
    const other = storedLibrary();
    other.templates.push({ id: 't2', name: 'Kickoff', createdAt: '2026-02-01T00:00:00Z', data: makeWorkshop() });
    api.users.get(1)!.library = other as unknown as Record<string, unknown>;

    await act(() => hook.result.current.saveTemplate('Workshop', makeWorkshop()));

    expect(libraryOf(api).templates.map((t) => t.name)).toEqual(['Retro', 'Kickoff', 'Workshop']);
    expect(hook.result.current.templates.map((t) => t.name)).toEqual(['Retro', 'Kickoff', 'Workshop']);
  });

  it('rolls a failed change back and rejects with the error', async () => {
    const { api, hook } = setup(storedLibrary());
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));
    api.fail({ method: 'PUT', path: '/me/library', status: 413 });

    let failure: unknown;
    await act(async () => {
      await hook.result.current.saveBlock('Zu groß', makeBlock()).catch((error) => {
        failure = error;
      });
    });

    expect(failure).toMatchObject({ status: 413 });
    expect(hook.result.current.blocks.map((b) => b.name)).toEqual(['Begrüßung', 'Pause']);
    expect(libraryOf(api).blocks).toHaveLength(2);
  });

  it('deletes and restores an entry at its old position', async () => {
    const { api, hook } = setup(storedLibrary());
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));

    let deleted: Awaited<ReturnType<typeof hook.result.current.deleteBlock>> = null;
    await act(async () => {
      deleted = await hook.result.current.deleteBlock('b1');
    });
    expect(deleted).toMatchObject({ entry: { id: 'b1' }, index: 0 });
    expect(libraryOf(api).blocks.map((b) => b.id)).toEqual(['b2']);

    await act(() => hook.result.current.restoreBlock(deleted!));
    expect(libraryOf(api).blocks.map((b) => b.id)).toEqual(['b1', 'b2']);
    expect(hook.result.current.blocks.map((b) => b.id)).toEqual(['b1', 'b2']);

    await act(async () => {
      expect(await hook.result.current.deleteBlock('unknown')).toBeNull();
    });
  });

  it('renames entries and imports only new IDs', async () => {
    const { api, hook } = setup(storedLibrary());
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));

    await act(() => hook.result.current.renameTemplate('t1', 'Sprint-Retro'));
    expect(libraryOf(api).templates[0].name).toBe('Sprint-Retro');

    let added = 0;
    await act(async () => {
      added = await hook.result.current.importEntries({
        blocks: [storedLibrary().blocks[0], { id: 'b9', name: 'Neu', createdAt: '2026-03-01T00:00:00Z', item: makeBlock() }],
        templates: [],
      });
    });
    expect(added).toBe(1);
    expect(libraryOf(api).blocks.map((b) => b.id)).toEqual(['b1', 'b2', 'b9']);
  });

  it('resets to the built-in library', async () => {
    const { api, hook } = setup(storedLibrary());
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));
    await act(() => hook.result.current.resetToDefaults());
    expect(libraryOf(api).blocks.map((b) => b.id)).toEqual(DEFAULT_DE.blocks.map((b: { id: string }) => b.id));
  });

  it('refreshes from the server', async () => {
    const { api, hook } = setup(storedLibrary());
    await waitFor(() => expect(hook.result.current.status).toBe('ready'));
    api.users.get(1)!.library = storedLibrary({ blocks: [] }) as unknown as Record<string, unknown>;
    await act(() => hook.result.current.refreshBlocks());
    expect(hook.result.current.blocks).toEqual([]);
  });

  it('reports a failed first load and retries with refreshAll', async () => {
    const { hook } = setup(storedLibrary(), (api) => api.fail({ method: 'GET', path: '/me/library', status: 500 }));
    await waitFor(() => expect(hook.result.current.status).toBe('error'));
    expect(hook.result.current.blocks).toEqual([]);

    await act(() => hook.result.current.refreshAll());
    expect(hook.result.current.status).toBe('ready');
    expect(hook.result.current.blocks).toHaveLength(2);
  });
});

describe('useLibrary without a logged-in person', () => {
  it('returns empty lists and no-op actions outside a provider', async () => {
    const { result } = renderHook(() => useLibrary());
    expect(result.current.blocks).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    await expect(result.current.saveBlock('x', makeBlock())).resolves.toBeUndefined();
    await expect(result.current.deleteTemplate('x')).resolves.toBeNull();
  });

  it('does not touch the network when nobody is logged in', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const api = createFakeApi();
    const { result } = renderHook(() => useLibrary(), {
      wrapper: ({ children }) => (
        <AuthProvider initialState={api.authState()}>
          <LibraryProvider>{children}</LibraryProvider>
        </AuthProvider>
      ),
    });
    expect(result.current.status).toBe('idle');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
