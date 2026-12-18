/**
 * LibraryContext — the logged-in person's block templates and session
 * templates, stored on the server (`/api/me/library`, see `src/lib/libraryApi.ts`).
 *
 * - Loads once per login; a library that was never saved is seeded with the
 *   built-in entries in the current language and stored. A library with
 *   built-in entries of an older version is migrated once and stored
 *   (`migrateDefaults` in `src/lib/libraryApi.ts`).
 * - Changes are optimistic: the lists update at once, then each change runs
 *   as read-modify-write (GET, apply, PUT) in a queue, so changes from other
 *   tabs or devices are not overwritten. A failed change is rolled back and
 *   the returned promise rejects with the error; callers tell the person
 *   (`libraryErrorMessage` from `src/lib/libraryApi.ts` names a full library).
 * - `refresh*` re-read the server state (e.g. when a sidebar section opens).
 *
 * Mount the provider in the logged-in area (`src/App.tsx`). Without a
 * provider, or without a logged-in person, `useLibrary()` returns empty lists
 * and no-op actions instead of throwing (public pages, tests).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import i18next from 'i18next';
import { toast } from 'sonner';
import { ApiError } from '@/lib/api/client';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { DEFAULT_LOCALE, isLocale } from '@/lib/i18n';
import {
  appendEntries,
  countAdded,
  EMPTY_LIBRARY,
  fetchLibrary,
  loadDefaultLibrary,
  mergeLibraries,
  migrateDefaults,
  needsDefaultsMigration,
  removeEntry,
  renameEntry,
  restoreEntry,
  storeLibrary,
  takeOut,
  type BlockTemplate,
  type DeletedEntry,
  type LibraryDocument,
  type WorkshopTemplate,
} from '@/lib/libraryApi';
import { generateId, type WorkshopData, type WorkshopItem } from '@/types/workshop';
import { stripAttachmentValues, stripItemAttachments } from '@/lib/plan-fields';
import { templateWithoutAccounts } from '@/lib/personAccounts';

export type LibraryStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface LibraryContextValue {
  blocks: BlockTemplate[];
  templates: WorkshopTemplate[];
  isLoadingBlocks: boolean;
  isLoadingTemplates: boolean;
  /** True while either list is loading. */
  isLoading: boolean;
  /** `error` when the first load failed (lists are empty then; `refreshAll` retries). */
  status: LibraryStatus;
  refreshBlocks(): Promise<void>;
  refreshTemplates(): Promise<void>;
  refreshAll(): Promise<void>;
  /** Saves a copy of the item (new IDs) as block template. */
  saveBlock(name: string, item: WorkshopItem): Promise<void>;
  deleteBlock(id: string): Promise<DeletedEntry<BlockTemplate> | null>;
  restoreBlock(deleted: DeletedEntry<BlockTemplate>): Promise<void>;
  renameBlock(id: string, name: string): Promise<void>;
  saveTemplate(name: string, data: WorkshopData): Promise<void>;
  deleteTemplate(id: string): Promise<DeletedEntry<WorkshopTemplate> | null>;
  restoreTemplate(deleted: DeletedEntry<WorkshopTemplate>): Promise<void>;
  renameTemplate(id: string, name: string): Promise<void>;
  /** Adds the entries whose IDs are new; resolves with how many were added. */
  importEntries(entries: Pick<LibraryDocument, 'blocks' | 'templates'>): Promise<number>;
  /** Replaces the whole library with the built-in entries of the current language. */
  resetToDefaults(): Promise<void>;
}

const noop = async () => {};

/** Used outside a provider and while nobody is logged in. */
const EMPTY_VALUE: LibraryContextValue = {
  blocks: [],
  templates: [],
  isLoadingBlocks: false,
  isLoadingTemplates: false,
  isLoading: false,
  status: 'idle',
  refreshBlocks: noop,
  refreshTemplates: noop,
  refreshAll: noop,
  saveBlock: noop,
  deleteBlock: async () => null,
  restoreBlock: noop,
  renameBlock: noop,
  saveTemplate: noop,
  deleteTemplate: async () => null,
  restoreTemplate: noop,
  renameTemplate: noop,
  importEntries: async () => 0,
  resetToDefaults: noop,
};

const LibraryContext = createContext<LibraryContextValue | null>(null);

type Apply = (library: LibraryDocument) => LibraryDocument;

const currentLocale = () => (isLocale(i18next.language) ? i18next.language : DEFAULT_LOCALE);

const isUnauthenticated = (error: unknown) => error instanceof ApiError && error.status === 401;

/**
 * The library as stored now; seeded when the person never saved one, and with
 * current built-in entries when it holds older ones. `seeded` marks such a
 * result that still needs to be stored. A failed migration is tried again on
 * the next read.
 */
const readOrSeed = async (): Promise<{ library: LibraryDocument; seeded: boolean }> => {
  const { library } = await fetchLibrary();
  if (!library) return { library: await loadDefaultLibrary(currentLocale()), seeded: true };
  if (!needsDefaultsMigration(library)) return { library, seeded: false };
  try {
    return { library: await migrateDefaults(library, currentLocale()), seeded: true };
  } catch {
    return { library, seeded: false };
  }
};

export function LibraryProvider({ children }: { children: ReactNode }) {
  const userId = useOptionalAuth()?.user?.id ?? null;
  const [view, setView] = useState<LibraryDocument>(EMPTY_LIBRARY);
  const [status, setStatus] = useState<LibraryStatus>(userId === null ? 'idle' : 'loading');

  const confirmedRef = useRef<LibraryDocument>(EMPTY_LIBRARY);
  const pendingRef = useRef<Array<{ apply: Apply }>>([]);
  const viewRef = useRef<LibraryDocument>(EMPTY_LIBRARY);
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  /** Bumped on every completed write and on login changes; stale reads are dropped. */
  const writeSeqRef = useRef(0);
  const generationRef = useRef(0);
  const refreshRef = useRef<Promise<void> | null>(null);

  const recompute = useCallback(() => {
    const next = pendingRef.current.reduce((library, change) => change.apply(library), confirmedRef.current);
    viewRef.current = next;
    setView(next);
  }, []);

  /** Optimistic change, then read-modify-write in the queue. Resolves with the stored state before/after. */
  const mutate = useCallback((apply: Apply): Promise<{ before: LibraryDocument; after: LibraryDocument }> => {
    const generation = generationRef.current;
    const change = { apply };
    pendingRef.current.push(change);
    recompute();

    const run = async () => {
      try {
        const { library: before, seeded } = await readOrSeed();
        const after = apply(before);
        if (after !== before || seeded) await storeLibrary(after);
        if (generation === generationRef.current) {
          confirmedRef.current = after;
          writeSeqRef.current += 1;
        }
        return { before, after };
      } finally {
        pendingRef.current = pendingRef.current.filter((entry) => entry !== change);
        if (generation === generationRef.current) recompute();
      }
    };
    const result = queueRef.current.then(run, run);
    queueRef.current = result.catch(() => undefined);
    return result;
  }, [recompute]);

  const refresh = useCallback((): Promise<void> => {
    if (userId === null) return Promise.resolve();
    if (refreshRef.current) return refreshRef.current;
    const generation = generationRef.current;
    const seq = writeSeqRef.current;
    const request = fetchLibrary()
      .then(({ library }) => {
        // A write finished meanwhile (its result is newer) or nothing stored yet: keep the current state.
        if (generation !== generationRef.current || seq !== writeSeqRef.current || !library) return;
        confirmedRef.current = library;
        recompute();
        setStatus('ready');
      })
      .catch(() => {
        // Keep showing the last known lists; the next refresh tries again.
      })
      .finally(() => {
        refreshRef.current = null;
      });
    refreshRef.current = request;
    return request;
  }, [userId, recompute]);

  /** First load of a login (seeds and stores the defaults when nothing is stored yet). */
  const loadInitial = useCallback(async () => {
    const generation = generationRef.current;
    setStatus('loading');
    try {
      const { library, seeded } = await readOrSeed();
      if (generation !== generationRef.current) return;
      confirmedRef.current = library;
      recompute();
      setStatus('ready');
      // Store the seed through the queue, so a change made meanwhile builds on it.
      if (seeded) mutate((current) => current).catch(() => undefined);
    } catch (error) {
      if (generation !== generationRef.current) return;
      setStatus('error');
      if (!isUnauthenticated(error)) toast.error(i18next.t('account:library.loadFailed'));
    }
  }, [recompute, mutate]);

  useEffect(() => {
    generationRef.current += 1;
    confirmedRef.current = EMPTY_LIBRARY;
    pendingRef.current = [];
    refreshRef.current = null;
    recompute();
    if (userId === null) setStatus('idle');
    else void loadInitial();
    return () => {
      generationRef.current += 1;
    };
  }, [userId, recompute, loadInitial]);

  /** Re-reads the library; after a failed first load it starts that load again. */
  const refreshAll = useCallback(() => (status === 'error' ? loadInitial() : refresh()), [status, loadInitial, refresh]);

  // Files belong to their session: library entries keep the fields' other values only.
  const saveBlock = useCallback(async (name: string, item: WorkshopItem) => {
    const entry: BlockTemplate = {
      id: generateId(),
      name,
      createdAt: new Date().toISOString(),
      item: { ...stripItemAttachments(item), id: generateId() },
    };
    await mutate((library) => appendEntries(library, 'blocks', [entry]));
  }, [mutate]);

  // Templates link no one else's account: other accounts' unassigned persons go, assigned ones lose the link.
  const saveTemplate = useCallback(async (name: string, data: WorkshopData) => {
    const entry: WorkshopTemplate = {
      id: generateId(), name, createdAt: new Date().toISOString(), data: templateWithoutAccounts(stripAttachmentValues(data), userId),
    };
    await mutate((library) => appendEntries(library, 'templates', [entry]));
  }, [mutate, userId]);

  const deleteBlock = useCallback(async (id: string) => {
    const removed = takeOut(viewRef.current.blocks, id);
    if (!removed) return null;
    await mutate((library) => removeEntry(library, 'blocks', id));
    return removed.deleted;
  }, [mutate]);

  const deleteTemplate = useCallback(async (id: string) => {
    const removed = takeOut(viewRef.current.templates, id);
    if (!removed) return null;
    await mutate((library) => removeEntry(library, 'templates', id));
    return removed.deleted;
  }, [mutate]);

  const restoreBlock = useCallback(async (deleted: DeletedEntry<BlockTemplate>) => {
    await mutate((library) => restoreEntry(library, 'blocks', deleted));
  }, [mutate]);

  const restoreTemplate = useCallback(async (deleted: DeletedEntry<WorkshopTemplate>) => {
    await mutate((library) => restoreEntry(library, 'templates', deleted));
  }, [mutate]);

  const renameBlock = useCallback(async (id: string, name: string) => {
    await mutate((library) => renameEntry(library, 'blocks', id, name));
  }, [mutate]);

  const renameTemplate = useCallback(async (id: string, name: string) => {
    await mutate((library) => renameEntry(library, 'templates', id, name));
  }, [mutate]);

  const importEntries = useCallback(async (entries: Pick<LibraryDocument, 'blocks' | 'templates'>) => {
    const { before, after } = await mutate((library) => mergeLibraries(library, entries));
    return countAdded(before, after);
  }, [mutate]);

  const resetToDefaults = useCallback(async () => {
    const defaults = await loadDefaultLibrary(currentLocale());
    await mutate(() => defaults);
  }, [mutate]);

  const isLoading = status === 'loading';
  const value = useMemo<LibraryContextValue>(() => (userId === null ? EMPTY_VALUE : {
    blocks: view.blocks,
    templates: view.templates,
    isLoadingBlocks: isLoading,
    isLoadingTemplates: isLoading,
    isLoading,
    status,
    refreshBlocks: refresh,
    refreshTemplates: refresh,
    refreshAll,
    saveBlock,
    deleteBlock,
    restoreBlock,
    renameBlock,
    saveTemplate,
    deleteTemplate,
    restoreTemplate,
    renameTemplate,
    importEntries,
    resetToDefaults,
  }), [
    userId, view, isLoading, status, refresh, refreshAll, saveBlock, deleteBlock, restoreBlock, renameBlock,
    saveTemplate, deleteTemplate, restoreTemplate, renameTemplate, importEntries, resetToDefaults,
  ]);

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

/**
 * Library lists and actions. Outside a LibraryProvider (or logged out) the
 * lists are empty and the actions do nothing.
 */
export function useLibrary(): LibraryContextValue {
  return useContext(LibraryContext) ?? EMPTY_VALUE;
}
