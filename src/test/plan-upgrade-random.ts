/**
 * Seeded random plans in the legacy shape for the property tests of the plan
 * upgrade (src/test/planUpgrade.test.ts and the cross-language parity test
 * tests/api/plan-upgrade.test.ts, which runs the same inputs through PHP).
 * Covers days, nesting, material on/off with widths, library texts with odd
 * whitespace, numbers, malformed values, 0–22 fields with colliding ids and
 * the type `text`.
 */
import { LEGACY_LIBRARY_MATERIAL } from '@/lib/plan-upgrade';

/** mulberry32: small deterministic PRNG. */
export const seededRandom = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export interface RandomUpgradeCase {
  input: Record<string, unknown>;
  options: { maxFields: number; dropLibraryMaterial: boolean; reservedIds?: string[] };
}

const WIDTHS = ['full', 'half', 'third', 'auto', undefined, 7];
const FIELD_IDS = ['material-field', 'material-field-2', 'material-field-3', 'text-field', 'notes', 'f1', 'f2', 'f3', 'f4', 'f5'];
const TYPES = ['text', 'longtext', 'link', 'file', 'weird', 'text', 'longtext'];

export const randomUpgradeCase = (rnd: () => number): RandomUpgradeCase => {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
  const chance = (p: number) => rnd() < p;
  let counter = 0;

  const randomText = (): string =>
    pick(['Beamer', 'Kabel und Stifte', 'Moderationskoffer\nmit Karten', ' Mikro ', 'Ä ö ü ß 🎤', 'a\u00a0b', '"quoted" \\ text', 'material', 'type']);
  const libraryText = (): string => {
    const text = pick(LEGACY_LIBRARY_MATERIAL);
    return pick([text, ` ${text}`, `${text}\n`, text.replace(/ /g, '   '), `\t${text.replace(/, /g, ',\n')} `, text.toUpperCase()]);
  };
  const materialValue = (): unknown =>
    pick<() => unknown>([
      () => '',
      () => '   \n',
      libraryText,
      libraryText,
      randomText,
      randomText,
      () => Math.floor(rnd() * 2000) - 1000,
      () => Math.round(rnd() * 1e6) / 1000,
      () => pick([1e21, 1e-7, 0.1, 123456789012345680000, -0.5, 2 ** 53, 1.25e-10, 5e300]),
      () => null,
      () => true,
      () => ['x'],
      () => ({ text: 'x' }),
    ])();

  const fieldValuesValue = (): unknown =>
    pick<() => unknown>([
      () => undefined,
      () => undefined,
      () => 'kaputt',
      () => ['x'],
      () => {
        const out: Record<string, unknown> = {};
        const n = Math.floor(rnd() * 3);
        for (let i = 0; i < n; i++) {
          out[pick(FIELD_IDS)] = pick<unknown>(['', 'alt', 'Beamer', [{ url: 'https://example.org' }], 5]);
        }
        return out;
      },
    ])();

  const item = (depth: number): unknown => {
    if (chance(0.04)) return pick(['kein Objekt', 5, null]);
    counter++;
    const out: Record<string, unknown> = {
      id: `i${counter}`,
      type: depth < 2 && chance(0.25) ? 'group' : 'block',
      title: `Eintrag ${counter}`,
      duration: 10,
      blockTypeId: null,
    };
    if (chance(0.85)) out.notes = pick<unknown>(['', 'Notiz', 'mehr\nZeilen', 7]);
    if (chance(0.7)) out.material = materialValue();
    const fv = fieldValuesValue();
    if (fv !== undefined) out.fieldValues = fv;
    if (out.type === 'group') {
      out.children = chance(0.1) ? 'keine Liste' : Array.from({ length: Math.floor(rnd() * 4) }, () => item(depth + 1));
    }
    return out;
  };
  const items = () => Array.from({ length: Math.floor(rnd() * 6) }, () => item(0));

  const input: Record<string, unknown> = {
    version: '1.0',
    workshop: { title: 'Zufall', description: '', date: null, startTime: null },
    blockTypes: [],
    persons: [],
    items: items(),
  };
  if (chance(0.3)) {
    input.days = [{ id: 'd1' }, ...Array.from({ length: 1 + Math.floor(rnd() * 2) }, (_, i) => (chance(0.1) ? 'kein Tag' : { id: `d${i + 2}`, items: items() }))];
  }
  if (chance(0.75)) {
    const builtin: Record<string, unknown> = {};
    if (chance(0.7)) {
      const material: Record<string, unknown> = {};
      if (chance(0.8)) material.enabled = pick<unknown>([true, true, false, 'yes', 1]);
      const width = pick(WIDTHS);
      if (width !== undefined) material.width = width;
      builtin.material = chance(0.1) ? 'an' : material;
    }
    if (chance(0.4)) {
      const width = pick(WIDTHS);
      builtin.notes = width === undefined ? {} : chance(0.1) ? 'kaputt' : { width };
    }
    input.builtinFields = builtin;
  }
  const fieldMode = rnd();
  if (fieldMode < 0.05) input.fields = null;
  else if (fieldMode < 0.1) input.fields = { kaputt: true };
  else if (fieldMode < 0.8) {
    const count = chance(0.25) ? 18 + Math.floor(rnd() * 5) : Math.floor(rnd() * 5);
    input.fields = Array.from({ length: count }, (_, i) => {
      if (chance(0.03)) return 'kein Feld';
      const field: Record<string, unknown> = {
        id: i < 3 && chance(0.5) ? pick(FIELD_IDS) : `g${i}`,
        name: `Feld ${i}`,
        type: pick(TYPES),
      };
      const width = pick(WIDTHS);
      if (width !== undefined) field.width = width;
      return field;
    });
  }
  const options: RandomUpgradeCase['options'] = { maxFields: pick([20, 20, 20, 20, 0, 1, 3, 19]), dropLibraryMaterial: chance(0.8) };
  // Fields hidden from the writer (server): never the target, never reused.
  if (chance(0.15)) options.reservedIds = pick([['material-field'], ['material-field', 'material-field-2'], ['material-field-2', 'f1']]);
  return { input, options };
};
