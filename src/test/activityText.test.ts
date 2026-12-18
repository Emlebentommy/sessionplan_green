/**
 * The sentences of the activity log (activityText): every change type of the
 * server's vocabulary, in German and English, with the real strings; user
 * values stay literal text (no markup, no nested keys, no arrow token);
 * targets only for what still exists.
 */
import { describe, expect, it } from 'vitest';
import type { ActivityChange, KnownActivityChange } from '@/lib/api/types';
import { ARROW_TOKEN, describeChange, spokenText } from '@/modules/history/activityText';
import { createHistoryI18n, historyT } from './historyI18n';

const de = historyT(createHistoryI18n('de'));
const en = historyT(createHistoryI18n('en'));
const ctxDe = { t: de, locale: 'de-DE' };
const ctxEn = { t: en, locale: 'en-GB' };

/** The sentence with the arrow written out (as the renderer shows it). */
const text = (change: ActivityChange | KnownActivityChange, ctx = ctxDe, exists = {}) =>
  describeChange(change as ActivityChange, ctx, exists).map((line) => spokenText(line.text, '→'));
const one = (change: ActivityChange | KnownActivityChange, ctx = ctxDe) => text(change, ctx)[0];

const day2 = { id: 'd2', index: 2, title: null };
const version = { id: 7, name: 'Vor der Abstimmung', kind: 'manual' as const, createdAt: '2026-12-16T13:32:00Z' };
const unnamed = { id: 8, name: null, kind: 'manual' as const, createdAt: '2026-12-16T13:32:00Z' };

describe('item changes', () => {
  it('added, plain and inside a container, with the day of a multi-day plan', () => {
    expect(one({ type: 'item.added', itemId: 'a', itemType: 'block', title: 'Begrüßung' })).toBe('Block „Begrüßung“ hinzugefügt');
    expect(one({ type: 'item.added', itemId: 'a', itemType: 'group', title: 'Anträge', parentTitle: null })).toBe('Gruppe „Anträge“ hinzugefügt');
    expect(one({ type: 'item.added', itemId: 'a', itemType: 'breakout', title: 'Foren', parentTitle: 'Nachmittag' }))
      .toBe('Breakout „Foren“ in „Nachmittag“ hinzugefügt');
    const [line] = describeChange({ type: 'item.added', itemId: 'a', itemType: 'block', title: 'X', day: day2 }, ctxDe);
    expect(line.day).toBe('Tag 2');
    const [titled] = describeChange({ type: 'item.added', itemId: 'a', itemType: 'block', title: 'X', day: { id: 'd2', index: 2, title: 'Samstag' } }, ctxDe);
    expect(titled.day).toBe('Samstag');
    expect(one({ type: 'item.added', itemId: 'a', itemType: 'block', title: 'Welcome' }, ctxEn)).toBe('Added block “Welcome”');
  });

  it('removed', () => {
    expect(one({ type: 'item.removed', itemId: 'a', itemType: 'block', title: 'Pause' })).toBe('Block „Pause“ gelöscht');
    expect(one({ type: 'item.removed', itemId: 'a', itemType: 'breakout', title: 'Foren' }, ctxEn)).toBe('Deleted breakout “Foren”');
  });

  it('moved into, out of, to a day, to a room, or within', () => {
    const base = { type: 'item.moved' as const, itemId: 'a', title: 'Rede', fromParentTitle: null, toParentTitle: null };
    expect(one({ ...base, toParentTitle: 'Anträge' })).toBe('„Rede“ in „Anträge“ verschoben');
    expect(one({ ...base, fromParentTitle: 'Anträge' })).toBe('„Rede“ aus „Anträge“ herausgenommen');
    expect(one({ ...base, toDay: day2 })).toBe('„Rede“ nach Tag 2 verschoben');
    expect(one({ ...base, toRoom: 2 })).toBe('„Rede“ in Raum 2 verschoben');
    expect(one(base)).toBe('„Rede“ an eine andere Stelle verschoben');
    expect(one({ type: 'item.reordered', itemId: 'a', title: 'Rede' })).toBe('„Rede“ an eine andere Stelle verschoben');
    expect(one({ ...base, toParentTitle: 'Motions' }, ctxEn)).toBe('Moved “Rede” into “Motions”');
  });

  it('moved: rooms and days are not lost when a parent is named too', () => {
    const base = { type: 'item.moved' as const, itemId: 'a', title: 'Block', fromParentTitle: null, toParentTitle: null };
    // A room change inside one breakout (the server sends the breakout title on both sides).
    expect(one({ ...base, fromParentTitle: 'BR', toParentTitle: 'BR', toRoom: 3 })).toBe('„Block“ in Raum 3 verschoben');
    // Into a room of another breakout.
    expect(one({ ...base, fromParentTitle: 'Anträge', toParentTitle: 'Foren', toRoom: 2 })).toBe('„Block“ in „Foren“, Raum 2 verschoben');
    expect(one({ ...base, toParentTitle: 'Foren', toRoom: 2 }, ctxEn)).toBe('Moved “Block” into “Foren”, room 2');
    // To another day into a group, into a breakout room, or into a room of an untitled breakout.
    expect(one({ ...base, toParentTitle: 'Anträge', toDay: day2 })).toBe('„Block“ nach Tag 2 in „Anträge“ verschoben');
    expect(one({ ...base, toParentTitle: 'Foren', toDay: day2, toRoom: 1 })).toBe('„Block“ nach Tag 2 in „Foren“, Raum 1 verschoben');
    expect(one({ ...base, toDay: day2, toRoom: 1 })).toBe('„Block“ nach Tag 2 in Raum 1 verschoben');
    expect(one({ ...base, toParentTitle: 'Motions', toDay: day2 }, ctxEn)).toBe('Moved “Block” to Day 2, into “Motions”');
  });

  it('title, short and long durations, category, start time', () => {
    expect(one({ type: 'item.title', itemId: 'a', from: 'Begrüßung', to: 'Willkommen' })).toBe('„Begrüßung“ umbenannt in „Willkommen“');
    expect(one({ type: 'item.duration', itemId: 'a', title: 'Antrag A1', from: 10, to: 15 })).toBe('Dauer von „Antrag A1“: 10 → 15 Min.');
    expect(one({ type: 'item.duration', itemId: 'a', title: 'Antrag A1', from: 45, to: 90 })).toBe('Dauer von „Antrag A1“: 45 Min. → 1 Std. 30 Min.');
    expect(one({ type: 'item.duration', itemId: 'a', title: 'A', from: 10, to: 15 }, ctxEn)).toBe('Duration of “A”: 10 → 15 min');
    expect(one({ type: 'item.category', itemId: 'a', title: 'A', from: null, to: 'Antrag' })).toBe('Kategorie von „A“: keine → Antrag');
    expect(one({ type: 'item.category', itemId: 'a', title: 'A', from: 'Antrag', to: null })).toBe('Kategorie von „A“: Antrag → keine');
    expect(one({ type: 'item.startTime', itemId: 'a', title: 'A', from: null, to: '14:00' })).toBe('Feste Startzeit von „A“: 14:00 Uhr');
    expect(one({ type: 'item.startTime', itemId: 'a', title: 'A', from: '14:00', to: '14:30' })).toBe('Feste Startzeit von „A“: 14:00 → 14:30 Uhr');
    expect(one({ type: 'item.startTime', itemId: 'a', title: 'A', from: '14:00', to: null })).toBe('Feste Startzeit von „A“ entfernt');
  });

  it('notes, material, colour, rooms and other properties (never values)', () => {
    expect(one({ type: 'item.notes', itemId: 'a', title: 'A' })).toBe('Notizen von „A“ geändert');
    expect(one({ type: 'item.material', itemId: 'a', title: 'A' })).toBe('Material von „A“ geändert');
    expect(one({ type: 'item.color', itemId: 'a', title: 'A' })).toBe('Farbe von „A“ geändert');
    expect(one({ type: 'item.roomNames', itemId: 'a', title: 'A' })).toBe('Raumnamen von „A“ geändert');
    expect(one({ type: 'item.roomPersons', itemId: 'a', title: 'A' })).toBe('Personen in den Räumen von „A“ geändert');
    expect(one({ type: 'item.other', itemId: 'a', title: 'A' })).toBe('„A“ geändert');
    expect(one({ type: 'item.rooms', itemId: 'a', title: 'A', from: 2, to: 3 })).toBe('Räume von „A“: 2 → 3');
    expect(one({ type: 'item.sameInAllRooms', itemId: 'a', title: 'A', to: true })).toBe('„A“: gleicher Ablauf in allen Räumen');
    expect(one({ type: 'item.sameInAllRooms', itemId: 'a', title: 'A', to: false })).toBe('„A“: eigener Ablauf je Raum');
    expect(one({ type: 'item.durationLocked', itemId: 'a', title: 'A', to: true })).toBe('Dauer von „A“ festgelegt');
    expect(one({ type: 'item.durationLocked', itemId: 'a', title: 'A', to: false })).toBe('Dauer von „A“ wieder automatisch');
    expect(one({ type: 'item.type', itemId: 'a', title: 'A', to: 'group' })).toBe('„A“ in eine Gruppe umgewandelt');
    expect(one({ type: 'item.type', itemId: 'a', title: 'A', to: 'breakout' }, ctxEn)).toBe('Converted “A” into a breakout');
  });

  it('persons: added and removed are two lines, names joined in the language', () => {
    expect(text({ type: 'item.persons', itemId: 'a', title: 'Antrag A1', added: ['Anna', 'Ben'], removed: ['Cem'] })).toEqual([
      'Anna und Ben bei „Antrag A1“ eingetragen',
      'Cem bei „Antrag A1“ ausgetragen',
    ]);
    expect(text({ type: 'item.persons', itemId: 'a', title: 'A1', added: ['Anna', 'Ben'], removed: [] }, ctxEn)).toEqual([
      'Assigned Anna and Ben to “A1”',
    ]);
  });

  it('own fields: set, changed and cleared, by name only', () => {
    expect(one({ type: 'item.field', itemId: 'a', title: 'A', field: 'Antragsteller*in', change: 'set' })).toBe('Feld „Antragsteller*in“ bei „A“ ausgefüllt');
    expect(one({ type: 'item.field', itemId: 'a', title: 'A', field: 'Link', change: 'changed' })).toBe('Feld „Link“ bei „A“ geändert');
    expect(one({ type: 'item.field', itemId: 'a', title: 'A', field: 'Link', change: 'cleared' })).toBe('Feld „Link“ bei „A“ geleert');
  });

  it('an empty title reads „ohne Titel“', () => {
    expect(one({ type: 'item.added', itemId: 'a', itemType: 'block', title: '' })).toBe('Block „ohne Titel“ hinzugefügt');
    expect(one({ type: 'item.added', itemId: 'a', itemType: 'block', title: '  ' }, ctxEn)).toBe('Added block “untitled”');
  });
});

describe('session and days', () => {
  it('title, description, date, start time and target duration', () => {
    expect(one({ type: 'session.title', from: 'Alt', to: 'Neu' })).toBe('Titel der Session: „Alt“ → „Neu“');
    expect(one({ type: 'session.description' })).toBe('Beschreibung geändert');
    expect(one({ type: 'session.date', from: null, to: '2027-03-01' })).toBe('Datum: 01.03.2027');
    expect(one({ type: 'session.date', from: '2027-03-01', to: '2027-03-02' })).toBe('Datum: 01.03.2027 → 02.03.2027');
    expect(one({ type: 'session.date', from: '2027-03-01', to: null })).toBe('Datum entfernt');
    expect(one({ type: 'session.startTime', from: null, to: '09:00' })).toBe('Startzeit: 09:00 Uhr');
    expect(one({ type: 'session.startTime', from: '09:00', to: '10:00' })).toBe('Startzeit: 09:00 → 10:00 Uhr');
    expect(one({ type: 'session.startTime', from: '09:00', to: null })).toBe('Startzeit entfernt');
    expect(one({ type: 'session.targetDuration', from: null, to: 90 })).toBe('Zieldauer: 1 Std. 30 Min.');
    expect(one({ type: 'session.targetDuration', from: 90, to: 120 })).toBe('Zieldauer: 1 Std. 30 Min. → 2 Std.');
    expect(one({ type: 'session.targetDuration', from: 90, to: null })).toBe('Zieldauer entfernt');
    expect(one({ type: 'session.other' })).toBe('Einstellungen der Session geändert');
    expect(one({ type: 'session.created' })).toBe('Session angelegt');
    expect(one({ type: 'session.copied' })).toBe('Session als Kopie angelegt');
    expect(one({ type: 'session.imported' })).toBe('Session aus einer Datei angelegt');
    expect(one({ type: 'session.date', from: null, to: '2027-03-01' }, ctxEn)).toBe('Date: 1 Mar 2027');
  });

  it('days', () => {
    expect(one({ type: 'day.added', day: day2 })).toBe('Tag 2 hinzugefügt');
    expect(one({ type: 'day.removed', day: { id: 'd3', index: 3, title: 'Sonntag' } })).toBe('Sonntag gelöscht');
    expect(one({ type: 'day.moved', day: day2 })).toBe('Tag 2 verschoben');
    expect(one({ type: 'day.renamed', from: 'Samstag', to: 'Tag der Anträge' })).toBe('Tag „Samstag“ umbenannt in „Tag der Anträge“');
    expect(one({ type: 'day.added', day: day2 }, ctxEn)).toBe('Added Day 2');
  });
});

describe('plan-wide lists', () => {
  it('categories', () => {
    expect(one({ type: 'category.added', name: 'Antrag' })).toBe('Kategorie „Antrag“ angelegt');
    expect(one({ type: 'category.removed', name: 'Antrag' })).toBe('Kategorie „Antrag“ gelöscht');
    expect(one({ type: 'category.color', name: 'Antrag' })).toBe('Farbe der Kategorie „Antrag“ geändert');
    expect(one({ type: 'category.renamed', from: 'Antrag', to: 'Anträge' })).toBe('Kategorie „Antrag“ umbenannt in „Anträge“');
    expect(one({ type: 'category.defaultDuration', name: 'Antrag', from: null, to: 15 })).toBe('Standarddauer der Kategorie „Antrag“: keine → 15 Min.');
  });

  it('persons and teams', () => {
    expect(one({ type: 'person.added', name: 'Anna' })).toBe('Person „Anna“ hinzugefügt');
    expect(one({ type: 'person.removed', name: 'Anna' })).toBe('Person „Anna“ entfernt');
    expect(one({ type: 'person.color', name: 'Anna' })).toBe('Farbe von „Anna“ geändert');
    expect(one({ type: 'person.unlinked', name: 'Anna' })).toBe('Verknüpfung von „Anna“ gelöst');
    expect(one({ type: 'person.renamed', from: 'Anna', to: 'Anna B.' })).toBe('Person „Anna“ umbenannt in „Anna B.“');
    expect(one({ type: 'person.team', name: 'Anna', from: null, to: 'Vorstand' })).toBe('„Anna“ ins Team „Vorstand“ verschoben');
    expect(one({ type: 'person.team', name: 'Anna', from: 'Vorstand', to: null })).toBe('„Anna“ aus dem Team „Vorstand“ genommen');
    expect(one({ type: 'person.linked', name: 'Anna', account: 'Anna Admin' })).toBe('„Anna“ mit dem Konto von Anna Admin verknüpft');
    expect(one({ type: 'person.linked', name: 'Anna', account: null })).toBe('„Anna“ mit einem Konto verknüpft');
    expect(one({ type: 'team.added', name: 'Vorstand' })).toBe('Team „Vorstand“ angelegt');
    expect(one({ type: 'team.removed', name: 'Vorstand' })).toBe('Team „Vorstand“ gelöscht');
    expect(one({ type: 'team.color', name: 'Vorstand' })).toBe('Farbe des Teams „Vorstand“ geändert');
    expect(one({ type: 'team.renamed', from: 'Vorstand', to: 'Präsidium' })).toBe('Team „Vorstand“ umbenannt in „Präsidium“');
  });

  it('persons of accounts with access and merging (wave 6)', () => {
    expect(one({ type: 'person.added', name: 'Bea', auto: true })).toBe('„Bea“ automatisch zu den Mitwirkenden hinzugefügt');
    expect(one({ type: 'person.removed', name: 'Bea', auto: true })).toBe('„Bea“ automatisch entfernt – kein Zugriff mehr');
    expect(one({ type: 'person.added', name: 'Bea', auto: true }, ctxEn)).toBe('Added “Bea” to the cast automatically');
    expect(one({ type: 'person.removed', name: 'Bea', auto: true }, ctxEn)).toBe('Removed “Bea” automatically – no access any more');
    // Without `auto` (or anything else in it) the plain sentence stays.
    expect(one({ type: 'person.added', name: 'Bea', auto: 'yes' } as unknown as KnownActivityChange)).toBe('Person „Bea“ hinzugefügt');

    expect(one({ type: 'person.merged', name: 'Bea Berg', account: 'Bea Berg', from: ['Bea Berg'] }))
      .toBe('„Bea Berg“ mit dem Konto von Bea Berg zusammengelegt');
    expect(one({ type: 'person.merged', name: 'Bea Berg', account: null, from: ['Bea Berg'] })).toBe('„Bea Berg“ mit einem Konto zusammengelegt');
    // Other names of the absorbed entries are named once each.
    expect(one({ type: 'person.merged', name: 'Bea', account: 'Bea Berg', from: ['Bea Berg', 'Bea Berg', 'B. Berg', 'Bea'] }))
      .toBe('„Bea“ mit dem Konto von Bea Berg zusammengelegt (vorher auch „Bea Berg, B. Berg“)');
    expect(one({ type: 'person.merged', name: 'Bea', account: 'Bea Berg', from: ['Bea Berg'] }, ctxEn))
      .toBe('Merged “Bea” with the account of Bea Berg (also “Bea Berg” before)');
    // A malformed `from` is ignored.
    expect(one({ type: 'person.merged', name: 'Bea', account: null, from: 'x' } as unknown as KnownActivityChange))
      .toBe('„Bea“ mit einem Konto zusammengelegt');
  });

  it('fields, built-in fields, wide view, bulk', () => {
    expect(one({ type: 'field.added', name: 'Link' })).toBe('Feld „Link“ angelegt');
    expect(one({ type: 'field.removed', name: 'Link' })).toBe('Feld „Link“ gelöscht');
    expect(one({ type: 'field.width', name: 'Link' })).toBe('Breite des Felds „Link“ geändert');
    expect(one({ type: 'field.visibility', name: 'Link' })).toBe('Sichtbarkeit des Felds „Link“ geändert');
    expect(one({ type: 'field.moved', name: 'Link' })).toBe('Feld „Link“ verschoben');
    expect(one({ type: 'field.renamed', from: 'Link', to: 'Links' })).toBe('Feld „Link“ umbenannt in „Links“');
    expect(one({ type: 'field.type', name: 'Notiz', to: 'longtext' })).toBe('Feld „Notiz“ ist jetzt vom Typ „Text“');
    // Entries from before wave 6: the one-line type reads as „Text“ too.
    expect(one({ type: 'field.type', name: 'Raum', to: 'text' })).toBe('Feld „Raum“ ist jetzt vom Typ „Text“');
    expect(one({ type: 'field.type', name: 'Note', to: 'file' }, ctxEn)).toBe('Field “Note” is now of type “Files”');
    expect(one({ type: 'builtin.material', to: true })).toBe('Material eingeblendet');
    expect(one({ type: 'builtin.material', to: false })).toBe('Material ausgeblendet');
    expect(one({ type: 'builtin.width', field: 'notes' })).toBe('Breite der Notizen geändert');
    expect(one({ type: 'builtin.width', field: 'material' })).toBe('Breite des Materials geändert');
    // Wave 6 (migration 14, actor „System“): the built-in „Material“ became an own field.
    expect(one({ type: 'builtin.converted', field: 'material', to: 'field', name: 'Material' })).toBe('„Material“ ist jetzt ein eigenes Feld');
    expect(one({ type: 'builtin.converted', field: 'material', to: 'notes', name: 'Material' }))
      .toBe('Material steht jetzt in den Notizen (die Session hatte schon 20 Felder)');
    expect(one({ type: 'builtin.converted', field: 'material', to: 'field', name: 'Material' }, ctxEn)).toBe('“Material” is now an own field');
    expect(one({ type: 'layout.wide', to: true })).toBe('Breite Ansicht eingeschaltet');
    expect(one({ type: 'layout.wide', to: false })).toBe('Breite Ansicht ausgeschaltet');
    expect(one({ type: 'edit.bulk', itemsFrom: 120, itemsTo: 80 })).toBe('Umfangreiche Änderung: 120 → 80 Einträge');
  });
});

describe('sharing, links, Live Mode', () => {
  it('shares, ownership, deleted accounts', () => {
    expect(one({ type: 'share.added', name: 'Ben', permission: 'edit' })).toBe('Mit Ben geteilt (Kann bearbeiten)');
    expect(one({ type: 'share.changed', name: 'Ben', from: 'view', to: 'edit' })).toBe('Recht von Ben: Kann ansehen → Kann bearbeiten');
    expect(one({ type: 'share.removed', name: null })).toBe('Zugriff von (gelöschtes Konto) entfernt');
    expect(one({ type: 'share.left' })).toBe('Session verlassen');
    expect(one({ type: 'share.joined' })).toBe('Über den Bearbeiten-Link beigetreten');
    expect(one({ type: 'owner.transferred', name: 'Ben' })).toBe('Session an Ben übergeben');
    expect(one({ type: 'owner.transferred', name: 'Ben', reason: 'user_deleted' }))
      .toBe('Session an Ben übergeben, weil das Konto der bisherigen Eigentümer*in gelöscht wurde');
  });

  it('links', () => {
    expect(one({ type: 'link.public', action: 'enabled' })).toBe('Öffentlichen Lese-Link eingeschaltet');
    expect(one({ type: 'link.agenda', action: 'renewed' })).toBe('Ablauf-Link erneuert');
    expect(one({ type: 'link.edit', action: 'disabled' })).toBe('Bearbeiten-Link ausgeschaltet');
    expect(one({ type: 'link.edit', action: 'disabled' }, ctxEn)).toBe('Turned off the edit link');
  });

  it('Live Mode events', () => {
    expect(one({ type: 'live.started', day: null })).toBe('Live-Modus gestartet');
    expect(one({ type: 'live.stopped' })).toBe('Live-Modus beendet');
    expect(one({ type: 'live.step', how: 'next', itemId: 'a', title: 'Rede' })).toBe('Live-Modus: weiter zu „Rede“');
    expect(one({ type: 'live.step', how: 'previous', itemId: 'a', title: 'Rede' })).toBe('Live-Modus: zurück zu „Rede“');
    expect(one({ type: 'live.step', how: 'jump', itemId: 'a', title: 'Rede' })).toBe('Live-Modus: zu „Rede“ gesprungen');
    expect(one({ type: 'live.step', how: 'jump', itemId: null, title: null })).toBe('Live-Modus: zu einem anderen Block gewechselt');
    expect(one({ type: 'live.paused' })).toBe('Live-Modus pausiert');
    expect(one({ type: 'live.resumed' })).toBe('Live-Modus fortgesetzt');
    expect(one({ type: 'live.extended', ms: 5 * 60_000 })).toBe('Live-Modus: aktuellen Block um 5 Min. verlängert');
    expect(one({ type: 'live.extended', ms: -60_000 })).toBe('Live-Modus: aktuellen Block um 1 Min. gekürzt');
    expect(one({ type: 'live.autoAdvance', to: true })).toBe('Live-Modus: automatisch weiter eingeschaltet');
    expect(one({ type: 'live.autoAdvance', to: false })).toBe('Live-Modus: automatisch weiter ausgeschaltet');
  });
});

describe('versions', () => {
  it('named and unnamed, per event', () => {
    expect(one({ type: 'version.created', version })).toBe('Version „Vor der Abstimmung“ festgehalten');
    expect(one({ type: 'version.created', version: unnamed })).toBe('Version festgehalten');
    expect(one({ type: 'version.restored', version })).toBe('Version „Vor der Abstimmung“ wiederhergestellt');
    expect(one({ type: 'version.restored', version: unnamed })).toMatch(/^Version vom 16\.12\.2026, \d\d:32 wiederhergestellt$/);
    expect(one({ type: 'version.restored', version: { ...unnamed, kind: 'before_restore' } })).toMatch(/^Version vor der Wiederherstellung vom 16\.12\.2026, \d\d:32 wiederhergestellt$/);
    expect(one({ type: 'version.deleted', version: { ...unnamed, kind: 'auto' } })).toMatch(/^Automatische Version vom 16\.12\.2026, \d\d:32 gelöscht$/);
    expect(one({ type: 'version.kept', version: { ...unnamed, kind: 'before_ai' } })).toMatch(/^Version vor einer KI-Änderung vom 16\.12\.2026, \d\d:32 dauerhaft behalten$/);
    expect(one({ type: 'version.restored', version: { ...unnamed, kind: 'auto' } }, ctxEn)).toMatch(/^Restored the automatic version of 16 Dec 2026, \d\d:32$/);
    expect(one({ type: 'version.renamed', version, from: 'A', to: 'B' })).toBe('Version „A“ umbenannt in „B“');
    expect(one({ type: 'version.renamed', version: unnamed, from: null, to: 'B' })).toMatch(/^Version vom .+ benannt: „B“$/);
    expect(one({ type: 'version.renamed', version, from: 'A', to: null })).toBe('Name von Version „A“ entfernt');
    expect(one({ type: 'version.created', version }, ctxEn)).toBe('Saved version “Vor der Abstimmung”');
  });
});

describe('robustness', () => {
  it('an unknown type reads „Etwas geändert“', () => {
    expect(one({ type: 'item.teleported', itemId: 'a' })).toBe('Etwas geändert');
    expect(one({ type: 'something.new' }, ctxEn)).toBe('Changed something');
  });

  it('user values stay literal: no markup, no nested keys, no placeholders, no arrow token', () => {
    const tricky = ['<strong>fett</strong>', '<0>x</0>', '{{title}}', '$t(change.unknown)', `a${ARROW_TOKEN}b`, 'a\uE0010\uE002b'];
    for (const title of tricky) {
      const [line] = describeChange({ type: 'item.added', itemId: 'a', itemType: 'block', title }, ctxDe);
      const expected = title.replace(/[\uE000-\uE00F]/g, '\uFFFD');
      expect(line.text).toBe(`Block „${expected}“ hinzugefügt`);
      expect(line.text.includes(ARROW_TOKEN)).toBe(false);
    }
    const [renamed] = describeChange({ type: 'item.title', itemId: 'a', from: '{{to}}', to: '$t(change.untitled)' }, ctxDe);
    expect(renamed.text).toBe('„{{to}}“ umbenannt in „$t(change.untitled)“');
  });

  it('the arrow is a token the renderer replaces', () => {
    const [line] = describeChange({ type: 'item.duration', itemId: 'a', title: 'A', from: 10, to: 15 }, ctxDe);
    expect(line.text).toBe(`Dauer von „A“: 10 ${ARROW_TOKEN} 15 Min.`);
    expect(spokenText(line.text, 'auf')).toBe('Dauer von „A“: 10 auf 15 Min.');
  });
});

describe('targets', () => {
  it('point to items, days and versions only while they exist', () => {
    const exists = { item: (id: string) => id === 'here', day: (id: string) => id === 'd2', version: (id: number) => id === 7 };
    expect(describeChange({ type: 'item.notes', itemId: 'here', title: 'A' }, ctxDe, exists)[0].target).toEqual({ kind: 'item', itemId: 'here' });
    expect(describeChange({ type: 'item.notes', itemId: 'gone', title: 'A' }, ctxDe, exists)[0].target).toBeNull();
    expect(describeChange({ type: 'item.removed', itemId: 'here', itemType: 'block', title: 'A' }, ctxDe, exists)[0].target)
      .toEqual({ kind: 'item', itemId: 'here' });
    expect(describeChange({ type: 'day.added', day: day2 }, ctxDe, exists)[0].target).toEqual({ kind: 'day', dayId: 'd2' });
    expect(describeChange({ type: 'day.removed', day: day2 }, ctxDe, exists)[0].target).toBeNull();
    expect(describeChange({ type: 'version.created', version }, ctxDe, exists)[0].target).toEqual({ kind: 'version', versionId: 7 });
    expect(describeChange({ type: 'version.deleted', version }, ctxDe, exists)[0].target).toBeNull();
    expect(describeChange({ type: 'version.created', version: unnamed }, ctxDe, exists)[0].target).toBeNull();
    expect(describeChange({ type: 'session.title', from: 'a', to: 'b' }, ctxDe, exists)[0].target).toBeNull();
  });
});
