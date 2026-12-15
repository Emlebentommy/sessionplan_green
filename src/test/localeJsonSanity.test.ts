import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NAMESPACES } from '@/lib/i18n';

const MAX_DEPTH = 10;

interface LocaleNode {
  [key: string]: unknown;
}

const walk = (
  node: unknown,
  visit: (path: string[], value: unknown) => void,
  path: string[] = [],
): void => {
  visit(path, node);
  if (Array.isArray(node)) {
    node.forEach((child, i) => walk(child, visit, [...path, String(i)]));
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as LocaleNode)) {
      walk(value, visit, [...path, key]);
    }
  }
};

const collectDepth = (node: unknown): number => {
  if (Array.isArray(node)) {
    if (node.length === 0) return 1;
    return 1 + Math.max(...node.map(collectDepth));
  }
  if (node !== null && typeof node === 'object') {
    const values = Object.values(node as LocaleNode);
    if (values.length === 0) return 1;
    return 1 + Math.max(...values.map(collectDepth));
  }
  return 1;
};

const localeDir = (locale: string) => join(process.cwd(), 'public/locales', locale);
const readNamespace = (locale: string, file: string) =>
  JSON.parse(readFileSync(join(localeDir(locale), file), 'utf-8')) as unknown;

/** Leaf key paths; arrays count as one leaf (their length may differ per language). */
const leafKeys = (node: unknown, prefix = ''): string[] => {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return [prefix];
  return Object.entries(node as LocaleNode).flatMap(([key, value]) => leafKeys(value, prefix ? `${prefix}.${key}` : key));
};

const namespaceFiles = readdirSync(localeDir('de')).filter((file) => file.endsWith('.json')).sort();

describe.each(namespaceFiles)('locale JSON sanity (public/locales/*/%s)', (file) => {
  const de = readNamespace('de', file);
  const en = readNamespace('en', file);

  it('both locale files parse as valid JSON objects', () => {
    expect(de).toBeTypeOf('object');
    expect(en).toBeTypeOf('object');
  });

  it('German and English have the same keys', () => {
    expect(leafKeys(en).sort()).toEqual(leafKeys(de).sort());
  });

  it('German and English use the same placeholders', () => {
    const placeholders = (doc: unknown) => {
      const found = new Map<string, string>();
      walk(doc, (path, value) => {
        if (typeof value !== 'string') return;
        const names = [...value.matchAll(/\{\{\s*([\w.]+)/g)].map((match) => match[1]);
        found.set(path.join('.').replace(/_(one|other)$/, ''), [...new Set(names)].sort().join(','));
      });
      return found;
    };
    const german = placeholders(de);
    const offenders = [...placeholders(en)].filter(([key, names]) => german.has(key) && german.get(key) !== names);
    expect(offenders).toEqual([]);
  });

  it('values are restricted to strings / objects / arrays (no functions, numbers, etc.)', () => {
    const offenders: string[] = [];
    for (const [locale, doc] of [
      ['de', de],
      ['en', en],
    ] as const) {
      walk(doc, (path, value) => {
        if (path.length === 0) return;
        if (value === null) return;
        const t = typeof value;
        if (t === 'string' || t === 'object') return;
        offenders.push(`${locale}: ${path.join('.')} (${t})`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it(`nesting depth is <= ${MAX_DEPTH} so i18next doesn't recurse itself into trouble`, () => {
    for (const [locale, doc] of [
      ['de', de],
      ['en', en],
    ] as const) {
      const depth = collectDepth(doc);
      expect(depth, `${locale} nesting depth ${depth}`).toBeLessThanOrEqual(MAX_DEPTH);
    }
  });

  it('no string value looks like a self-referential placeholder key', () => {
    // JSON files cannot have true cycles; this guards against placeholder
    // strings that re-include the parent key path (which i18next interprets
    // as a nested lookup and would otherwise blow up).
    const offenders: string[] = [];
    for (const [locale, doc] of [
      ['de', de],
      ['en', en],
    ] as const) {
      walk(doc, (path, value) => {
        if (typeof value !== 'string') return;
        if (path.length === 0) return;
        const key = path[path.length - 1];
        const re = new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`, 'g');
        if (re.test(value)) {
          offenders.push(`${locale}: ${path.join('.')} -> ${value}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});

it('every namespace exists in both languages', () => {
  const english = readdirSync(localeDir('en')).filter((file) => file.endsWith('.json')).sort();
  expect(english).toEqual(namespaceFiles);
});

it('i18next loads exactly the namespace files that exist', () => {
  expect(NAMESPACES.map((namespace) => `${namespace}.json`).sort()).toEqual(namespaceFiles);
});
