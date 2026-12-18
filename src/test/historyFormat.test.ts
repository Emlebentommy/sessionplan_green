/**
 * Dates, times and labels of the history sheet (historyFormat): day headings,
 * relative and clock times, ranges, version labels, the stats line, the
 * safe interpolation of user values, and calendar days across DST changes.
 */
import { describe, expect, it } from 'vitest';
import {
  actorName,
  actorVia,
  calendarDaysBetween,
  formatDayHeading,
  formatEntryTime,
  formatShortDateTime,
  formatVersionStats,
  localDayKey,
  safeT,
  versionLabel,
  versionSentenceLabel,
  versionTitleLabel,
} from '@/modules/history/historyFormat';
import { createHistoryI18n, historyT } from './historyI18n';

const de = historyT(createHistoryI18n('de'));
const en = historyT(createHistoryI18n('en'));
const units = (key: string, options?: Record<string, unknown>) => de(`common:${key}`, options);

/** Local wall-clock times (the browser's zone), as the sheet groups them. */
const at = (year: number, month: number, day: number, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime();
const iso = (time: number) => new Date(time).toISOString();
const NOW = at(2026, 12, 16, 15, 0);

describe('day headings', () => {
  it('today, yesterday, a weekday for 2–6 days, a long date before that (de and en)', () => {
    expect(formatDayHeading(at(2026, 12, 16, 8), NOW, 'de-DE', de)).toBe('Heute');
    expect(formatDayHeading(at(2026, 12, 15, 23, 59), NOW, 'de-DE', de)).toBe('Gestern');
    expect(formatDayHeading(at(2026, 12, 14), NOW, 'de-DE', de)).toBe('Montag, 14. Dezember');
    expect(formatDayHeading(at(2026, 12, 10), NOW, 'de-DE', de)).toBe('Donnerstag, 10. Dezember');
    expect(formatDayHeading(at(2026, 12, 9), NOW, 'de-DE', de)).toBe('9. Dezember 2026');
    expect(formatDayHeading(at(2026, 12, 15), NOW, 'en-GB', en)).toBe('Yesterday');
    expect(formatDayHeading(at(2026, 12, 14), NOW, 'en-GB', en)).toBe('Monday 14 December');
    expect(formatDayHeading(at(2026, 11, 1), NOW, 'en-GB', en)).toBe('1 November 2026');
  });

  it('counts calendar days, not 24-hour periods (DST)', () => {
    // Around the October and March changes the local day keys stay right.
    expect(calendarDaysBetween(at(2026, 10, 24, 23, 30), at(2026, 10, 25, 0, 30))).toBe(1);
    expect(calendarDaysBetween(at(2026, 10, 25, 0, 10), at(2026, 10, 25, 23, 50))).toBe(0);
    expect(calendarDaysBetween(at(2027, 3, 27, 23, 0), at(2027, 3, 28, 23, 0))).toBe(1);
    expect(localDayKey(at(2027, 3, 28, 2, 30))).toBe('2027-03-28');
    expect(localDayKey(at(2026, 1, 5, 0, 0))).toBe('2026-01-05');
  });
});

describe('entry times', () => {
  it('today relative: just now, minutes, hours', () => {
    expect(formatEntryTime(iso(NOW - 20_000), iso(NOW - 20_000), NOW, 'de-DE', de).label).toBe('gerade eben');
    expect(formatEntryTime(iso(NOW - 5 * 60_000), iso(NOW - 5 * 60_000), NOW, 'de-DE', de).label).toBe('vor 5 Minuten');
    expect(formatEntryTime(iso(NOW - 2 * 3_600_000), iso(NOW - 2 * 3_600_000), NOW, 'de-DE', de).label).toBe('vor 2 Stunden');
    expect(formatEntryTime(iso(NOW - 5 * 60_000), iso(NOW - 5 * 60_000), NOW, 'en-GB', en).label).toBe('5 minutes ago');
  });

  it('earlier days: the clock time, a merged entry as a range (not under a minute)', () => {
    const start = at(2026, 12, 14, 14, 2);
    const end = at(2026, 12, 14, 14, 17);
    expect(formatEntryTime(iso(end), iso(end), NOW, 'de-DE', de).label).toBe('14:17');
    expect(formatEntryTime(iso(start), iso(end), NOW, 'de-DE', de).label).toBe('14:02–14:17');
    expect(formatEntryTime(iso(end - 30_000), iso(end), NOW, 'de-DE', de).label).toBe('14:17');
    const { title } = formatEntryTime(iso(end), iso(end), NOW, 'de-DE', de);
    expect(title).toContain('Montag, 14. Dezember 2026');
  });

  it('short date and time: heute, gestern, else a date', () => {
    expect(formatShortDateTime(iso(at(2026, 12, 16, 11, 20)), NOW, 'de-DE', de)).toBe('heute, 11:20');
    expect(formatShortDateTime(iso(at(2026, 12, 15, 18, 3)), NOW, 'de-DE', de)).toBe('gestern, 18:03');
    expect(formatShortDateTime(iso(at(2026, 12, 14, 9, 30)), NOW, 'de-DE', de)).toBe('14.12.2026, 09:30');
    expect(formatShortDateTime(iso(at(2026, 12, 16, 11, 20)), NOW, 'en-GB', en)).toBe('today, 11:20');
  });
});

describe('version labels', () => {
  const createdAt = iso(at(2026, 12, 16, 14, 32));
  it('headings: a name, or by kind and always with the date (two automatic versions never read the same)', () => {
    expect(versionLabel({ name: 'Vor der Abstimmung', kind: 'manual', createdAt }, 'de-DE', de)).toBe('Vor der Abstimmung');
    expect(versionLabel({ name: null, kind: 'manual', createdAt }, 'de-DE', de)).toBe('Version vom 16.12.2026, 14:32');
    expect(versionLabel({ name: null, kind: 'auto', createdAt }, 'de-DE', de)).toBe('Automatische Version vom 16.12.2026, 14:32');
    expect(versionLabel({ name: null, kind: 'before_restore', createdAt }, 'de-DE', de)).toBe('Version vor der Wiederherstellung vom 16.12.2026, 14:32');
    expect(versionLabel({ name: null, kind: 'before_ai', createdAt }, 'de-DE', de)).toBe('Version vor einer KI-Änderung vom 16.12.2026, 14:32');
    expect(versionLabel({ name: null, kind: 'manual', createdAt }, 'en-GB', en)).toBe('Version of 16 Dec 2026, 14:32');
    expect(versionLabel({ name: null, kind: 'auto', createdAt }, 'en-GB', en)).toBe('Automatic version of 16 Dec 2026, 14:32');
  });

  it('at the start of a sentence or in a title: „Version „X““ or the dated label (English: with article)', () => {
    expect(versionTitleLabel({ name: 'X', kind: 'manual', createdAt }, 'de-DE', de)).toBe('Version „X“');
    expect(versionTitleLabel({ name: null, kind: 'before_restore', createdAt }, 'de-DE', de)).toBe('Version vor der Wiederherstellung vom 16.12.2026, 14:32');
    expect(versionTitleLabel(null, 'de-DE', de)).toBe('Eine frühere Version');
    expect(versionTitleLabel({ name: null, kind: 'auto', createdAt }, 'en-GB', en)).toBe('the automatic version of 16 Dec 2026, 14:32');
  });

  it('inside sentences, with article: „die Version „X““, „die automatische Version vom …“, „eine frühere Version“ when it is gone', () => {
    expect(versionSentenceLabel({ name: 'X', kind: 'manual', createdAt }, 'de-DE', de)).toBe('die Version „X“');
    expect(versionSentenceLabel({ name: 'X', kind: 'manual', createdAt }, 'de-DE', de, { withDate: true })).toBe('die Version „X“ vom 16.12.2026, 14:32');
    expect(versionSentenceLabel({ name: null, kind: 'auto', createdAt }, 'de-DE', de)).toBe('die automatische Version vom 16.12.2026, 14:32');
    expect(versionSentenceLabel({ name: null, kind: 'before_restore', createdAt }, 'de-DE', de)).toBe('die Version vor der Wiederherstellung vom 16.12.2026, 14:32');
    expect(versionSentenceLabel(null, 'de-DE', de)).toBe('eine frühere Version');
    expect(versionSentenceLabel({ name: 'X', kind: 'manual', createdAt }, 'en-GB', en)).toBe('version “X”');
    expect(versionSentenceLabel({ name: null, kind: 'auto', createdAt }, 'en-GB', en)).toBe('the automatic version of 16 Dec 2026, 14:32');
    // The sentences that use them read naturally.
    expect(de('restore.byOther', { name: 'Olga Owner', label: versionSentenceLabel({ name: null, kind: 'before_restore', createdAt }, 'de-DE', de) }))
      .toBe('Olga Owner hat die Version vor der Wiederherstellung vom 16.12.2026, 14:32 wiederhergestellt.');
    expect(de('restore.title', { label: versionTitleLabel({ name: null, kind: 'auto', createdAt }, 'de-DE', de) }))
      .toBe('Automatische Version vom 16.12.2026, 14:32 wiederherstellen?');
    expect(en('restore.done', { label: versionTitleLabel({ name: null, kind: 'auto', createdAt }, 'en-GB', en) }))
      .toBe('Restored the automatic version of 16 Dec 2026, 14:32.');
  });

  it('the stats line: blocks, duration, days only for several', () => {
    expect(formatVersionStats({ itemCount: 12, totalDuration: 225, dayCount: 2 }, de, units)).toBe('12 Blöcke · 3 Std. 45 Min. · 2 Tage');
    expect(formatVersionStats({ itemCount: 1, totalDuration: 30, dayCount: null }, de, units)).toBe('1 Block · 30 Min.');
  });
});

describe('actors', () => {
  const anna = { key: 'u:1', user: { id: 1, name: 'Anna' }, via: 'web' as const, app: null };
  it('names, „(du)“, deleted accounts, the system and AI apps', () => {
    expect(actorName(anna, 2, de)).toBe('Anna');
    expect(actorName(anna, 1, de)).toBe('Anna (du)');
    expect(actorName({ ...anna, key: 'deleted', user: null }, 1, de)).toBe('Gelöschtes Konto');
    expect(actorName({ ...anna, user: null, via: 'system' }, 1, de)).toBe('Automatisch');
    expect(actorVia(anna, de)).toBeNull();
    expect(actorVia({ via: 'mcp', app: { kind: 'oauth', name: 'Claude' } }, de)).toBe('über Claude');
    expect(actorVia({ via: 'mcp', app: { kind: 'token', name: null } }, de)).toBe('über ein Zugriffstoken');
    expect(actorVia({ via: 'mcp', app: null }, de)).toBe('über eine KI-Verbindung');
  });
});

describe('safeT', () => {
  it('inserts values as text: placeholders and nesting in them are never read', () => {
    const t = safeT(de);
    expect(t('restore.byOther', { name: '{{label}}', label: '$t(change.unknown)' })).toBe('{{label}} hat $t(change.unknown) wiederhergestellt.');
    expect(t('versions.stats.items', { count: 3 })).toBe('3 Blöcke');
    expect(t('title')).toBe('Verlauf');
  });
});
