import { describe, it, expect } from 'vitest';
import {
  migrateStorageKeys,
  readLegacyLibrary,
  clearLegacyLibrary,
  takeLegacyPlannerPrefs,
  getPlannerPanel,
  setPlannerPanel,
  getPlannerToolsCollapsed,
  setPlannerToolsCollapsed,
  exportWorkshopAsJson,
  importWorkshopFromJson,
  parseWorkshopJson,
  cleanImportedJson,
  normalizeImportedWorkshop,
} from '@/lib/workshopLocalStorage';
import { makeWorkshop } from './test-helpers';
import { vi } from 'vitest';
import { MAX_DAYS, MAX_FIELDS, type WorkshopData } from '@/types/workshop';

describe('LLM JSON import helpers', () => {
  it('removes JSON Markdown code fences and surrounding whitespace', () => {
    expect(cleanImportedJson('  ```json\n{"version":"1.0"}\n```  ')).toBe('{"version":"1.0"}');
    expect(cleanImportedJson('{"version":"1.0"}')).toBe('{"version":"1.0"}');
  });

  it('fills optional workshop and item fields recursively', () => {
    const normalized = normalizeImportedWorkshop({
      version: '1.0',
      workshop: { title: 'Imported session' },
      blockTypes: [],
      persons: [],
      items: [{
        id: 'group',
        type: 'group',
        title: 'Group',
        duration: 15,
        children: [{ id: 'block', type: 'block', title: 'Block', duration: 15 }],
      }],
    }) as WorkshopData;

    expect(normalized.workshop).toMatchObject({ description: '', date: null, startTime: null });
    expect(normalized.items[0]).toMatchObject({ blockTypeId: null, notes: '' });
    expect(normalized.items[0].children[0]).toMatchObject({ blockTypeId: null, notes: '' });
    // The built-in „Material“ is gone (wave 6): nothing fills it any more.
    expect(normalized.items[0]).not.toHaveProperty('material');
  });
});

// All tests in this file rely on the auto-clearing beforeEach in setup.ts.

// ── migrateStorageKeys ────────────────────────────────────────────────────────

describe('migrateStorageKeys', () => {
  it('migrates legacy workshop-templates-<locale> to sp:templates:<locale>', () => {
    const payload = JSON.stringify([{ id: 'tpl-1', name: 'Old', data: {}, createdAt: '' }]);
    localStorage.setItem('workshop-templates-de', payload);
    localStorage.setItem('workshop-templates-en', payload);

    migrateStorageKeys();

    expect(localStorage.getItem('sp:templates:de')).toBe(payload);
    expect(localStorage.getItem('sp:templates:en')).toBe(payload);
    expect(localStorage.getItem('workshop-templates-de')).toBeNull();
    expect(localStorage.getItem('workshop-templates-en')).toBeNull();
  });

  it('migrates legacy block-library-<locale> and library-initialized-<locale>', () => {
    localStorage.setItem('block-library-de', '[{"id":"b1"}]');
    localStorage.setItem('library-initialized-de', 'true');

    migrateStorageKeys();

    expect(localStorage.getItem('sp:lib:de')).toBe('[{"id":"b1"}]');
    expect(localStorage.getItem('sp:lib-init:de')).toBe('true');
    expect(localStorage.getItem('block-library-de')).toBeNull();
    expect(localStorage.getItem('library-initialized-de')).toBeNull();
  });

  it('removes the former temp workshop keys, also after the migration guard is set', () => {
    localStorage.setItem('temp-current-workshop', '{not json}');
    migrateStorageKeys();
    expect(localStorage.getItem('temp-current-workshop')).toBeNull();

    localStorage.setItem('sp:temp', '{"data":{},"sessionId":"x"}');
    migrateStorageKeys();
    expect(localStorage.getItem('sp:temp')).toBeNull();
  });

  it('migrates UI prefs and removes the legacy keys (the old collapsed sidebar has no successor)', () => {
    localStorage.setItem('sidebarCollapsed', 'false');
    localStorage.setItem('showFullPreviewText', 'false');

    migrateStorageKeys();

    // The planner switch is later taken over into the account (takeLegacyPlannerPrefs);
    // the collapsed sidebar of earlier versions is dropped (no backward compatibility).
    expect(JSON.parse(localStorage.getItem('sp:prefs')!)).toEqual({
      showFullPreviewText: false,
    });
    expect(localStorage.getItem('sidebarCollapsed')).toBeNull();
    expect(localStorage.getItem('showFullPreviewText')).toBeNull();
  });

  it('removes bare legacy keys even when no localised variants exist', () => {
    localStorage.setItem('workshop-templates', '[]');
    localStorage.setItem('block-library', '[]');
    localStorage.setItem('library-initialized', 'true');

    migrateStorageKeys();

    expect(localStorage.getItem('workshop-templates')).toBeNull();
    expect(localStorage.getItem('block-library')).toBeNull();
    expect(localStorage.getItem('library-initialized')).toBeNull();
  });

  it('is idempotent: a second call is a no-op', () => {
    localStorage.setItem('showFullPreviewText', 'false');
    migrateStorageKeys();
    localStorage.setItem('sp:prefs', JSON.stringify({ plannerPanel: 'people', showFullPreviewText: true }));

    // Second call must not clobber the user-edited prefs.
    migrateStorageKeys();
    expect(JSON.parse(localStorage.getItem('sp:prefs')!)).toEqual({
      plannerPanel: 'people',
      showFullPreviewText: true,
    });
  });
});

// ── Library of earlier versions ───────────────────────────────────────────────

describe('library of earlier versions', () => {
  it('reads blocks and templates of both languages and ignores broken entries', () => {
    localStorage.setItem('sp:lib:de', JSON.stringify([{ id: 'b-de', name: 'Block' }]));
    localStorage.setItem('sp:lib:en', '{not json');
    localStorage.setItem('sp:templates:en', JSON.stringify([{ id: 't-en', name: 'Template' }]));

    expect(readLegacyLibrary()).toEqual({
      blocks: [{ id: 'b-de', name: 'Block' }],
      templates: [{ id: 't-en', name: 'Template' }],
    });
  });

  it('is empty when nothing is stored', () => {
    expect(readLegacyLibrary()).toEqual({ blocks: [], templates: [] });
  });

  it('clearLegacyLibrary removes the lists and the seed flags', () => {
    for (const locale of ['de', 'en']) {
      localStorage.setItem(`sp:lib:${locale}`, '[]');
      localStorage.setItem(`sp:templates:${locale}`, '[]');
      localStorage.setItem(`sp:lib-init:${locale}`, 'true');
    }
    clearLegacyLibrary();
    expect(localStorage.length).toBe(0);
  });
});

// ── Device-local UI state ─────────────────────────────────────────────────────

describe('device-local UI state', () => {
  it('no tool panel and an expanded tool bar by default', () => {
    expect(getPlannerPanel()).toBeNull();
    expect(getPlannerToolsCollapsed()).toBe(false);
  });

  it('remembers the open tool panel and ignores unknown values', () => {
    setPlannerPanel('setup');
    expect(getPlannerPanel()).toBe('setup');
    setPlannerPanel(null);
    expect(getPlannerPanel()).toBeNull();
    localStorage.setItem('sp:prefs', JSON.stringify({ plannerPanel: 'sidebar' }));
    expect(getPlannerPanel()).toBeNull();
  });

  it('remembers the collapsed tool bar next to the panel', () => {
    setPlannerPanel('add');
    setPlannerToolsCollapsed(true);
    expect(getPlannerToolsCollapsed()).toBe(true);
    expect(getPlannerPanel()).toBe('add');
    setPlannerToolsCollapsed(false);
    expect(getPlannerToolsCollapsed()).toBe(false);
  });

  it('drops the old sidebarCollapsed with the next write (no backward compatibility)', () => {
    localStorage.setItem('sp:prefs', JSON.stringify({ sidebarCollapsed: false }));
    setPlannerPanel('people');
    expect(JSON.parse(localStorage.getItem('sp:prefs')!)).toEqual({ plannerPanel: 'people' });
  });

  it('hands out planner switches of earlier versions once and keeps the tool state', () => {
    localStorage.setItem('sp:prefs', JSON.stringify({
      plannerPanel: 'add',
      showFullPreviewText: false,
      playModeSounds: true,
      timeVisualizationStrip: 'yes',
    }));

    expect(takeLegacyPlannerPrefs()).toEqual({ showFullPreviewText: false, playModeSounds: true });
    expect(JSON.parse(localStorage.getItem('sp:prefs')!)).toEqual({ plannerPanel: 'add' });
    expect(takeLegacyPlannerPrefs()).toBeNull();
    expect(getPlannerPanel()).toBe('add');
  });

  it('has no planner switches to hand out on a fresh device', () => {
    expect(takeLegacyPlannerPrefs()).toBeNull();
    setPlannerToolsCollapsed(true);
    expect(takeLegacyPlannerPrefs()).toBeNull();
  });
});

// ── Export / Import ───────────────────────────────────────────────────────────

describe('exportWorkshopAsJson / importWorkshopFromJson', () => {
  it('produces a JSON string of the workshop data', () => {
    const data = makeWorkshop();
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    let blob: Blob | null = null;
    let capturedFileName: string | null = null;

    URL.createObjectURL = vi.fn((b: Blob) => {
      blob = b;
      return 'blob:fake';
    });
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      capturedFileName = this.download;
    };

    try {
      exportWorkshopAsJson(data);
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      HTMLAnchorElement.prototype.click = originalClick;
    }

    expect(blob).not.toBeNull();
    expect(capturedFileName).toMatch(/_workshop\.json$/);
  });

  it('importWorkshopFromJson parses a valid File', async () => {
    const data = makeWorkshop();
    const file = new File([JSON.stringify(data)], 'session.json', { type: 'application/json' });
    const parsed = await importWorkshopFromJson(file);
    expect(parsed).toEqual(data);
  });

  it('importWorkshopFromJson rejects invalid JSON', async () => {
    const file = new File(['not json'], 'bad.json', { type: 'application/json' });
    await expect(importWorkshopFromJson(file)).rejects.toThrow('Invalid JSON file');
  });

  it('importWorkshopFromJson rejects valid JSON with an invalid workshop shape', async () => {
    const file = new File([JSON.stringify({})], 'bad-workshop.json', { type: 'application/json' });
    await expect(importWorkshopFromJson(file)).rejects.toThrow('Invalid JSON file');
  });

  it('importWorkshopFromJson accepts exported groups without optional item fields', async () => {
    const data = {
      ...makeWorkshop(),
      items: [{
        id: 'group-1',
        type: 'group',
        title: 'Session',
        duration: 30,
        children: [],
      }],
    };
    const file = new File([JSON.stringify(data)], 'group-workshop.json', { type: 'application/json' });
    await expect(importWorkshopFromJson(file)).resolves.toMatchObject({
      ...data,
      workshop: { ...data.workshop, description: data.workshop.description, date: data.workshop.date, startTime: data.workshop.startTime },
      items: [{ ...data.items[0], blockTypeId: null, notes: '' }],
    });
  });

  it('importWorkshopFromJson accepts an LLM Markdown code fence', async () => {
    const data = makeWorkshop();
    const file = new File(['```json\n' + JSON.stringify(data) + '\n```\n'], 'session.md', { type: 'text/markdown' });
    await expect(importWorkshopFromJson(file)).resolves.toEqual(data);
  });

  it('parseWorkshopJson accepts a pasted JSON object and a JSON string containing an object', async () => {
    const data = makeWorkshop();
    const { parseWorkshopJson } = await import('@/lib/workshopLocalStorage');

    expect(parseWorkshopJson(JSON.stringify(data))).toEqual(data);
    expect(parseWorkshopJson(JSON.stringify(JSON.stringify(data)))).toEqual(data);
  });

  describe('multi-day plans', () => {
    const multiDay = (overrides: Record<string, unknown> = {}) => ({
      ...makeWorkshop(),
      items: [],
      days: [
        { id: 'day-1', title: 'Kick-off' },
        { id: 'day-2', date: '2026-11-11', startTime: null, items: [{ id: 'b', type: 'block', title: 'Second', duration: 20 }] },
      ],
      ...overrides,
    });
    const parse = (data: unknown) => parseWorkshopJson(JSON.stringify(data));

    it('keeps the days and fills optional item fields on later days', () => {
      const parsed = parse(multiDay());
      expect(parsed.days?.[0]).toEqual({ id: 'day-1', title: 'Kick-off' });
      expect(parsed.days?.[1].items?.[0]).toMatchObject({ id: 'b', blockTypeId: null, notes: '' });
    });

    it('does not add a days field to single-day plans', () => {
      expect(parse(makeWorkshop())).not.toHaveProperty('days');
    });

    it.each([
      ['days is not an array', { days: 'x' }],
      ['days is null', { days: null }],
      ['a day is not an object', { days: [{ id: 'day-1' }, 'x'] }],
      ['a day has no ID', { days: [{ id: 'day-1' }, { title: 'No ID' }] }],
      ['day IDs repeat', { days: [{ id: 'day-1' }, { id: 'day-1' }] }],
      ['a day field has the wrong type', { days: [{ id: 'day-1' }, { id: 'day-2', date: 5 }] }],
      ['day items are not an array', { days: [{ id: 'day-1' }, { id: 'day-2', items: {} }] }],
      ['a day holds an invalid item', { days: [{ id: 'day-1' }, { id: 'day-2', items: [{ id: 'b' }] }] }],
      ['the first day holds items', { days: [{ id: 'day-1', items: [] }, { id: 'day-2' }] }],
      ['there are too many days', { days: Array.from({ length: MAX_DAYS + 1 }, (_, i) => ({ id: `day-${i}` })) }],
      ['an item ID repeats across days', {
        items: [{ id: 'b', type: 'block', title: 'First', duration: 20 }],
        days: [{ id: 'day-1' }, { id: 'day-2', items: [{ id: 'b', type: 'block', title: 'Second', duration: 20 }] }],
      }],
    ])('rejects a plan when %s', (_case, overrides) => {
      expect(() => parse(multiDay(overrides))).toThrow('Invalid workshop data');
    });
  });
});

describe('teams and container colours in imported plans', () => {
  const teams = [
    { id: 'tech', name: 'Technik', color: '#0891B2' },
    { id: 'mod', name: 'Moderation', color: '#C2410C' },
  ];
  const plan = (overrides: Record<string, unknown> = {}) => JSON.stringify({ ...makeWorkshop(), ...overrides });

  it('keeps teams and memberships unchanged', () => {
    const persons = [
      { id: 'p1', name: 'Ada', color: '#123456', teamId: 'tech' },
      { id: 'p2', name: 'Bo', color: '#654321' },
    ];
    const parsed = parseWorkshopJson(plan({ teams, persons }));
    expect(parsed.teams).toEqual(teams);
    expect(parsed.persons).toEqual(persons);
  });

  it('accepts plans without teams and adds no teams key', () => {
    expect(parseWorkshopJson(plan())).not.toHaveProperty('teams');
  });

  it('drops teams: null', () => {
    expect(parseWorkshopJson(plan({ teams: null }))).not.toHaveProperty('teams');
  });

  it('rejects malformed teams and duplicate team ids', () => {
    expect(() => parseWorkshopJson(plan({ teams: 'Technik' }))).toThrow();
    expect(() => parseWorkshopJson(plan({ teams: [{ id: '', name: 'X', color: '#000000' }] }))).toThrow();
    expect(() => parseWorkshopJson(plan({ teams: [{ id: 'a', color: '#000000' }] }))).toThrow();
    expect(() => parseWorkshopJson(plan({ teams: [teams[0], { ...teams[1], id: 'tech' }] }))).toThrow();
  });

  it('strips a teamId that is not a non-empty string, and keeps an unknown one (it counts as no team)', () => {
    const parsed = parseWorkshopJson(plan({
      teams,
      persons: [
        { id: 'p1', name: 'Ada', color: '#123456', teamId: 7 },
        { id: 'p2', name: 'Bo', color: '#654321', teamId: '' },
        { id: 'p3', name: 'Cy', color: '#654321', teamId: 'gone' },
      ],
    }));
    expect(parsed.persons[0]).not.toHaveProperty('teamId');
    expect(parsed.persons[1]).not.toHaveProperty('teamId');
    expect(parsed.persons[2].teamId).toBe('gone');
  });

  it('keeps a hex colour on groups and breakouts and drops invalid or block colours', () => {
    const parsed = parseWorkshopJson(plan({
      items: [
        { id: 'g', type: 'group', title: 'G', duration: 0, color: '#16A34A', children: [
          { id: 'b', type: 'block', title: 'B', duration: 5, color: '#16A34A' },
        ] },
        { id: 'r', type: 'breakout', title: 'R', duration: 5, color: 'red; background: url(x)', children: [] },
      ],
    }));
    expect(parsed.items[0].color).toBe('#16A34A');
    expect(parsed.items[0].children![0]).not.toHaveProperty('color');
    expect(parsed.items[1]).not.toHaveProperty('color');
  });

  it('drops a colour that is not a string instead of rejecting the plan', () => {
    const parsed = parseWorkshopJson(plan({
      items: [{ id: 'g', type: 'group', title: 'G', duration: 0, color: 12, children: [] }],
    }));
    expect(parsed.items[0]).not.toHaveProperty('color');
  });
});

describe('account links and default durations in imported plans', () => {
  const plan = (overrides: Record<string, unknown> = {}) => JSON.stringify({ ...makeWorkshop(), ...overrides });

  it('drops persons[].userId: an imported file may come from another instance', () => {
    const parsed = parseWorkshopJson(plan({
      teams: [{ id: 'tech', name: 'Technik', color: '#0891B2' }],
      persons: [
        { id: 'p1', name: 'Ada', color: '#123456', teamId: 'tech', userId: 4 },
        { id: 'p2', name: 'Bo', color: '#654321', userId: 'x' },
        { id: 'p3', name: 'Cy', color: '#654321' },
      ],
    }));
    expect(parsed.persons).toEqual([
      { id: 'p1', name: 'Ada', color: '#123456', teamId: 'tech' },
      { id: 'p2', name: 'Bo', color: '#654321' },
      { id: 'p3', name: 'Cy', color: '#654321' },
    ]);
  });

  it('keeps a valid default duration of a category and drops invalid ones; the plan still loads', () => {
    const parsed = parseWorkshopJson(plan({
      blockTypes: [
        { id: 'a', name: 'A', color: '#111111', defaultDuration: 25 },
        { id: 'b', name: 'B', color: '#222222', defaultDuration: 0 },
        { id: 'c', name: 'C', color: '#333333', defaultDuration: 1441 },
        { id: 'd', name: 'D', color: '#444444', defaultDuration: 2.5 },
        { id: 'e', name: 'E', color: '#555555', defaultDuration: '10' },
        { id: 'f', name: 'F', color: '#666666' },
      ],
    }));
    expect(parsed.blockTypes.map((type) => type.defaultDuration)).toEqual([25, undefined, undefined, undefined, undefined, undefined]);
    expect(parsed.blockTypes.filter((type) => 'defaultDuration' in type).map((type) => type.id)).toEqual(['a']);
  });
});

describe('own fields in imported plans', () => {
  const fields = [
    { id: 'f-text', name: 'Ansprechperson', type: 'longtext' },
    { id: 'f-link', name: 'Unterlagen', type: 'link' },
    { id: 'f-file', name: 'Anhänge', type: 'file' },
  ];
  const pdf = { attachmentId: 'a1B2c3D4e5F6g7H8', name: 'A1.pdf', size: 1, mime: 'application/pdf' };
  const plan = (overrides: Record<string, unknown> = {}) => JSON.stringify({ ...makeWorkshop(), ...overrides });
  const item = (fieldValues: unknown, extra: Record<string, unknown> = {}) => ({
    id: 'b', type: 'block', title: 'B', duration: 5, fieldValues, ...extra,
  });

  it('keeps fields and fitting values, but never files (a JSON file cannot carry them)', () => {
    const parsed = parseWorkshopJson(plan({
      fields,
      items: [item({ 'f-text': 'Alex', 'f-link': [{ url: 'https://example.org' }], 'f-file': [pdf] })],
      days: [
        { id: 'day-1' },
        { id: 'day-2', items: [item({ 'f-file': [pdf] }, { id: 'b2' })] },
      ],
    }));
    expect(parsed.fields).toEqual(fields);
    expect(parsed.items[0].fieldValues).toEqual({ 'f-text': 'Alex', 'f-link': [{ url: 'https://example.org' }] });
    expect(parsed.days![1].items![0]).not.toHaveProperty('fieldValues');
  });

  it('drops values of unknown fields, of the wrong shape and unsafe links', () => {
    const parsed = parseWorkshopJson(plan({
      fields,
      items: [item({ 'f-text': ['kein Text'], 'f-link': [{ url: 'javascript:alert(1)' }, { url: 'https://ok.example' }], gone: 'x' })],
    }));
    expect(parsed.items[0].fieldValues).toEqual({ 'f-link': [{ url: 'https://ok.example' }] });
  });

  it('accepts plans without fields and drops fields: null and fieldValues: null', () => {
    expect(parseWorkshopJson(plan())).not.toHaveProperty('fields');
    const parsed = parseWorkshopJson(plan({ fields: null, items: [item(null)] }));
    expect(parsed).not.toHaveProperty('fields');
    expect(parsed.items[0]).not.toHaveProperty('fieldValues');
  });

  it('rejects malformed fields, unknown types, duplicate ids and too many fields', () => {
    expect(() => parseWorkshopJson(plan({ fields: 'Ansprechperson' }))).toThrow();
    expect(() => parseWorkshopJson(plan({ fields: [{ id: 'x', name: 'X', type: 'date' }] }))).toThrow();
    expect(() => parseWorkshopJson(plan({ fields: [fields[0], { ...fields[1], id: 'f-text' }] }))).toThrow();
    const many = Array.from({ length: MAX_FIELDS + 1 }, (_, i) => ({ id: `f${i}`, name: `F${i}`, type: 'text' }));
    expect(() => parseWorkshopJson(plan({ fields: many }))).toThrow();
    expect(() => parseWorkshopJson(plan({ fields, items: [item(['a'])] }))).toThrow();
  });
});

describe('widths and built-in fields in imported plans', () => {
  const plan = (overrides: Record<string, unknown> = {}) => JSON.stringify({ ...makeWorkshop(), ...overrides });
  const item = (extra: Record<string, unknown> = {}) => ({ id: 'b', type: 'block', title: 'B', duration: 5, ...extra });

  it('keeps valid widths; an older file\'s material becomes the own field „Material“ with its width', () => {
    const parsed = parseWorkshopJson(plan({
      fields: [{ id: 'f-text', name: 'Redner*in', type: 'text', width: 'third' }],
      builtinFields: { notes: { width: 'third' }, material: { enabled: true, width: 'full' } },
      items: [item({ material: 'Stimmkarten' })],
    }));
    // Former one-line text is stored as text (longtext); a chosen width stays.
    expect(parsed.fields).toEqual([
      { id: 'f-text', name: 'Redner*in', type: 'longtext', width: 'third' },
      { id: 'material-field', name: 'Material', type: 'longtext', width: 'full' },
    ]);
    expect(parsed.builtinFields).toEqual({ notes: { width: 'third' } });
    expect(parsed.items[0]).not.toHaveProperty('material');
    expect(parsed.items[0].fieldValues).toEqual({ 'material-field': 'Stimmkarten' });
  });

  it('keeps a long material value whole and drops only library texts of hidden material', () => {
    const long = 'x'.repeat(30_000);
    const parsed = parseWorkshopJson(plan({ items: [item({ material: long }), item({ id: 'b2', material: ' Stimmkarten ' })] }));
    expect(parsed.items[0].fieldValues).toEqual({ 'material-field': long });
    // Material was off and the text is the built-in library's: it goes (older versions keep it).
    expect(parsed.items[1]).not.toHaveProperty('fieldValues');
    expect(parsed.items[1]).not.toHaveProperty('material');
  });

  it('drops unknown widths and settings instead of rejecting the plan', () => {
    const parsed = parseWorkshopJson(plan({
      fields: [{ id: 'f-text', name: 'Redner*in', type: 'longtext', width: 'quarter' }],
      builtinFields: { notes: { width: 'auto' }, material: { enabled: 'ja' }, extra: true },
      items: [item({ material: 'Saalmikrofon' })],
    }));
    expect(parsed.fields).toEqual([
      { id: 'f-text', name: 'Redner*in', type: 'longtext' },
      { id: 'material-field', name: 'Material', type: 'longtext', width: 'half' },
    ]);
    expect(parsed).not.toHaveProperty('builtinFields');
    // Own material text is kept (material was off, but nothing typed is lost).
    expect(parsed.items[0].fieldValues).toEqual({ 'material-field': 'Saalmikrofon' });
    expect(parseWorkshopJson(plan({ builtinFields: null }))).not.toHaveProperty('builtinFields');
    expect(parseWorkshopJson(plan({ builtinFields: 'an' }))).not.toHaveProperty('builtinFields');
  });
});

describe('„Breite Ansicht“ (layout) in imported plans', () => {
  const plan = (overrides: Record<string, unknown> = {}) => JSON.stringify({ ...makeWorkshop(), ...overrides });

  it('keeps layout.wide = true', () => {
    expect(parseWorkshopJson(plan({ layout: { wide: true } })).layout).toEqual({ wide: true });
  });

  it('keeps only what may be stored and drops everything else', () => {
    for (const layout of [null, { wide: false }, { wide: 'ja' }, { extra: 1 }, {}, 'breit', [true]]) {
      expect(parseWorkshopJson(plan({ layout }))).not.toHaveProperty('layout');
    }
    expect(parseWorkshopJson(plan({ layout: { wide: true, extra: 1 } })).layout).toEqual({ wide: true });
  });

  it('keeps a root layout in a multi-day plan', () => {
    const parsed = parseWorkshopJson(plan({
      layout: { wide: true },
      days: [{ id: 'd1', title: 'Tag 1' }, { id: 'd2', title: 'Tag 2', items: [] }],
    }));
    expect(parsed.layout).toEqual({ wide: true });
    expect(parsed.days).toHaveLength(2);
  });
});
