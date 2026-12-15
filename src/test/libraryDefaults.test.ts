/**
 * The built-in library: its content for assemblies, and the one-time
 * migration of libraries that were seeded with the workshop defaults (v1).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  DEFAULTS_VERSION,
  needsDefaultsMigration,
  normalizeLibrary,
  replaceLegacyDefaults,
  type LibraryDocument,
} from '@/lib/libraryApi';
import { parseWorkshopJson } from '@/lib/workshopLocalStorage';
import { findPresetColor } from '@/lib/colorPresets';
import { DEFAULT_BLOCK_TYPES, type WorkshopItem } from '@/types/workshop';
import { getBlockTypeName } from '@/lib/workshopUtils';
import type { TFunction } from 'i18next';
import { emptySessionData } from './fake-api';

const NOW = '2026-12-01T00:00:00.000Z';
const load = (file: string) => normalizeLibrary(JSON.parse(readFileSync(`public/data/${file}`, 'utf8')), NOW)!;

const current = { de: load('defaultLibrary.json'), en: load('defaultLibrary.en.json') };
const legacy = { de: load('defaultLibrary.v1.json'), en: load('defaultLibrary.v1.en.json') };

const walk = (items: WorkshopItem[]): WorkshopItem[] => items.flatMap((item) => [item, ...walk(item.children ?? [])]);

describe('default categories', () => {
  it('are the same for sessions the API creates without data (PHP and fake API)', () => {
    const php = readFileSync('api/_lib/models.php', 'utf8');
    const constant = /const SP_DEFAULT_BLOCK_TYPES = \[([\s\S]*?)\];/.exec(php)?.[1] ?? '';
    const fromPhp = [...constant.matchAll(/'id' => '([^']+)', 'name' => '([^']+)', 'color' => '([^']+)'/g)]
      .map(([, id, name, color]) => ({ id, name, color }));
    expect(fromPhp).toEqual(DEFAULT_BLOCK_TYPES);
    expect(emptySessionData().blockTypes).toEqual(DEFAULT_BLOCK_TYPES);
  });

  it('are all preset colours', () => {
    expect(DEFAULT_BLOCK_TYPES.every((type) => findPresetColor(type.color))).toBe(true);
  });
});

describe('built-in library', () => {
  it('has the same entries in German and English', () => {
    expect(current.en.blocks.map((b) => b.id)).toEqual(current.de.blocks.map((b) => b.id));
    expect(current.en.templates.map((t) => t.id)).toEqual(current.de.templates.map((t) => t.id));
  });

  it('uses new IDs, so changed entries of version 1 never collide', () => {
    const ids = [...current.de.blocks, ...current.de.templates].map((entry) => entry.id);
    expect(ids.every((id) => /^default-(block|template)-v2-\d+$/.test(id))).toBe(true);
  });

  it.each(['de', 'en'] as const)('templates (%s) are valid plans with the default categories', (lang) => {
    const t = ((key: string) => key) as unknown as TFunction;
    for (const template of current[lang].templates) {
      const plan = parseWorkshopJson(JSON.stringify(template.data));
      expect(plan.blockTypes.map((type) => [type.id, type.color])).toEqual(
        DEFAULT_BLOCK_TYPES.map((type) => [type.id, type.color]),
      );
      // Unchanged names, so they show translated in either language.
      expect(plan.blockTypes.every((type) => getBlockTypeName(type, t) === `blockTypes.${type.id}`)).toBe(true);

      const items = walk(plan.items);
      expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
      const typeIds = new Set(DEFAULT_BLOCK_TYPES.map((type) => type.id));
      expect(items.every((item) => item.blockTypeId === null || typeIds.has(item.blockTypeId))).toBe(true);
      // Every top-level group is one agenda item.
      expect(plan.items.some((item) => item.type === 'group')).toBe(true);
      for (const group of items.filter((item) => item.type === 'group')) {
        expect(group.duration).toBe(group.children!.reduce((sum, child) => sum + child.duration, 0));
      }
    }
  });

  it('shows group colours in a template, only preset colours', () => {
    const colored = current.de.templates.flatMap((template) => walk(template.data.items)).filter((item) => item.color);
    expect(colored.length).toBeGreaterThan(0);
    expect(colored.every((item) => item.type === 'group' && findPresetColor(item.color))).toBe(true);
  });

  it('blocks use the default categories', () => {
    const typeIds = new Set(DEFAULT_BLOCK_TYPES.map((type) => type.id));
    const items = current.de.blocks.flatMap((block) => walk([block.item]));
    expect(items.every((item) => item.blockTypeId === null || typeIds.has(item.blockTypeId))).toBe(true);
  });
});

describe('migration of the built-in entries', () => {
  /** A library as the app seeded it with the version 1 defaults, plus own entries. */
  const seededV1 = (overrides: Partial<LibraryDocument> = {}): LibraryDocument => ({
    ...legacy.de,
    seededLocale: 'de',
    ...overrides,
  });
  const own = (id: string) => ({
    id,
    name: `Eigener Baustein ${id}`,
    createdAt: NOW,
    item: { id: `item-${id}`, type: 'block' as const, blockTypeId: null, title: id, duration: 5, notes: '', material: '' },
  });

  it('is needed only for older libraries that still have version 1 IDs', () => {
    expect(needsDefaultsMigration(seededV1())).toBe(true);
    expect(needsDefaultsMigration(seededV1({ defaultsVersion: DEFAULTS_VERSION }))).toBe(false);
    expect(needsDefaultsMigration({ v: 1, seededLocale: 'de', blocks: [own('a')], templates: [] })).toBe(false);
    expect(needsDefaultsMigration(current.de)).toBe(false);
  });

  it('replaces unchanged built-in entries and keeps own and changed ones in place', () => {
    const library = seededV1();
    library.blocks = [own('first'), ...library.blocks.slice(0, 2), own('middle'), ...library.blocks.slice(2)];
    // A renamed built-in entry counts as the person's own.
    library.blocks[2] = { ...library.blocks[2], name: 'Mein Energizer' };
    library.templates = [{ ...library.templates[0], data: { ...library.templates[0].data, persons: [{ id: 'p', name: 'X', color: '#000000' }] } }, library.templates[1]];

    const migrated = replaceLegacyDefaults(library, [legacy.de, legacy.en], current.de);

    expect(migrated.defaultsVersion).toBe(DEFAULTS_VERSION);
    expect(migrated.blocks.map((b) => b.id)).toEqual([
      'first',
      ...current.de.blocks.map((b) => b.id),
      'default-block-2',
      'middle',
    ]);
    expect(migrated.blocks.find((b) => b.id === 'default-block-2')!.name).toBe('Mein Energizer');
    expect(migrated.templates.map((t) => t.id)).toEqual(['default-template-1', ...current.de.templates.map((t) => t.id)]);
  });

  it('recognises unchanged entries of the other language too', () => {
    const migrated = replaceLegacyDefaults(
      { ...legacy.en, seededLocale: 'en' },
      [legacy.de, legacy.en],
      current.en,
    );
    expect(migrated.blocks).toEqual(current.en.blocks);
    expect(migrated.templates).toEqual(current.en.templates);
  });

  it('adds nothing when the person deleted or changed every built-in entry', () => {
    const library = seededV1({ blocks: [own('a')], templates: [] });
    const migrated = replaceLegacyDefaults(library, [legacy.de, legacy.en], current.de);
    expect(migrated.blocks).toEqual(library.blocks);
    expect(migrated.templates).toEqual([]);
    expect(migrated.defaultsVersion).toBe(DEFAULTS_VERSION);
  });

  it('ignores key order and the creation date when comparing', () => {
    const library = seededV1();
    const [first] = library.blocks;
    library.blocks[0] = {
      createdAt: '2020-01-01T00:00:00.000Z',
      item: Object.fromEntries(Object.entries(first.item).reverse()) as unknown as WorkshopItem,
      name: first.name,
      id: first.id,
    };
    const migrated = replaceLegacyDefaults(library, [legacy.de, legacy.en], current.de);
    expect(migrated.blocks.some((b) => b.id === first.id)).toBe(false);
  });
});
