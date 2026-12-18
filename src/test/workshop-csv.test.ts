import { describe, it, expect, vi } from 'vitest';
import { buildWorkshopCsv, downloadWorkshopCsv, type CsvColumnLabels } from '@/lib/workshop-csv';
import { makeBlock, makeBreakout, makeGroup, makeWorkshop } from './test-helpers';
import type { WorkshopData, WorkshopItem } from '@/types/workshop';

const LABELS_DE: CsvColumnLabels = {
  nr: 'Nr.',
  from: 'Von',
  to: 'Bis',
  duration: 'Dauer (Min.)',
  type: 'Typ',
  title: 'Titel',
  breakoutGroup: 'Breakout-Gruppe',
  people: 'Personen',
  teams: 'Teams',
  notes: 'Notizen',
  total: 'Gesamt: {{count}} Min.',
  dayTotal: 'Summe: {{count}} Min.',
  day: (index) => `Tag ${index}`,
  group: 'Gruppe',
  breakout: 'Breakout',
  block: 'Block',
  all: 'alle',
};

const LABELS_EN: CsvColumnLabels = {
  nr: 'No.',
  from: 'From',
  to: 'To',
  duration: 'Duration (min)',
  type: 'Type',
  title: 'Title',
  breakoutGroup: 'Breakout group',
  people: 'Persons',
  teams: 'Teams',
  notes: 'Notes',
  total: 'Total: {{count}} min',
  dayTotal: 'Subtotal: {{count}} min',
  day: (index) => `Day ${index}`,
  group: 'Group',
  breakout: 'Breakout',
  block: 'Block',
  all: 'all',
};

/** Strip the leading BOM and split on CRLF into physical lines. */
const splitLines = (csv: string): string[] => {
  const stripped = csv.startsWith('\uFEFF') ? csv.slice(1) : csv;
  return stripped.split('\r\n');
};

describe('buildWorkshopCsv — framing', () => {
  it('starts with a UTF-8 BOM and uses CRLF line endings', () => {
    const csv = buildWorkshopCsv(makeWorkshop(), LABELS_DE, 'de');
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    // No bare LF in the body except the CRLF pairs.
    expect(csv.includes('\n')).toBe(true);
    expect(csv.split('\r\n').length).toBeGreaterThan(1);
  });

  it('uses ";" as delimiter for "de" and "," for "en"', () => {
    const de = buildWorkshopCsv(makeWorkshop(), LABELS_DE, 'de');
    const en = buildWorkshopCsv(makeWorkshop(), LABELS_EN, 'en');
    // Header line contains the labels separated by the delimiter.
    const deHeader = splitLines(de).find((l) => l.includes('Nr.'));
    const enHeader = splitLines(en).find((l) => l.includes('No.'));
    expect(deHeader).toBeDefined();
    expect(enHeader).toBeDefined();
    expect(deHeader!.split(';').length).toBeGreaterThan(deHeader!.split(',').length);
    expect(enHeader!.split(',').length).toBeGreaterThan(enHeader!.split(';').length);
  });

  it('emits a valid title+header+footer file when items are empty', () => {
    const data = makeWorkshop({ workshop: { ...makeWorkshop().workshop, title: 'Leere Session' } });
    const csv = buildWorkshopCsv(data, LABELS_DE, 'de');
    const lines = splitLines(csv);
    expect(lines[0]).toBe('Leere Session');
    // Header line includes "Nr." but no actual data rows.
    expect(csv).toContain('Nr.');
    expect(csv).toContain('Gesamt: 0 Min.');
  });
});

describe('buildWorkshopCsv — header layout', () => {
  it('joins Title — Date — StartTime on a single line; description on the next line', () => {
    const data = makeWorkshop({
      workshop: {
        ...makeWorkshop().workshop,
        title: 'My Workshop',
        date: '2026-04-12',
        startTime: '09:00',
        description: 'A great session',
      },
    });
    const csv = buildWorkshopCsv(data, LABELS_DE, 'de');
    const lines = splitLines(csv);
    expect(lines[0]).toBe('My Workshop — 2026-04-12 — 09:00');
    expect(lines[1]).toBe('A great session');
  });

  it('omits date/startTime/description when all are empty (only title remains)', () => {
    const data = makeWorkshop({
      workshop: { ...makeWorkshop().workshop, title: 'Only Title', date: null, startTime: null, description: '' },
    });
    const csv = buildWorkshopCsv(data, LABELS_DE, 'de');
    const lines = splitLines(csv);
    expect(lines[0]).toBe('Only Title');
  });

  it('still emits a row when only date+startTime are set (no title)', () => {
    const data = makeWorkshop({
      workshop: {
        ...makeWorkshop().workshop,
        title: '',
        date: '2026-04-12',
        startTime: '09:00',
        description: 'desc',
      },
    });
    const csv = buildWorkshopCsv(data, LABELS_DE, 'de');
    const lines = splitLines(csv);
    // First line keeps at least one of title/date/startTime, joined em-dash.
    expect(lines[0]).toBe('2026-04-12 — 09:00');
    expect(lines[1]).toBe('desc');
  });
});

describe('buildWorkshopCsv — „Material“ is an own field (wave 6)', () => {
  const material = { id: 'material-field', name: 'Material', type: 'longtext' as const, width: 'half' as const };
  const items = [
    makeBlock({ id: 'b1', title: 'A', duration: 5, notes: 'Begrüßung', fieldValues: { 'material-field': 'Stimmkarten' } }),
    makeBlock({ id: 'b2', title: 'B', duration: 5 }),
  ];

  it('has no built-in Material column; the own field „Material“ follows the notes', () => {
    const csv = buildWorkshopCsv(makeWorkshop({ items, fields: [material] }), LABELS_DE, 'de');
    const lines = splitLines(csv);
    expect(lines.find((l) => l.startsWith('Nr.'))).toBe('Nr.;Dauer (Min.);Typ;Titel;Notizen;Material');
    expect(lines.find((l) => l.startsWith('1;'))).toBe('1;5;Block;A;Begrüßung;Stimmkarten');
  });

  it('ignores a leftover built-in setting and drops an empty Material column', () => {
    const csv = buildWorkshopCsv(
      makeWorkshop({ items: [makeBlock({ title: 'A', notes: 'x' })], fields: [material], builtinFields: { material: { enabled: true } } as never }),
      LABELS_DE,
      'de',
    );
    expect(csv).not.toContain('Material');
  });
});

describe('buildWorkshopCsv — robustness against undefined template fields', () => {
  // Templates can produce items where notes/material/title are missing, or
  // metadata that lacks description/date. The CSV builder must not crash.
  // We type-cast the bad fields to `unknown` first to bypass TypeScript's
  // "required" assertions; the spec is about runtime defensiveness.

  it('item with missing notes/material + metadata with no description/date still exports', () => {
    const data = makeWorkshop({
      workshop: { ...makeWorkshop().workshop, date: null, startTime: null, description: '' },
    });
    // Strip optional string fields to simulate a sparse template.
    const sparse: WorkshopItem = {
      id: 'sparse',
      type: 'block',
      blockTypeId: null,
      title: 'Sparse',
      duration: 5,
      notes: undefined as unknown as string,
    };
    data.items = [sparse];
    const csv = buildWorkshopCsv(data, LABELS_DE, 'de');
    // All droppable columns (Breakout-Gruppe, Personen, Material, Notizen) are
    // empty across all data rows, so they are dropped. Header + data row
    // contain only the mandatory columns.
    const lines = splitLines(csv);
    const dataLine = lines.find((l) => /^1;/.test(l));
    expect(dataLine).toBeDefined();
    expect(dataLine).toBe('1;5;Block;Sparse');
    // Header is the line just before the data row.
    const headerIdx = lines.indexOf(dataLine!) - 1;
    expect(lines[headerIdx]).toBe('Nr.;Dauer (Min.);Typ;Titel');
    // No date/description in the sub-line — only the title remains.
    expect(csv).not.toContain(' — ');
  });

  it('person/blockType lookup miss leaves the cell empty instead of "undefined"', () => {
    const data: WorkshopData = makeWorkshop({
      blockTypes: [
        { id: 'present', name: 'Vortrag', color: '#000' },
        // Simulate a blockType entry with a missing name (template quirk).
        { id: 'ghost', name: undefined as unknown as string, color: '#000' },
      ],
      persons: [
        { id: 'p1', name: 'Anna', color: '#000' },
        { id: 'p2', name: undefined as unknown as string, color: '#000' },
      ],
      items: [
        {
          id: 'a',
          type: 'block',
          blockTypeId: 'present',
          title: 'Known',
          duration: 5,
          notes: '',
          personIds: ['p1'],
        },
        {
          id: 'b',
          type: 'block',
          blockTypeId: 'ghost',
          title: 'Ghost type',
          duration: 5,
          notes: '',
          personIds: ['p2'],
        },
        {
          id: 'c',
          type: 'block',
          blockTypeId: 'missing-id',
          title: 'Orphan type',
          duration: 5,
          notes: '',
        },
      ],
    });
    const csv = buildWorkshopCsv(data, LABELS_DE, 'de');
    // Personen column is kept (p1 = "Anna" is non-empty on row 1). All other
    // droppable columns are empty across all rows and therefore dropped.
    // Header: Nr.;Dauer (Min.);Typ;Titel;Personen
    expect(csv).toContain('1;5;Vortrag;Known;Anna');
    // "Ghost type" (blockTypeId is set but name is missing) → empty Typ cell.
    // "Orphan type" (blockTypeId is not in the map) → fallback localized "Block".
    // Their person cell is empty (not "undefined").
    expect(csv).toContain('2;5;;Ghost type;');
    expect(csv).toContain('3;5;Block;Orphan type;');
    expect(csv).not.toContain('undefined');
  });
});

describe('downloadWorkshopCsv', () => {
  it('triggers a download with a sanitized filename', () => {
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
      downloadWorkshopCsv('My Workshop!! 2026', 'x;y');
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      HTMLAnchorElement.prototype.click = originalClick;
    }

    expect(blob).not.toBeNull();
    expect(capturedFileName).toBe('My_Workshop___2026_workshop.csv');
  });
});

describe('buildWorkshopCsv — multiple days', () => {
  const twoDays = (): WorkshopData => {
    const data = makeWorkshop({ items: [makeBlock({ id: 'a', title: 'Auftakt', duration: 30 })] });
    return {
      ...data,
      workshop: { ...data.workshop, title: 'Retreat', description: 'Ankommen', date: '2026-10-12', startTime: '09:00' },
      days: [
        { id: 'd1', title: 'Montag' },
        {
          id: 'd2',
          description: 'Abschluss',
          date: '2026-10-13',
          startTime: '14:00',
          items: [
            makeBlock({ id: 'b', title: 'Bauen', duration: 45 }),
            makeBlock({ id: 'c', title: 'Zeigen', duration: 15, notes: 'Kurz' }),
          ],
        },
      ],
    };
  };

  it('lists the days below each other with headings and totals', () => {
    const lines = splitLines(buildWorkshopCsv(twoDays(), LABELS_DE, 'de'));

    expect(lines[0]).toBe('Retreat');
    expect(lines[2]).toBe('Montag — 2026-10-12 — 09:00');
    expect(lines[3]).toBe('Ankommen');
    expect(lines).toContain('Tag 2 — 2026-10-13 — 14:00');
    expect(lines).toContain('Abschluss');
    expect(lines).toContain('Summe: 30 Min.');
    expect(lines).toContain('Summe: 60 Min.');
    expect(lines[lines.length - 1]).toBe('Gesamt: 90 Min.');
  });

  it('computes times from the start of each day and numbers each day from 1', () => {
    const lines = splitLines(buildWorkshopCsv(twoDays(), LABELS_DE, 'de'));

    expect(lines.find((line) => line.includes('Auftakt'))?.startsWith('1;09:00;09:30;30;')).toBe(true);
    expect(lines.find((line) => line.includes('Bauen'))?.startsWith('1;14:00;14:45;45;')).toBe(true);
    expect(lines.find((line) => line.includes('Zeigen'))?.startsWith('2;14:45;15:00;15;')).toBe(true);
  });

  it('keeps the same columns on every day', () => {
    const lines = splitLines(buildWorkshopCsv(twoDays(), LABELS_DE, 'de'));
    const headers = lines.filter((line) => line.startsWith('Nr.;'));

    expect(headers).toHaveLength(2);
    expect(headers[0]).toBe(headers[1]);
    expect(headers[0]).toContain('Notizen');
    // A note on the second day keeps the column, so the first day has an empty cell there.
    expect(lines.find((line) => line.includes('Auftakt'))?.split(';')).toHaveLength(headers[0].split(';').length);
  });

  it('leaves the times empty on a day without a start time', () => {
    const data = twoDays();
    data.days![1].startTime = null;
    const lines = splitLines(buildWorkshopCsv(data, LABELS_DE, 'de'));

    expect(lines.find((line) => line.includes('Auftakt'))?.startsWith('1;09:00;09:30;')).toBe(true);
    expect(lines.find((line) => line.includes('Bauen'))?.startsWith('1;;;45;')).toBe(true);
  });

  it('still lists an empty day', () => {
    const data = twoDays();
    data.days![1] = { id: 'd2', title: 'Puffer' };
    const lines = splitLines(buildWorkshopCsv(data, LABELS_DE, 'de'));

    expect(lines).toContain('Puffer');
    expect(lines).toContain('Summe: 0 Min.');
    expect(lines[lines.length - 1]).toBe('Gesamt: 30 Min.');
  });

  it('leaves a single-day plan without day headings or subtotal', () => {
    const data = twoDays();
    delete data.days;
    const lines = splitLines(buildWorkshopCsv(data, LABELS_DE, 'de'));

    expect(lines[0]).toBe('Retreat — 2026-10-12 — 09:00');
    expect(lines[1]).toBe('Ankommen');
    expect(lines[2]).toBe('');
    expect(lines[lines.length - 1]).toBe('Gesamt: 30 Min.');
    expect(lines.some((line) => line.startsWith('Summe'))).toBe(false);
  });
});

describe('buildWorkshopCsv — own fields', () => {
  const fields = [
    { id: 'f-text', name: 'Ansprechperson', type: 'longtext' as const },
    { id: 'f-link', name: 'Unterlagen', type: 'link' as const },
    { id: 'f-file', name: 'Anhänge', type: 'file' as const },
    { id: 'f-empty', name: '=Leer', type: 'longtext' as const },
  ];
  const plan = () => makeWorkshop({
    fields,
    items: [
      makeBlock({
        title: 'Antrag A1',
        duration: 10,
        notes: 'Notiz',
        fieldValues: {
          'f-text': 'Alex',
          'f-link': [{ url: 'https://example.org/a1', label: 'Antragstext' }, { url: 'https://example.org/b' }],
          'f-file': [{ attachmentId: 'a1B2c3D4e5F6g7H8', name: 'A1.pdf', size: 1, mime: 'application/pdf' }],
        },
      }),
      makeGroup([makeBlock({ title: 'Kind', duration: 5, fieldValues: { 'f-text': 'Kim' } })], { title: 'TOP 1' }),
    ],
  });

  it('adds one column per field after the notes, named like the field', () => {
    const lines = splitLines(buildWorkshopCsv(plan(), LABELS_DE, 'de'));
    const header = lines.find((line) => line.startsWith('Nr.'))!;
    expect(header).toBe('Nr.;Dauer (Min.);Typ;Titel;Notizen;Ansprechperson;Unterlagen;Anhänge');
  });

  it('writes text as is, links as "label (url)" and files by name', () => {
    const lines = splitLines(buildWorkshopCsv(plan(), LABELS_DE, 'de'));
    expect(lines.find((line) => line.includes('Antrag A1'))).toBe(
      // The link cell contains the delimiter, so it is quoted.
      '1;10;Block;Antrag A1;Notiz;Alex;"Antragstext (https://example.org/a1); https://example.org/b";A1.pdf',
    );
    // Nested items carry their own values; empty cells stay empty.
    expect(lines.find((line) => line.includes('Kind'))).toBe('2.1;5;Block;Kind;;Kim;;');
  });

  it('drops a field column that is empty everywhere and neutralises formula-like names', () => {
    const data = plan();
    data.items[0].fieldValues = { 'f-empty': 'Lang' };
    data.items[1].children![0].fieldValues = undefined;
    const header = splitLines(buildWorkshopCsv(data, LABELS_DE, 'de')).find((line) => line.startsWith('Nr.'))!;
    expect(header).toBe("Nr.;Dauer (Min.);Typ;Titel;Notizen;'=Leer");
  });
});
