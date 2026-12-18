/**
 * historyFormat — dates, times and labels of the history sheet (pure).
 *
 * Grouping and "today/yesterday" use the browser's local calendar day (the
 * server sends UTC); day differences are counted on calendar dates, so a DST
 * change never moves an entry to another day.
 */
import type { ActivityActor, SessionStats, VersionKind, VersionRef } from '@/lib/api/types';
import { formatDuration } from '@/lib/workshopStorage';

/** Translates keys of the `history` namespace (react-i18next's `t`, or i18next's). */
export type HistoryT = (key: string, options?: Record<string, unknown>) => string;

/** Private-use characters that mark masked values (and the arrow); never part of a user value. */
const MASK_OPEN = '\uE001';
const MASK_CLOSE = '\uE002';
const MASK_PATTERN = /\uE001(\d+)\uE002/g;
const PRIVATE_MARKS = /[\uE000-\uE00F]/g;

/** A user value as plain text: the private-use marks this module uses are replaced. */
export const plainValue = (value: string): string => value.replace(PRIVATE_MARKS, '\uFFFD');

/**
 * `t` that never lets i18next look into inserted strings: every string value
 * goes in as an opaque mark and is put back afterwards. i18next replaces the
 * first occurrence of a placeholder, so a title containing „{{to}}“ could
 * otherwise swap values around; marks also rule out nesting (`$t(…)`).
 * Numbers (counts for plurals) pass through.
 */
const SAFE = Symbol('safeT');

export const safeT = (t: HistoryT): HistoryT => {
  // Wrapping twice would hide the marks of the outer wrapper as user values.
  if ((t as HistoryT & { [SAFE]?: true })[SAFE]) return t;
  const wrapped: HistoryT = (key, options) => translateMasked(t, key, options);
  return Object.assign(wrapped, { [SAFE]: true as const });
};

const translateMasked = (t: HistoryT, key: string, options?: Record<string, unknown>): string => {
  if (!options) return t(key);
  const originals: string[] = [];
  const masked: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(options)) {
    if (typeof value === 'string' && name !== 'arrow') {
      masked[name] = `${MASK_OPEN}${originals.length}${MASK_CLOSE}`;
      originals.push(plainValue(value));
    } else {
      masked[name] = value;
    }
  }
  return t(key, masked).replace(MASK_PATTERN, (_match, index: string) => originals[Number(index)] ?? '');
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const parse = (iso: string): number => Date.parse(iso);

/** `YYYY-MM-DD` of the local calendar day. */
export const localDayKey = (time: number): string => {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/** Whole calendar days from `earlier` to `later` (local dates; DST-safe). */
export const calendarDaysBetween = (earlier: number, later: number): number => {
  const a = new Date(earlier);
  const b = new Date(later);
  return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86_400_000);
};

/** Heading of a day group: „Heute“, „Gestern“, „Montag, 14. Dezember“ (2–6 days), else „14. Dezember 2026“. */
export const formatDayHeading = (time: number, now: number, locale: string, t: HistoryT): string => {
  const days = calendarDaysBetween(time, now);
  if (days <= 0) return t('time.today');
  if (days === 1) return t('time.yesterday');
  const date = new Date(time);
  if (days < 7) return date.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
  return date.toLocaleDateString(locale, { dateStyle: 'long' });
};

/** „14:32“. */
export const formatClock = (time: number, locale: string): string =>
  new Date(time).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

/** Full date and time for a tooltip: „Montag, 14. Dezember 2026 um 14:32“. */
export const formatFull = (time: number, locale: string): string =>
  new Date(time).toLocaleString(locale, { dateStyle: 'full', timeStyle: 'short' });

export interface EntryTime {
  /** Shown next to the name. */
  label: string;
  /** Full date and time (tooltip). */
  title: string;
}

/**
 * When an activity entry happened: today relative („gerade eben“, „vor 5
 * Minuten“, „vor 2 Stunden“), earlier days the clock time, a merged entry of
 * at least a minute as a range („14:02–14:17“).
 */
export const formatEntryTime = (startedAt: string, endedAt: string, now: number, locale: string, t: HistoryT): EntryTime => {
  const end = parse(endedAt);
  const startRaw = parse(startedAt);
  const start = Number.isNaN(startRaw) ? end : startRaw;
  if (Number.isNaN(end)) return { label: '', title: '' };
  const isRange = end - start >= MINUTE_MS;
  const title = isRange
    ? t('time.range', { from: formatFull(start, locale), to: formatClock(end, locale) })
    : formatFull(end, locale);
  if (calendarDaysBetween(end, now) <= 0) {
    const diff = Math.max(0, now - end);
    if (diff < MINUTE_MS) return { label: t('time.justNow'), title };
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    const label = diff < HOUR_MS
      ? relative.format(-Math.floor(diff / MINUTE_MS), 'minute')
      : relative.format(-Math.floor(diff / HOUR_MS), 'hour');
    return { label, title };
  }
  return {
    label: isRange && calendarDaysBetween(start, end) === 0
      ? t('time.range', { from: formatClock(start, locale), to: formatClock(end, locale) })
      : formatClock(end, locale),
    title,
  };
};

/** „heute, 11:20“, „gestern, 18:03“, otherwise „14.12.2026, 09:30“. */
export const formatShortDateTime = (iso: string, now: number, locale: string, t: HistoryT): string => {
  const time = parse(iso);
  if (Number.isNaN(time)) return '';
  const days = calendarDaysBetween(time, now);
  if (days === 0) return t('time.todayAt', { time: formatClock(time, locale) });
  if (days === 1) return t('time.yesterdayAt', { time: formatClock(time, locale) });
  return new Date(time).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
};

/** A version's date and time as in „Version vom 16.12.2026, 14:32“. */
export const formatVersionDate = (iso: string, locale: string): string => {
  const time = parse(iso);
  return Number.isNaN(time) ? '' : new Date(time).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
};

type VersionNaming = Pick<VersionRef, 'name' | 'kind' | 'createdAt'>;

/** Keys per kind of an unnamed version, for the three forms below; every one carries its date. */
const UNNAMED_KEYS: Record<VersionKind, string> = {
  manual: 'manual',
  auto: 'auto',
  before_restore: 'before_restore',
  before_ai: 'before_ai',
};
const unnamedKey = (group: 'label' | 'title' | 'sentence', kind: VersionKind) =>
  `versions.${group}.${UNNAMED_KEYS[kind] ?? 'auto'}`;

/**
 * What a version is called as a heading (its list row, aria-labels): its
 * name, or by kind and date („Version vom 16.12.2026, 14:32“, „Automatische
 * Version vom …“) – two automatic versions never read the same.
 */
export const versionLabel = (version: VersionNaming, locale: string, t: HistoryT): string => {
  if (version.name) return version.name;
  return t(unnamedKey('label', version.kind), { date: formatVersionDate(version.createdAt, locale) });
};

/**
 * A version where the sentence starts with it or in a title („Version „X“
 * wiederhergestellt“, „Automatische Version vom … wiederherstellen?“); in
 * English, where the verb comes first, the same forms with article.
 * null = deleted since.
 */
export const versionTitleLabel = (version: VersionNaming | null | undefined, locale: string, t: HistoryT): string => {
  if (!version) return t('versions.title.unknown');
  if (version.name) return t('versions.title.named', { name: version.name });
  return t(unnamedKey('title', version.kind), { date: formatVersionDate(version.createdAt, locale) });
};

/**
 * A version inside a sentence, with article („hat die Version „X“
 * wiederhergestellt“, „bevor die automatische Version vom … wiederhergestellt
 * wurde“). `withDate` adds the date to a named version too. null = deleted since.
 */
export const versionSentenceLabel = (
  version: VersionNaming | null | undefined,
  locale: string,
  t: HistoryT,
  options: { withDate?: boolean } = {},
): string => {
  if (!version) return t('versions.sentence.unknown');
  const date = formatVersionDate(version.createdAt, locale);
  if (version.name) return t(options.withDate ? 'versions.sentence.namedDated' : 'versions.sentence.named', { name: version.name, date });
  return t(unnamedKey('sentence', version.kind), { date });
};

/** Translates `units.*` of the `common` namespace (for {@link formatDuration}). */
export type UnitsT = Parameters<typeof formatDuration>[1];

/** „12 Blöcke · 3 Std. 45 Min. · 2 Tage“ (days only for several). */
export const formatVersionStats = (stats: SessionStats, t: HistoryT, units: UnitsT): string => {
  const parts = [
    t('versions.stats.items', { count: stats.itemCount }),
    formatDuration(Math.max(0, Math.round(stats.totalDuration)), units),
  ];
  if (stats.dayCount !== null && stats.dayCount >= 2) parts.push(t('versions.stats.days', { count: stats.dayCount }));
  return parts.join(' · ');
};

/** Who made an activity entry: the name („(du)“ for oneself), „Automatisch“ or „Gelöschtes Konto“. */
export const actorName = (actor: ActivityActor, currentUserId: number | null, t: HistoryT): string => {
  if (actor.user) return actor.user.id === currentUserId ? t('you', { name: actor.user.name }) : actor.user.name;
  return actor.via === 'system' ? t('system') : t('deletedAccount');
};

/** „über Claude“ for a change through an AI connection (a token's name only for its owner); null otherwise. */
export const actorVia = (actor: Pick<ActivityActor, 'via' | 'app'>, t: HistoryT): string | null => {
  if (actor.via !== 'mcp') return null;
  if (actor.app?.name) return t('via', { app: actor.app.name });
  return actor.app?.kind === 'token' ? t('viaToken') : t('viaUnknownApp');
};
