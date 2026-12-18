/**
 * Pure helpers of the session overview: filter, search and sort the list of
 * `GET /api/sessions`, and the date phrases of a list entry.
 *
 * Favourites and the archive are per person (`favorite`, `archivedAt` of the
 * entry): archived sessions only appear under the filter `archived`, every
 * other filter leaves them out; favourites come first in every other filter
 * (the chosen order applies within both groups).
 */
import type { TFunction } from 'i18next';
import type { SessionDetail, SessionSummary } from '@/lib/api/types';

/** Which sessions are listed: all, own (`permission === 'owner'`), shared with me, or my archive. */
export type SessionFilter = 'all' | 'mine' | 'shared' | 'archived';
/** List order: last change, title, or event date (`workshop.date`). */
export type SessionSort = 'updated' | 'title' | 'date';

export const SESSION_FILTERS: readonly SessionFilter[] = ['all', 'mine', 'shared', 'archived'];
export const SESSION_SORTS: readonly SessionSort[] = ['updated', 'title', 'date'];
export const DEFAULT_FILTER: SessionFilter = 'all';
export const DEFAULT_SORT: SessionSort = 'updated';

export const isSessionFilter = (value: unknown): value is SessionFilter =>
  SESSION_FILTERS.includes(value as SessionFilter);
export const isSessionSort = (value: unknown): value is SessionSort =>
  SESSION_SORTS.includes(value as SessionSort);

/** Longest session title the server accepts, in characters (code points). */
export const TITLE_MAX_LENGTH = 500;

/** Length of a title as the server counts it. */
export const titleLength = (title: string): number => Array.from(title).length;

/** Cuts a title to {@link TITLE_MAX_LENGTH} characters. */
export const clipTitle = (title: string): string => Array.from(title).slice(0, TITLE_MAX_LENGTH).join('');

/** The list entry of a session detail (as returned by rename, duplicate, create). */
export const toSummary = (detail: SessionDetail): SessionSummary => {
  const {
    data: _data,
    publicToken: _publicToken,
    agendaToken: _agendaToken,
    editToken: _editToken,
    commitId: _commitId,
    ...summary
  } = detail;
  return summary;
};

/** Archived by the current person (only hidden from their overview). */
export const isArchived = (session: SessionSummary): boolean => session.archivedAt != null;
/** Marked as favourite by the current person. */
export const isFavorite = (session: SessionSummary): boolean => session.favorite === true;

/** Own / shared rule of a filter (`all` and `archived` take both). */
const matchesOwnership = (session: SessionSummary, filter: SessionFilter): boolean =>
  filter === 'all' || filter === 'archived' || (filter === 'mine') === (session.permission === 'owner');

export const matchesFilter = (session: SessionSummary, filter: SessionFilter): boolean =>
  filter === 'archived' ? isArchived(session) : !isArchived(session) && matchesOwnership(session, filter);

/** Sessions per filter (before searching); `all`, `mine` and `shared` count only sessions that are not archived. */
export const countByFilter = (sessions: readonly SessionSummary[]): Record<SessionFilter, number> => {
  const active = sessions.filter((session) => !isArchived(session));
  const mine = active.filter((session) => session.permission === 'owner').length;
  return { all: active.length, mine, shared: active.length - mine, archived: sessions.length - active.length };
};

/** Lower case without accents, so "ü" finds "u" and "Ö" finds "ö". */
const fold = (value: string): string =>
  value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase();

/**
 * Every word of the query must occur in the title or the owner's name
 * (case and accents ignored). An empty query matches everything.
 */
export const matchesQuery = (title: string, ownerName: string, query: string): boolean => {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = `${fold(title)}\n${fold(ownerName)}`;
  return terms.every((term) => haystack.includes(term));
};

const timeOf = (iso: string): number => {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? 0 : time;
};

const byUpdatedDesc = (a: SessionSummary, b: SessionSummary): number =>
  timeOf(b.updatedAt) - timeOf(a.updatedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Today as `YYYY-MM-DD` in local time (event dates have no time zone). */
export const localIsoDate = (date: Date = new Date()): string => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/**
 * Event-date order: upcoming events (today included) soonest first, then
 * past events most recent first, then sessions without a date by last change.
 */
const byEventDate = (today: string) => (a: SessionSummary, b: SessionSummary): number => {
  const rank = (session: SessionSummary) => (session.date === null ? 2 : session.date >= today ? 0 : 1);
  const rankA = rank(a);
  const rankB = rank(b);
  if (rankA !== rankB) return rankA - rankB;
  if (rankA === 0 && a.date !== b.date) return a.date! < b.date! ? -1 : 1;
  if (rankA === 1 && a.date !== b.date) return a.date! > b.date! ? -1 : 1;
  return byUpdatedDesc(a, b);
};

export interface ListView {
  query: string;
  filter: SessionFilter;
  sort: SessionSort;
}

export interface ListViewContext {
  /** BCP-47 locale for the title order. */
  locale: string;
  /** Title as displayed (e.g. the translated default title); default: `session.title`. */
  titleOf?: (session: SessionSummary) => string;
  /** Reference day for the event-date order (`YYYY-MM-DD`); default: today. */
  today?: string;
}

/** The sessions to show for the current search, filter and order. Does not change `sessions`. */
export const selectSessions = (
  sessions: readonly SessionSummary[],
  { query, filter, sort }: ListView,
  { locale, titleOf = (session) => session.title, today = localIsoDate() }: ListViewContext,
): SessionSummary[] => {
  const visible = sessions.filter(
    (session) => matchesFilter(session, filter) && matchesQuery(titleOf(session), session.owner.name, query),
  );
  if (sort === 'title') {
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
    visible.sort((a, b) => collator.compare(titleOf(a), titleOf(b)) || byUpdatedDesc(a, b));
  } else {
    visible.sort(sort === 'date' ? byEventDate(today) : byUpdatedDesc);
  }
  // Favourites first (the archive is not pinned); the order above applies within both groups.
  return filter === 'archived' ? visible : [...visible.filter(isFavorite), ...visible.filter((session) => !isFavorite(session))];
};

/** The favourites and the other sessions of a list in their order (the overview shows them under two headings). */
export const splitFavorites = (
  sessions: readonly SessionSummary[],
): { favorites: SessionSummary[]; others: SessionSummary[] } => ({
  favorites: sessions.filter(isFavorite),
  others: sessions.filter((session) => !isFavorite(session)),
});

/**
 * How many archived sessions match the search and the own/shared rule of
 * `filter` – for the hint „n passende Sessions im Archiv“ outside the archive.
 */
export const countArchivedMatches = (
  sessions: readonly SessionSummary[],
  { query, filter }: Pick<ListView, 'query' | 'filter'>,
  titleOf: (session: SessionSummary) => string = (session) => session.title,
): number =>
  sessions.filter(
    (session) =>
      isArchived(session) && matchesOwnership(session, filter) && matchesQuery(titleOf(session), session.owner.name, query),
  ).length;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const startOfDay = (time: number): number => {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/**
 * When something happened, as a phrase that fits "Geändert …": "gerade eben",
 * "vor 5 Minuten", "gestern", "vor 3 Tagen", then "am 12.12.2026".
 */
export const formatWhen = (iso: string, now: number, dateLocale: string, t: TFunction<'dashboard'>): string => {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const diff = now - time;
  if (diff < MINUTE) return t('when.justNow');
  const relative = new Intl.RelativeTimeFormat(dateLocale, { numeric: 'auto' });
  if (diff < HOUR) return relative.format(-Math.floor(diff / MINUTE), 'minute');
  if (diff < DAY) return relative.format(-Math.floor(diff / HOUR), 'hour');
  const days = Math.round((startOfDay(now) - startOfDay(time)) / DAY);
  if (days < 7) return relative.format(-Math.max(1, days), 'day');
  return t('when.onDate', { date: new Date(time).toLocaleDateString(dateLocale, { dateStyle: 'medium' }) });
};

/** Full date and time for a tooltip. */
export const formatTimestamp = (iso: string, dateLocale: string): string => {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? '' : new Date(time).toLocaleString(dateLocale, { dateStyle: 'full', timeStyle: 'short' });
};

/** An event date (`YYYY-MM-DD`, no time zone) like "Mi., 20. Jan. 2027". */
export const formatEventDate = (isoDate: string, dateLocale: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toLocaleDateString(dateLocale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};
