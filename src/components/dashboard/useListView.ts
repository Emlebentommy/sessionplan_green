/**
 * useListView — search, filter and order of the session overview.
 *
 * Search and filter are mirrored into the URL (`?q=…&filter=shared`), so
 * the back button and a reload keep them; the search text itself is local
 * state, so typing never waits for a navigation. The order is a preference
 * of this device (`localStorage['sp:dashboard-sort']`).
 */
import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  DEFAULT_FILTER,
  DEFAULT_SORT,
  isSessionFilter,
  isSessionSort,
  type ListView,
  type SessionFilter,
  type SessionSort,
} from './sessionListModel';

export const SORT_STORAGE_KEY = 'sp:dashboard-sort';

const readStoredSort = (): SessionSort => {
  try {
    const stored = localStorage.getItem(SORT_STORAGE_KEY);
    return isSessionSort(stored) ? stored : DEFAULT_SORT;
  } catch {
    return DEFAULT_SORT;
  }
};

export interface ListViewControls {
  view: ListView;
  setQuery(query: string): void;
  setFilter(filter: SessionFilter): void;
  setSort(sort: SessionSort): void;
  /** Clears search and filter (the order stays). */
  resetSearch(): void;
}

export function useListView(): ListViewControls {
  const [params, setParams] = useSearchParams();
  const [sort, setSortState] = useState<SessionSort>(readStoredSort);
  const [query, setQueryState] = useState(() => params.get('q') ?? '');
  const rawFilter = params.get('filter');
  const filter = isSessionFilter(rawFilter) ? rawFilter : DEFAULT_FILTER;

  const update = useCallback(
    (name: 'q' | 'filter', value: string, fallback: string) =>
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (value === fallback) next.delete(name);
          else next.set(name, value);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  const setQuery = useCallback((value: string) => {
    setQueryState(value);
    update('q', value, '');
  }, [update]);
  const setFilter = useCallback((value: SessionFilter) => update('filter', value, DEFAULT_FILTER), [update]);

  const setSort = useCallback((value: SessionSort) => {
    setSortState(value);
    try {
      if (value === DEFAULT_SORT) localStorage.removeItem(SORT_STORAGE_KEY);
      else localStorage.setItem(SORT_STORAGE_KEY, value);
    } catch {
      // Storage unavailable: the order applies for this visit.
    }
  }, []);

  const resetSearch = useCallback(() => {
    setQueryState('');
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('q');
        next.delete('filter');
        return next;
      },
      { replace: true },
    );
  }, [setParams]);

  const view = useMemo(() => ({ query, filter, sort }), [query, filter, sort]);
  return { view, setQuery, setFilter, setSort, resetSearch };
}
