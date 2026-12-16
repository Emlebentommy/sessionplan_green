import { describe, expect, it } from 'vitest';
import {
  addField,
  builtinCellWidths,
  canAddField,
  countItemsWithMaterial,
  fieldWidthChoice,
  getBuiltinFieldWidth,
  isFieldWidth,
  isMaterialEnabled,
  itemHasMaterial,
  ownCellWidth,
  sanitizeBuiltinFields,
  setBuiltinFieldSettings,
  canChangeFieldType,
  collectAttachmentIds,
  createPlanField,
  fileKind,
  filterFieldValuesForPlan,
  formatFieldValueForCsv,
  formatFileSize,
  getFieldValue,
  getFileValues,
  getLinkValues,
  getPlanFields,
  getTextValue,
  hasAnyFieldValue,
  hasAttachmentValues,
  hasFieldValue,
  linkText,
  MAX_FIELD_NAME_LENGTH,
  MAX_LINKS,
  MAX_TEXT_LENGTH,
  moveField,
  normalizeLinkValue,
  normalizeUrlInput,
  removeField,
  sanitizePlanFields,
  setFieldValue,
  stripAttachmentValues,
  stripItemAttachments,
  updateField,
  withFieldValue,
} from '@/lib/plan-fields';
import { MAX_FIELDS, type AttachmentRef, type PlanField, type WorkshopData } from '@/types/workshop';
import { isBlankItem } from '@/lib/workshopUtils';
import { makeBlock, makeBreakout, makeGroup, makeWorkshop } from './test-helpers';

const text: PlanField = { id: 'f-text', name: 'Ansprechperson', type: 'text' };
const long: PlanField = { id: 'f-long', name: 'Antragstext', type: 'longtext' };
const links: PlanField = { id: 'f-link', name: 'Unterlagen', type: 'link' };
const files: PlanField = { id: 'f-file', name: 'Anhänge', type: 'file' };
const pdf: AttachmentRef = { attachmentId: 'a1B2c3D4e5F6g7H8', name: 'Antrag.pdf', size: 48213, mime: 'application/pdf' };

/** A two-day plan with values of every field type, also in groups and breakout rooms. */
const multiDayPlan = (): WorkshopData => {
  const values = {
    [text.id]: 'Alex',
    [links.id]: [{ url: 'https://example.org/a', label: 'A' }],
    [files.id]: [pdf],
  };
  return makeWorkshop({
    fields: [text, long, links, files],
    items: [
      makeBlock({ id: 'b1', fieldValues: values }),
      makeGroup([makeBlock({ id: 'b2', fieldValues: { [text.id]: 'Kim' } })], { id: 'g1', fieldValues: { [long.id]: 'Lang' } }),
    ],
    days: [
      { id: 'day-1' },
      {
        id: 'day-2',
        items: [makeBreakout([makeBlock({ id: 'b3', laneIndex: 1, fieldValues: { [files.id]: [pdf], [text.id]: 'Raum' } })], { id: 'br1' })],
      },
    ],
  });
};

const itemsOfAllDays = (data: WorkshopData) => {
  const walk = (items: WorkshopData['items']): WorkshopData['items'] =>
    items.flatMap((item) => [item, ...walk(item.children ?? [])]);
  return [...walk(data.items), ...(data.days ?? []).flatMap((day) => walk(day.items ?? []))];
};

describe('field definitions', () => {
  it('reads no fields from older plans', () => {
    expect(getPlanFields(makeWorkshop())).toEqual([]);
    expect(getPlanFields({ fields: [text] })).toEqual([text]);
  });

  it('adds fields with a clamped name, up to the limit', () => {
    const field = createPlanField(`  ${'x'.repeat(80)}  `, 'link');
    expect(field.name).toHaveLength(MAX_FIELD_NAME_LENGTH);
    expect(field.id).toBeTruthy();

    let plan = makeWorkshop();
    plan = addField(plan, field);
    expect(getPlanFields(plan)).toEqual([field]);
    // Same ID or empty name: unchanged.
    expect(addField(plan, field)).toBe(plan);
    expect(addField(plan, { id: 'x', name: '   ', type: 'text' })).toBe(plan);

    for (let i = getPlanFields(plan).length; i < MAX_FIELDS; i += 1) plan = addField(plan, createPlanField(`F${i}`, 'text'));
    expect(canAddField(plan)).toBe(false);
    expect(addField(plan, createPlanField('Zu viel', 'text'))).toBe(plan);
  });

  it('renames and changes only text ↔ longtext', () => {
    const plan = makeWorkshop({ fields: [text, links] });
    expect(getPlanFields(updateField(plan, text.id, { name: 'Kontakt', type: 'longtext' }))[0]).toEqual({ ...text, name: 'Kontakt', type: 'longtext' });
    // An empty name keeps the old one; links stay links.
    expect(getPlanFields(updateField(plan, links.id, { name: ' ', type: 'text' }))[1]).toEqual(links);
    expect(canChangeFieldType('longtext', 'text')).toBe(true);
    expect(canChangeFieldType('file', 'link')).toBe(false);
    expect(updateField(plan, 'unknown', { name: 'X' })).toBe(plan);
  });

  it('moves a field within the list', () => {
    const plan = makeWorkshop({ fields: [text, long, links] });
    expect(getPlanFields(moveField(plan, links.id, 0)).map((f) => f.id)).toEqual([links.id, text.id, long.id]);
    expect(getPlanFields(moveField(plan, text.id, 99)).map((f) => f.id)).toEqual([long.id, links.id, text.id]);
    expect(moveField(plan, text.id, 0)).toBe(plan);
  });

  it('removes a field with its values from every item of every day', () => {
    const plan = multiDayPlan();
    const without = removeField(plan, text.id);
    expect(getPlanFields(without).map((f) => f.id)).toEqual([long.id, links.id, files.id]);
    for (const item of itemsOfAllDays(without)) {
      expect(item.fieldValues?.[text.id]).toBeUndefined();
    }
    // Other values stay; an item left without values loses the key.
    expect(without.items[0].fieldValues?.[links.id]).toEqual([{ url: 'https://example.org/a', label: 'A' }]);
    expect(without.items[1].children?.[0]).not.toHaveProperty('fieldValues');
    expect(without.days?.[1].items?.[0].children?.[0].fieldValues).toEqual({ [files.id]: [pdf] });
    // The last field takes the key along.
    const empty = [long.id, links.id, files.id].reduce(removeField, without);
    expect(empty).not.toHaveProperty('fields');
  });
});

describe('field values', () => {
  it('reads values only in the shape of their field', () => {
    const item = makeBlock({ fieldValues: { [text.id]: 'Alex', [links.id]: 'kein Link', [files.id]: [pdf] } });
    expect(getTextValue(item, text)).toBe('Alex');
    expect(getFieldValue(item, links)).toBeUndefined();
    expect(getLinkValues(item, links)).toEqual([]);
    expect(getFileValues(item, files)).toEqual([pdf]);
    // text ↔ longtext share the shape.
    expect(getTextValue(item, { ...text, type: 'longtext' })).toBe('Alex');
  });

  it('never hands out links other than http(s), whatever the stored data says', () => {
    // Server plans and snapshot links are not sanitised on the way in.
    const item = makeBlock({
      fieldValues: {
        [links.id]: [
          { url: 'javascript:alert(1)', label: 'Agenda' },
          { url: 'https://example.org', label: 'Beispiel' },
          { url: 'data:text/html,<script>alert(1)</script>' },
          { url: ' JAVASCRIPT:alert(1)' },
        ],
      },
    });
    expect(getLinkValues(item, links)).toEqual([{ url: 'https://example.org', label: 'Beispiel' }]);
    const safe = makeBlock({ fieldValues: { [links.id]: [{ url: 'https://a.de' }] } });
    // Unchanged lists keep their identity (no new array per render).
    expect(getLinkValues(safe, links)).toBe(safe.fieldValues![links.id]);
  });

  it('stores no empty values', () => {
    expect(withFieldValue(undefined, text.id, 'x')).toEqual({ [text.id]: 'x' });
    expect(withFieldValue({ [text.id]: 'x' }, text.id, '')).toBeUndefined();
    expect(withFieldValue({ [text.id]: 'x', [links.id]: [] }, links.id, [])).toEqual({ [text.id]: 'x' });
    expect(setFieldValue(makeBlock(), files.id, [pdf])).toEqual({ fieldValues: { [files.id]: [pdf] } });
  });

  it('counts an item with field values as not blank (its deletion offers Undo)', () => {
    expect(isBlankItem(makeBlock({ title: '' }))).toBe(true);
    expect(isBlankItem(makeBlock({ title: '', fieldValues: { [text.id]: 'Alex' } }))).toBe(false);
    expect(isBlankItem(makeBlock({ title: '', fieldValues: { [text.id]: ' ' } }))).toBe(true);
  });

  it('tells filled values apart', () => {
    expect(hasFieldValue('  ')).toBe(false);
    expect(hasFieldValue('a')).toBe(true);
    expect(hasFieldValue([])).toBe(false);
    expect(hasFieldValue([pdf])).toBe(true);
    expect(hasAnyFieldValue(makeBlock({ fieldValues: { a: ' ' } }))).toBe(false);
    expect(hasAnyFieldValue(makeBlock({ fieldValues: { a: [pdf] } }))).toBe(true);
  });

  it('normalises typed addresses and shows links by label or host', () => {
    expect(normalizeUrlInput(' example.org/x ')).toBe('https://example.org/x');
    expect(normalizeUrlInput('http://a.de')).toBe('http://a.de');
    expect(normalizeUrlInput('javascript:alert(1)')).toBeNull();
    expect(normalizeUrlInput('mailto:a@b.de')).toBeNull();
    expect(normalizeUrlInput('   ')).toBeNull();
    // The scheme in lower case (canonical schema "^https?://", MCP round trip); the rest as typed.
    expect(normalizeUrlInput('HTTPS://Example.org/Agenda')).toBe('https://Example.org/Agenda');
    expect(normalizeUrlInput('Http://a.de')).toBe('http://a.de');
    expect(normalizeLinkValue({ url: ' HTTPS://Example.org/x ', label: 'X' })).toEqual({ url: 'https://Example.org/x', label: 'X' });
    expect(normalizeLinkValue({ url: 'FTP://example.org' })).toBeNull();
    expect(linkText({ url: 'https://www.example.org/x' })).toBe('example.org');
    expect(linkText({ url: 'https://example.org', label: 'Beispiel' })).toBe('Beispiel');
  });

  it('formats file sizes and kinds', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(48213)).toBe('47 KB');
    expect(formatFileSize(1.5 * 1024 * 1024, 'de')).toBe('1,5 MB');
    expect(formatFileSize(1.5 * 1024 * 1024, 'en')).toBe('1.5 MB');
    expect(fileKind('Liste.CSV')).toBe('spreadsheet');
    expect(fileKind('foto.jpeg')).toBe('image');
    expect(fileKind('ohne-endung')).toBe('other');
  });
});

describe('attachments', () => {
  it('collects the file IDs of all days', () => {
    expect(collectAttachmentIds(multiDayPlan())).toEqual([pdf.attachmentId]);
    expect(hasAttachmentValues(multiDayPlan())).toBe(true);
    expect(hasAttachmentValues(makeWorkshop())).toBe(false);
  });

  it('strips file values everywhere and keeps the rest', () => {
    const stripped = stripAttachmentValues(multiDayPlan());
    expect(hasAttachmentValues(stripped)).toBe(false);
    expect(getPlanFields(stripped)).toHaveLength(4);
    expect(stripped.items[0].fieldValues).toEqual({
      [text.id]: 'Alex',
      [links.id]: [{ url: 'https://example.org/a', label: 'A' }],
    });
    expect(stripped.days?.[1].items?.[0].children?.[0].fieldValues).toEqual({ [text.id]: 'Raum' });
    // Nothing to strip: the same plan.
    const plain = makeWorkshop();
    expect(stripAttachmentValues(plain)).toBe(plain);
  });

  it('strips files of library items at every depth', () => {
    const group = makeGroup([makeBlock({ fieldValues: { [files.id]: [pdf] } })], { fieldValues: { [files.id]: [pdf], [text.id]: 'x' } });
    const stripped = stripItemAttachments(group);
    expect(stripped.fieldValues).toEqual({ [text.id]: 'x' });
    expect(stripped.children?.[0]).not.toHaveProperty('fieldValues');
  });
});

describe('sanitizePlanFields (import)', () => {
  it('drops unknown fields, wrong shapes and files, and clamps values', () => {
    const plan = makeWorkshop({
      fields: [{ ...text, name: ` ${'n'.repeat(70)} ` }, links, files],
      items: [
        makeBlock({
          id: 'b1',
          fieldValues: {
            [text.id]: 'x'.repeat(MAX_TEXT_LENGTH + 10),
            [links.id]: [
              { url: 'https://ok.example', label: '  OK  ' },
              { url: 'javascript:alert(1)' },
              { label: 'ohne url' },
              ...Array.from({ length: MAX_LINKS + 5 }, (_, i) => ({ url: `https://example.org/${i}` })),
            ],
            [files.id]: [pdf],
            unknown: 'weg',
          } as never,
        }),
        makeBlock({ id: 'b2', fieldValues: { [text.id]: 42 } as never }),
      ],
    });
    const clean = sanitizePlanFields(plan);
    expect(getPlanFields(clean)[0].name).toHaveLength(MAX_FIELD_NAME_LENGTH);
    const values = clean.items[0].fieldValues!;
    expect(Object.keys(values).sort()).toEqual([links.id, text.id].sort());
    expect(values[text.id]).toHaveLength(MAX_TEXT_LENGTH);
    const kept = values[links.id] as { url: string; label?: string }[];
    expect(kept).toHaveLength(MAX_LINKS);
    expect(kept[0]).toEqual({ url: 'https://ok.example', label: 'OK' });
    expect(clean.items[1]).not.toHaveProperty('fieldValues');
  });

  it('keeps files when asked to', () => {
    const plan = makeWorkshop({ fields: [files], items: [makeBlock({ fieldValues: { [files.id]: [{ ...pdf, extra: 1 } as AttachmentRef] } })] });
    expect(sanitizePlanFields(plan, { keepAttachments: true }).items[0].fieldValues).toEqual({ [files.id]: [pdf] });
  });
});

describe('library and export', () => {
  it('keeps only values of fields the target plan has, never files', () => {
    const item = makeGroup([makeBlock({ fieldValues: { [text.id]: 'Kind', [links.id]: [{ url: 'https://x.de' }] } })], {
      fieldValues: { [text.id]: 'Gruppe', [files.id]: [pdf], fremd: 'x' },
    });
    const target = [{ ...text, type: 'longtext' as const }, files];
    const filtered = filterFieldValuesForPlan(item, target);
    expect(filtered.fieldValues).toEqual({ [text.id]: 'Gruppe' });
    expect(filtered.children?.[0].fieldValues).toEqual({ [text.id]: 'Kind' });
    expect(filterFieldValuesForPlan(item, []).fieldValues).toBeUndefined();
  });

  it('formats values as CSV cells', () => {
    expect(formatFieldValueForCsv(text, 'Alex')).toBe('Alex');
    expect(formatFieldValueForCsv(links, [{ url: 'https://a.de', label: 'A' }, { url: 'https://b.de' }])).toBe('A (https://a.de); https://b.de');
    expect(formatFieldValueForCsv(files, [pdf, { ...pdf, name: 'Liste.xlsx' }])).toBe('Antrag.pdf, Liste.xlsx');
    expect(formatFieldValueForCsv(links, 'falsch')).toBe('');
    expect(formatFieldValueForCsv(text, undefined)).toBe('');
  });
});

describe('field widths', () => {
  it('creates, adds and updates fields with a width; automatic stores none', () => {
    expect(createPlanField('Redner*in', 'text', { width: 'half' })).toMatchObject({ name: 'Redner*in', type: 'text', width: 'half' });
    expect(createPlanField('Redner*in', 'text', { width: 'auto' })).not.toHaveProperty('width');
    expect(createPlanField('Redner*in', 'text', { width: 'quarter' as never })).not.toHaveProperty('width');

    let plan = addField(makeWorkshop(), { ...text, width: 'third' });
    expect(getPlanFields(plan)[0]).toEqual({ ...text, width: 'third' });
    plan = addField(plan, { ...long, width: 'quarter' as never });
    expect(getPlanFields(plan)[1]).toEqual(long);

    plan = updateField(plan, text.id, { width: 'full' });
    expect(getPlanFields(plan)[0].width).toBe('full');
    // A rename alone keeps the width.
    plan = updateField(plan, text.id, { name: 'Kontakt' });
    expect(getPlanFields(plan)[0]).toEqual({ ...text, name: 'Kontakt', width: 'full' });
    // Unknown widths are ignored, automatic (auto / null / undefined) removes the key.
    expect(getPlanFields(updateField(plan, text.id, { width: 'quarter' as never }))[0].width).toBe('full');
    for (const width of ['auto', null, undefined] as const) {
      expect(getPlanFields(updateField(plan, text.id, { width }))[0]).not.toHaveProperty('width');
    }
  });

  it('keeps valid widths on import and drops unknown ones', () => {
    const plan = makeWorkshop({ fields: [{ ...text, width: 'half' }, { ...long, width: 'auto' as never }, { ...links, width: 3 as never }] });
    expect(getPlanFields(sanitizePlanFields(plan))).toEqual([{ ...text, width: 'half' }, long, links]);
  });

  it('tells widths and form choices apart', () => {
    expect(isFieldWidth('third')).toBe(true);
    expect(isFieldWidth('auto')).toBe(false);
    expect(fieldWidthChoice('half')).toBe('half');
    expect(fieldWidthChoice(undefined)).toBe('auto');
    expect(fieldWidthChoice('quarter')).toBe('auto');
  });

  it('sizes own fields on the cards: the chosen width, else long text across and the rest as wide as its content', () => {
    expect(ownCellWidth(text)).toBe('content');
    expect(ownCellWidth(links)).toBe('content');
    expect(ownCellWidth(files)).toBe('content');
    expect(ownCellWidth(long)).toBe('full');
    expect(ownCellWidth({ ...long, width: 'half' })).toBe('half');
    expect(ownCellWidth({ ...text, width: 'third' })).toBe('third');
    expect(ownCellWidth({ ...text, width: 'quarter' as never })).toBe('content');
  });

  it('sizes notes and material: automatic pair as halves, a single one across, chosen widths as they are', () => {
    const on = { shown: true };
    const off = { shown: false };
    expect(builtinCellWidths(on, on)).toEqual({ notes: 'half', material: 'half', materialAlignEnd: true });
    expect(builtinCellWidths(on, off)).toEqual({ notes: 'full', material: 'full', materialAlignEnd: true });
    expect(builtinCellWidths(off, on)).toEqual({ notes: 'full', material: 'full', materialAlignEnd: true });
    expect(builtinCellWidths({ shown: true, width: 'third' }, on)).toEqual({ notes: 'third', material: 'full', materialAlignEnd: true });
    expect(builtinCellWidths(on, { shown: true, width: 'half' })).toEqual({ notes: 'full', material: 'half', materialAlignEnd: false });
    expect(builtinCellWidths({ shown: true, width: 'bogus' }, on)).toEqual({ notes: 'half', material: 'half', materialAlignEnd: true });
  });
});

describe('built-in fields (notes, material)', () => {
  it('has material off unless it is switched on, also in plans from before the setting', () => {
    expect(isMaterialEnabled(makeWorkshop())).toBe(false);
    expect(isMaterialEnabled(makeWorkshop({ builtinFields: { material: {} } }))).toBe(false);
    expect(isMaterialEnabled(makeWorkshop({ builtinFields: { material: { enabled: 'yes' as never } } }))).toBe(false);
    expect(isMaterialEnabled(makeWorkshop({ builtinFields: { material: { enabled: true } } }))).toBe(true);
  });

  it('switches material on and off and stores only non-defaults', () => {
    const plan = makeWorkshop({ items: [makeBlock({ id: 'b1', material: 'Stimmkarten' })] });
    const on = setBuiltinFieldSettings(plan, 'material', { enabled: true });
    expect(on.builtinFields).toEqual({ material: { enabled: true } });
    // Values stay in the items either way.
    expect(on.items[0].material).toBe('Stimmkarten');
    const off = setBuiltinFieldSettings(on, 'material', { enabled: false });
    expect(off).toEqual(plan);
    expect(off).not.toHaveProperty('builtinFields');
    // Notes cannot be switched off.
    expect(setBuiltinFieldSettings(plan, 'notes', { enabled: false })).toBe(plan);
    // Nothing changes: the same plan.
    expect(setBuiltinFieldSettings(on, 'material', { enabled: true })).toBe(on);
  });

  it('sets and resets widths of notes and material, keeping the other settings', () => {
    let plan = setBuiltinFieldSettings(makeWorkshop(), 'notes', { width: 'half' });
    plan = setBuiltinFieldSettings(plan, 'material', { enabled: true, width: 'third' });
    expect(plan.builtinFields).toEqual({ notes: { width: 'half' }, material: { enabled: true, width: 'third' } });
    expect(getBuiltinFieldWidth(plan, 'notes')).toBe('half');
    expect(getBuiltinFieldWidth(plan, 'material')).toBe('third');
    expect(setBuiltinFieldSettings(plan, 'notes', { width: 'quarter' as never })).toBe(plan);
    plan = setBuiltinFieldSettings(plan, 'notes', { width: 'auto' });
    expect(plan.builtinFields).toEqual({ material: { enabled: true, width: 'third' } });
    plan = setBuiltinFieldSettings(plan, 'material', { width: null });
    expect(plan.builtinFields).toEqual({ material: { enabled: true } });
    expect(getBuiltinFieldWidth(makeWorkshop({ builtinFields: { notes: { width: 'bogus' as never } } }), 'notes')).toBeUndefined();
  });

  it('cleans the settings of an import: known keys, enabled only as true, valid widths', () => {
    expect(sanitizeBuiltinFields(undefined)).toBeUndefined();
    expect(sanitizeBuiltinFields(null)).toBeUndefined();
    expect(sanitizeBuiltinFields([])).toBeUndefined();
    expect(sanitizeBuiltinFields({ notes: { width: 'half', hidden: true }, material: { enabled: true, width: 'full' }, foo: 1 })).toEqual({
      notes: { width: 'half' },
      material: { enabled: true, width: 'full' },
    });
    expect(sanitizeBuiltinFields({ notes: { width: 'quarter' }, material: { enabled: 'true', width: null } })).toBeUndefined();
    expect(sanitizeBuiltinFields({ material: { enabled: false, width: 'half' } })).toEqual({ material: { width: 'half' } });

    const imported = sanitizePlanFields(makeWorkshop({ builtinFields: { material: { enabled: true, foo: 1 } as never, notes: 'x' as never } }));
    expect(imported.builtinFields).toEqual({ material: { enabled: true } });
    expect(sanitizePlanFields(makeWorkshop({ builtinFields: null as never }))).not.toHaveProperty('builtinFields');
  });

  it('counts material on all days and levels, also while it is switched off', () => {
    const plan = makeWorkshop({
      items: [
        makeBlock({ material: 'Stimmkarten' }),
        makeBlock({ material: '   ' }),
        makeGroup([makeBlock({ material: 'Mikrofon' })]),
      ],
      days: [{ id: 'day-1' }, { id: 'day-2', items: [makeBreakout([makeBlock({ laneIndex: 0, material: 'Flipchart' })])] }],
    });
    expect(countItemsWithMaterial(plan)).toBe(3);
    expect(itemHasMaterial(makeGroup([makeBlock({ material: 'Mikrofon' })]))).toBe(true);
    expect(itemHasMaterial(makeBlock({ material: ' ' }))).toBe(false);
  });

  it('keeps an item with hidden material from being blank (deleting it offers Undo)', () => {
    expect(isBlankItem(makeBlock({ title: '', material: 'Stimmkarten' }))).toBe(false);
  });
});
