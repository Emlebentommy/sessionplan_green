/**
 * Datenformat-Umstellung (wave 6) on the client: src/lib/plan-upgrade.ts.
 * The golden fixtures are shared with the PHP side (tests/api/fixtures/plan-upgrade/);
 * tests/api/plan-upgrade.test.ts additionally compares both languages on random plans.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import {
  LEGACY_LIBRARY_MATERIAL,
  MATERIAL_FIELD_ID,
  asciiTrim,
  codePointLength,
  isLibraryMaterial,
  normaliseSpace,
  planNeedsUpgrade,
  upgradeLibraryItem,
  upgradePlanData,
  upgradePlanDataWithReport,
} from '@/lib/plan-upgrade';
import { normalizeInboundPlan } from '@/lib/workshopUtils';
import { readUnsavedEdits, stashUnsavedEdits } from '@/lib/unsavedSessionEdits';
import { createEmptyWorkshop, type WorkshopData } from '@/types/workshop';
import { randomUpgradeCase, seededRandom } from './plan-upgrade-random';

const FIXTURES = 'tests/api/fixtures/plan-upgrade';
const fixtures = readdirSync(FIXTURES)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(`${FIXTURES}/${f}`, 'utf8')));

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Path → item object for every item of a plan (items, days, children). */
const itemsByPath = (data: Obj): Map<string, Obj> => {
  const out = new Map<string, Obj>();
  const walk = (items: unknown, path: string) => {
    if (!Array.isArray(items)) return;
    items.forEach((item, i) => {
      if (!isObj(item)) return;
      out.set(`${path}/${i}`, item);
      if ('children' in item) walk(item.children, `${path}/${i}/c`);
    });
  };
  walk(data.items, 'i');
  if (Array.isArray(data.days)) data.days.forEach((day, d) => isObj(day) && walk(day.items, `d${d}`));
  return out;
};

describe('plan upgrade: golden fixtures (shared with PHP)', () => {
  it('has fixtures', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(15);
  });

  it.each(fixtures.map((fx) => [fx.name, fx]))('%s', (_name, fx) => {
    const input = structuredClone(fx.input);
    const { data, report } = upgradePlanDataWithReport(input, fx.options ?? {});
    expect(data).toEqual(fx.expected);
    expect(report).toEqual(fx.report);
    expect(input).toEqual(fx.input); // never mutates its input
    // Idempotent: the upgraded data comes back as the same object.
    expect(upgradePlanData(data, fx.options ?? {})).toBe(data);
  });
});

describe('plan upgrade: properties (seeded random legacy plans)', () => {
  it('keeps every displayable material value, removes the legacy shape and is idempotent', () => {
    const rnd = seededRandom(4711);
    for (let run = 0; run < 300; run++) {
      const { input, options } = randomUpgradeCase(rnd);
      const before = structuredClone(input);
      const { data, report } = upgradePlanDataWithReport(input, options);
      const context = JSON.stringify({ input: before, options });
      expect(input, context).toEqual(before);
      const out = data as Obj;
      const after = itemsByPath(out);
      const enabled = isObj(before.builtinFields) && isObj(before.builtinFields.material) && before.builtinFields.material.enabled === true;
      for (const [path, item] of itemsByPath(before)) {
        const upgraded = after.get(path);
        expect(upgraded, context).toBeDefined();
        expect('material' in upgraded!, context).toBe(false);
        const raw = item.material;
        const text = typeof raw === 'string' ? raw : typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : null;
        if (text === null || asciiTrim(text) === '') continue;
        if (!enabled && options.dropLibraryMaterial && isLibraryMaterial(text)) continue;
        if (report.materialTarget === 'notes') {
          expect(String(upgraded!.notes), context).toContain(`Material: ${text}`);
        } else {
          const values = upgraded!.fieldValues as Obj;
          expect(String(values[report.materialFieldId!]), context).toContain(text);
        }
      }
      expect(isObj(out.builtinFields) && 'material' in out.builtinFields, context).toBe(false);
      if (Array.isArray(out.fields)) {
        expect(out.fields.some((f) => isObj(f) && f.type === 'text'), context).toBe(false);
        const countBefore = Array.isArray(before.fields) ? before.fields.length : 0;
        expect(out.fields.length, context).toBeLessThanOrEqual(Math.max(countBefore, options.maxFields));
      }
      expect(planNeedsUpgrade(data), context).toBe(false);
      expect(upgradePlanData(data, options), context).toBe(data);
    }
  });
});

describe('plan upgrade: helpers', () => {
  it('trims and normalises only ASCII whitespace', () => {
    expect(asciiTrim(' \t\n x y \r\f\u000b')).toBe('x y');
    expect(asciiTrim('\u00a0x\u00a0')).toBe('\u00a0x\u00a0');
    expect(normaliseSpace('  Kaffee,\n\n  Tee ')).toBe('Kaffee, Tee');
    expect(isLibraryMaterial('  Kaffee,\tTee\n')).toBe(true);
    expect(isLibraryMaterial('kaffee, tee')).toBe(false);
  });

  it('LEGACY_LIBRARY_MATERIAL are exactly the material texts of the built-in library v1 and v2 (de/en)', () => {
    const found = new Set<string>();
    const walk = (items: unknown) => {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (!isObj(item)) continue;
        if (typeof item.material === 'string' && item.material.trim()) found.add(normaliseSpace(item.material));
        walk(item.children);
      }
    };
    for (const file of ['defaultLibrary.v1.json', 'defaultLibrary.v1.en.json', 'defaultLibrary.v2.json', 'defaultLibrary.v2.en.json']) {
      const lib = JSON.parse(readFileSync(`public/data/${file}`, 'utf8'));
      for (const block of lib.blocks ?? []) walk([block.item]);
      for (const template of lib.templates ?? []) {
        walk(template.data?.items);
        for (const day of template.data?.days ?? []) walk(day.items);
      }
    }
    expect([...found].sort()).toEqual([...LEGACY_LIBRARY_MATERIAL].sort());
  });

  it('LEGACY_LIBRARY_MATERIAL equals SP_LEGACY_LIBRARY_MATERIAL in api/_lib/plan_upgrade.php', () => {
    const php = readFileSync('api/_lib/plan_upgrade.php', 'utf8');
    const list = /const SP_LEGACY_LIBRARY_MATERIAL = \[([\s\S]*?)\];/.exec(php)?.[1] ?? '';
    const fromPhp = [...list.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map(([, s]) => s.replace(/\\'/g, "'"));
    expect(fromPhp).toEqual([...LEGACY_LIBRARY_MATERIAL]);
  });

  it('upgradeLibraryItem moves material of the item and its children into material-field and keeps library texts', () => {
    const item = {
      id: 'x',
      type: 'group',
      title: 'G',
      notes: '',
      material: 'Stimmkarten',
      children: [{ id: 'c', type: 'block', title: 'C', notes: '', material: 'Beamer', fieldValues: { [MATERIAL_FIELD_ID]: 'Kabel' } }],
    };
    const upgraded = upgradeLibraryItem(item);
    expect(upgraded).toEqual({
      id: 'x',
      type: 'group',
      title: 'G',
      notes: '',
      fieldValues: { [MATERIAL_FIELD_ID]: 'Stimmkarten' },
      children: [{ id: 'c', type: 'block', title: 'C', notes: '', fieldValues: { [MATERIAL_FIELD_ID]: 'Kabel\n\nBeamer' } }],
    });
    expect(item.material).toBe('Stimmkarten'); // input untouched
    expect(upgradeLibraryItem(upgraded)).toBe(upgraded);
    const empty = { id: 'y', type: 'block', title: 'Y', notes: '', material: '  ' };
    expect(upgradeLibraryItem(empty)).toEqual({ id: 'y', type: 'block', title: 'Y', notes: '' });
  });

  it('normalizeInboundPlan returns current plans unchanged (same object) and upgrades legacy ones', () => {
    const plan: WorkshopData = { ...createEmptyWorkshop(), items: [] };
    expect(normalizeInboundPlan(plan)).toBe(plan);
    const legacy = {
      ...createEmptyWorkshop(),
      builtinFields: { material: { enabled: true } },
      items: [{ id: 'a', type: 'block', blockTypeId: null, title: 'A', duration: -5, notes: '', material: 'Beamer' }],
    } as unknown as WorkshopData;
    const out = normalizeInboundPlan(legacy);
    expect(out.items[0].duration).toBe(0);
    expect(out.items[0].fieldValues).toEqual({ [MATERIAL_FIELD_ID]: 'Beamer' });
    expect(out.fields).toEqual([{ id: MATERIAL_FIELD_ID, name: 'Material', type: 'longtext', width: 'half' }]);
    expect(out.builtinFields).toEqual({ notes: { width: 'half' } });
  });

  it('passes maxFields through (fields hidden from the reader count)', () => {
    const legacy = {
      ...createEmptyWorkshop(),
      fields: [{ id: 'f', name: 'F', type: 'longtext' }],
      items: [{ id: 'a', type: 'block', blockTypeId: null, title: 'A', duration: 5, notes: '', material: 'Beamer' }],
    } as unknown as WorkshopData;
    const out = normalizeInboundPlan(legacy, { maxFields: 1 });
    expect(out.items[0].notes).toBe('Material: Beamer');
    expect(out.fields).toHaveLength(1);
  });

  it('finds the target id in linear time (crafted snapshot with 20 000 link fields named material-field-N)', () => {
    const fields = Array.from({ length: 20_000 }, (_, i) => ({
      id: i === 0 ? MATERIAL_FIELD_ID : `${MATERIAL_FIELD_ID}-${i + 1}`,
      name: 'L',
      type: 'link',
    }));
    const start = performance.now();
    const { report } = upgradePlanDataWithReport({ fields, items: [{ id: 'a', material: 'x' }] }, { maxFields: 100_000 });
    expect(report.materialFieldId).toBe(`${MATERIAL_FIELD_ID}-20001`);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('never lets an existing text field grow above 100 000 characters (code points) and skips reserved ids', () => {
    const long = 'a'.repeat(99_990);
    const { data, report } = upgradePlanDataWithReport(
      {
        fields: [{ id: MATERIAL_FIELD_ID, name: 'Material', type: 'longtext' }],
        items: [{ id: 'a', material: 'Beamer und Kabel', fieldValues: { [MATERIAL_FIELD_ID]: long } }],
      },
      {},
    );
    expect(report.materialFieldId).toBe(`${MATERIAL_FIELD_ID}-2`);
    expect(data.items[0].fieldValues).toEqual({ [MATERIAL_FIELD_ID]: long, [`${MATERIAL_FIELD_ID}-2`]: 'Beamer und Kabel' });
    // 49 999 emoji are 99 998 UTF-16 units but 49 999 characters: appending 49 999 more still fits.
    const emoji = '🎤'.repeat(49_999);
    expect(codePointLength(emoji)).toBe(49_999);
    const fits = upgradePlanDataWithReport({
      fields: [{ id: MATERIAL_FIELD_ID, name: 'Material', type: 'longtext' }],
      items: [{ id: 'a', material: 'b'.repeat(49_999), fieldValues: { [MATERIAL_FIELD_ID]: emoji } }],
    });
    expect(fits.report.materialFieldId).toBe(MATERIAL_FIELD_ID);
    expect(codePointLength(fits.data.items[0].fieldValues[MATERIAL_FIELD_ID])).toBe(100_000);
    const reserved = upgradePlanDataWithReport(
      { fields: [], items: [{ id: 'a', material: 'Beamer' }] },
      { reservedIds: [MATERIAL_FIELD_ID] },
    );
    expect(reserved.report.materialFieldId).toBe(`${MATERIAL_FIELD_ID}-2`);
  });
});

describe('plan upgrade: the unsaved-edits stash', () => {
  it('upgrades a stash written by an older version of the app before it is replayed', () => {
    const legacy = {
      ...createEmptyWorkshop(),
      items: [{ id: 'a', type: 'block', blockTypeId: null, title: 'A', duration: 5, notes: '', material: 'Pinnwand' }],
    } as unknown as WorkshopData;
    stashUnsavedEdits('s1', { userId: 7, data: legacy, baseVersion: 3, commitId: null });
    const stash = readUnsavedEdits('s1', 7)!;
    expect(stash.baseVersion).toBe(3);
    expect(stash.data.items[0]).not.toHaveProperty('material');
    expect(stash.data.items[0].fieldValues).toEqual({ [MATERIAL_FIELD_ID]: 'Pinnwand' });
    expect(readUnsavedEdits('s1', 8)).toBeNull();
  });
});
