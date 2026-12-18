/**
 * Pure parts of the session overview: search, filter and order of the list
 * (with favourites and the archive), the date phrases, and reading/removing
 * the sessions earlier versions kept in the browser.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import {
  clipTitle,
  countArchivedMatches,
  countByFilter,
  formatEventDate,
  formatWhen,
  matchesQuery,
  selectSessions,
  splitFavorites,
  TITLE_MAX_LENGTH,
  toSummary,
} from '@/components/dashboard/sessionListModel';
import {
  discardLegacyLocalSessions,
  readLegacyLocalSessions,
  removeLegacyLocalSessions,
} from '@/components/dashboard/legacyLocalSessions';
import { KEYS } from '@/lib/workshopLocalStorage';
import { encodeWorkshopToUrl } from '@/lib/workshopUrl';
import { makeSessionDetail, makeSessionSummary } from './fake-api';
import { makeBlock, makeWorkshop } from './test-helpers';

const ids = (list: { id: string }[]) => list.map((entry) => entry.id);

describe('selectSessions', () => {
  const own = makeSessionSummary({ id: 'own', title: 'Klausur 10', updatedAt: '2026-12-10T10:00:00Z', date: '2027-03-01' });
  const ownOld = makeSessionSummary({ id: 'old', title: 'Klausur 9', updatedAt: '2026-11-01T10:00:00Z', date: '2026-10-01' });
  const shared = makeSessionSummary({
    id: 'shared',
    title: 'Übergabe',
    permission: 'view',
    owner: { id: 2, name: 'Jörg Müller' },
    updatedAt: '2026-12-12T10:00:00Z',
    date: null,
  });
  const upcoming = makeSessionSummary({ id: 'soon', title: 'Auftakt', permission: 'edit', updatedAt: '2026-12-01T10:00:00Z', date: '2026-12-20' });
  const all = [own, ownOld, shared, upcoming];
  const context = { locale: 'de-DE', today: '2026-12-14' };

  it('orders by last change by default and filters own and shared sessions', () => {
    expect(ids(selectSessions(all, { query: '', filter: 'all', sort: 'updated' }, context))).toEqual(['shared', 'own', 'soon', 'old']);
    expect(ids(selectSessions(all, { query: '', filter: 'mine', sort: 'updated' }, context))).toEqual(['own', 'old']);
    expect(ids(selectSessions(all, { query: '', filter: 'shared', sort: 'updated' }, context))).toEqual(['shared', 'soon']);
    expect(countByFilter(all)).toEqual({ all: 4, mine: 2, shared: 2, archived: 0 });
  });

  it('orders titles naturally and event dates upcoming first, then past, then undated', () => {
    expect(ids(selectSessions(all, { query: '', filter: 'all', sort: 'title' }, context))).toEqual(['soon', 'old', 'own', 'shared']);
    expect(ids(selectSessions(all, { query: '', filter: 'all', sort: 'date' }, context))).toEqual(['soon', 'own', 'old', 'shared']);
  });

  it('searches title and owner without case or accents and does not change the input', () => {
    const input = [...all];
    expect(ids(selectSessions(input, { query: 'joerg', filter: 'all', sort: 'updated' }, context))).toEqual([]);
    expect(ids(selectSessions(input, { query: 'jorg', filter: 'all', sort: 'updated' }, context))).toEqual(['shared']);
    expect(ids(selectSessions(input, { query: 'UBERGABE müller', filter: 'all', sort: 'updated' }, context))).toEqual(['shared']);
    expect(ids(selectSessions(input, { query: 'klausur', filter: 'all', sort: 'title' }, context))).toEqual(['old', 'own']);
    expect(input).toEqual(all);
  });

  it('searches the title as shown', () => {
    const untitled = makeSessionSummary({ id: 'u', title: 'Neuer Workshop' });
    const titleOf = () => 'New Workshop';
    expect(ids(selectSessions([untitled], { query: 'new', filter: 'all', sort: 'updated' }, { ...context, titleOf }))).toEqual(['u']);
  });

  describe('favourites and archive (per person)', () => {
    const favShared = { ...shared, favorite: true };
    const favOld = { ...ownOld, favorite: true };
    const archivedOwn = makeSessionSummary({ id: 'arch', title: 'Klausur 8', updatedAt: '2026-12-13T10:00:00Z', archivedAt: '2026-12-14T08:00:00Z' });
    const archivedFav = makeSessionSummary({
      id: 'archfav',
      title: 'Alte Übergabe',
      permission: 'edit',
      owner: { id: 2, name: 'Jörg Müller' },
      updatedAt: '2026-12-11T10:00:00Z',
      favorite: true,
      archivedAt: '2026-12-12T08:00:00Z',
    });
    const marked = [own, favOld, favShared, upcoming, archivedOwn, archivedFav];

    it('leaves archived sessions out of every filter but the archive and counts them apart', () => {
      expect(ids(selectSessions(marked, { query: '', filter: 'mine', sort: 'updated' }, context))).toEqual(['old', 'own']);
      expect(ids(selectSessions(marked, { query: '', filter: 'shared', sort: 'updated' }, context))).toEqual(['shared', 'soon']);
      expect(ids(selectSessions(marked, { query: '', filter: 'archived', sort: 'updated' }, context))).toEqual(['arch', 'archfav']);
      expect(countByFilter(marked)).toEqual({ all: 4, mine: 2, shared: 2, archived: 2 });
    });

    it('puts favourites first in every order, keeping the order within both groups, but not in the archive', () => {
      expect(ids(selectSessions(marked, { query: '', filter: 'all', sort: 'updated' }, context))).toEqual(['shared', 'old', 'own', 'soon']);
      expect(ids(selectSessions(marked, { query: '', filter: 'all', sort: 'title' }, context))).toEqual(['old', 'shared', 'soon', 'own']);
      expect(ids(selectSessions(marked, { query: '', filter: 'all', sort: 'date' }, context))).toEqual(['old', 'shared', 'soon', 'own']);
      // The archive keeps the plain order, favourite or not.
      expect(ids(selectSessions(marked, { query: '', filter: 'archived', sort: 'title' }, context))).toEqual(['archfav', 'arch']);
      const { favorites, others } = splitFavorites(selectSessions(marked, { query: '', filter: 'all', sort: 'updated' }, context));
      expect(ids(favorites)).toEqual(['shared', 'old']);
      expect(ids(others)).toEqual(['own', 'soon']);
    });

    it('counts the archived sessions that match the search and the own/shared rule', () => {
      expect(countArchivedMatches(marked, { query: '', filter: 'all' })).toBe(2);
      expect(countArchivedMatches(marked, { query: 'klausur', filter: 'all' })).toBe(1);
      expect(countArchivedMatches(marked, { query: 'müller', filter: 'all' })).toBe(1);
      expect(countArchivedMatches(marked, { query: '', filter: 'mine' })).toBe(1);
      expect(countArchivedMatches(marked, { query: 'klausur', filter: 'shared' })).toBe(0);
      expect(countArchivedMatches(marked, { query: 'nichts', filter: 'all' })).toBe(0);
      // Searches the title as shown.
      expect(countArchivedMatches(marked, { query: 'anders', filter: 'all' }, () => 'Anders')).toBe(2);
    });
  });

  it('matches every word of the query', () => {
    expect(matchesQuery('Strategie-Klausur', 'Alex', 'klausur alex')).toBe(true);
    expect(matchesQuery('Strategie-Klausur', 'Alex', 'klausur bea')).toBe(false);
    expect(matchesQuery('Strategie', 'Alex', '   ')).toBe(true);
  });
});

describe('list entry helpers', () => {
  it('strips data and tokens from a session detail', () => {
    const detail = makeSessionDetail({ id: 'd1', publicToken: 'p', agendaToken: 'a', editToken: 'e', commitId: 'c', favorite: true });
    const summary = toSummary(detail);
    expect(summary.id).toBe('d1');
    expect(summary.favorite).toBe(true);
    expect(summary).not.toHaveProperty('data');
    expect(summary).not.toHaveProperty('publicToken');
    expect(summary).not.toHaveProperty('agendaToken');
    expect(summary).not.toHaveProperty('editToken');
    expect(summary).not.toHaveProperty('commitId');
  });

  it('cuts titles to the server limit in characters', () => {
    expect(Array.from(clipTitle('😀'.repeat(TITLE_MAX_LENGTH + 5)))).toHaveLength(TITLE_MAX_LENGTH);
    expect(clipTitle('Kurz')).toBe('Kurz');
  });
});

describe('date phrases', () => {
  const t = ((key: string, options?: { date?: string }) =>
    key === 'when.justNow' ? 'gerade eben' : `am ${options?.date}`) as unknown as TFunction<'dashboard'>;
  const now = new Date(2026, 11, 14, 12, 0).getTime();
  const ago = (ms: number) => new Date(now - ms).toISOString();

  it('says how long ago something changed', () => {
    expect(formatWhen(ago(20_000), now, 'de-DE', t)).toBe('gerade eben');
    expect(formatWhen(ago(-60_000), now, 'de-DE', t)).toBe('gerade eben');
    expect(formatWhen(ago(5 * 60_000), now, 'de-DE', t)).toBe('vor 5 Minuten');
    expect(formatWhen(ago(3 * 3_600_000), now, 'de-DE', t)).toBe('vor 3 Stunden');
    expect(formatWhen(new Date(2026, 11, 13, 9, 0).toISOString(), now, 'de-DE', t)).toBe('gestern');
    expect(formatWhen(new Date(2026, 11, 10, 9, 0).toISOString(), now, 'en-GB', t)).toBe('4 days ago');
    expect(formatWhen(new Date(2026, 10, 2, 9, 0).toISOString(), now, 'de-DE', t)).toBe('am 02.11.2026');
    expect(formatWhen('kein Datum', now, 'de-DE', t)).toBe('');
  });

  it('formats event dates without shifting the day', () => {
    // Exact punctuation differs between ICU versions.
    expect(formatEventDate('2027-01-20', 'de-DE')).toMatch(/^Mi\.?,? 20\. Jan\.? 2027$/);
    expect(formatEventDate('2027-01-20', 'en-GB')).toMatch(/^Wed,? 20 Jan 2027$/);
    expect(formatEventDate('20.01.2027', 'de-DE')).toBe('20.01.2027');
  });
});

describe('sessions of earlier versions in this browser', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const plan = (title: string, blocks: number) =>
    makeWorkshop({ workshop: { ...makeWorkshop().workshop, title }, items: Array.from({ length: blocks }, () => makeBlock()) });

  const store = (entries: unknown[]) => localStorage.setItem(KEYS.sessions, JSON.stringify(entries));

  it('reads the readable local plans, newest first, and ignores everything else', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    store([
      { id: 'a', type: 'local', title: 'Alt', updatedAt: 1000, urlHash: encodeWorkshopToUrl(plan('Klausur', 2)) },
      { id: 'b', type: 'local', title: 'Neu', updatedAt: 5000, urlHash: encodeWorkshopToUrl(plan('Retro', 1)) },
      { id: 'c', type: 'dynamic', title: 'Server', updatedAt: 9000, serverKey: 'abc' },
      { id: 'd', type: 'local', title: 'Kaputt', updatedAt: 7000, urlHash: 'v2:%%%' },
      'unsinn',
    ]);
    const sessions = readLegacyLocalSessions();
    expect(sessions.map(({ id, title, itemCount, updatedAt }) => ({ id, title, itemCount, updatedAt }))).toEqual([
      { id: 'b', title: 'Retro', itemCount: 1, updatedAt: 5000 },
      { id: 'a', title: 'Klausur', itemCount: 2, updatedAt: 1000 },
    ]);
    expect(sessions[0].data.workshop.title).toBe('Retro');
  });

  it('removes taken-over entries and the whole list once no readable plan is left', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store([
      { id: 'a', type: 'local', urlHash: encodeWorkshopToUrl(plan('A', 1)) },
      { id: 'b', type: 'local', urlHash: encodeWorkshopToUrl(plan('B', 1)) },
      { id: 'c', type: 'dynamic', serverKey: 'abc' },
      { id: 'd', type: 'local', urlHash: 'v2:%%%' },
    ]);
    removeLegacyLocalSessions(['a']);
    expect(JSON.parse(localStorage.getItem(KEYS.sessions)!).map((entry: { id: string }) => entry.id)).toEqual(['b', 'd']);
    removeLegacyLocalSessions(['b']);
    expect(localStorage.getItem(KEYS.sessions)).toBeNull();
  });

  it('can discard everything and copes with a broken list', () => {
    localStorage.setItem(KEYS.sessions, '{kaputt');
    expect(readLegacyLocalSessions()).toEqual([]);
    discardLegacyLocalSessions();
    expect(localStorage.getItem(KEYS.sessions)).toBeNull();
  });
});
