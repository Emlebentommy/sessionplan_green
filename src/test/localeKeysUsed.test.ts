/**
 * Every translation key the app's source passes literally to `t(…)` (or `tFields(…)`,
 * `i18n.t(…)`, …) exists in the German and the English locale files. Component tests mock
 * i18n, so a key removed from the JSON (or never added) would otherwise only show up as a raw
 * key in the running app. Keys with a namespace (`fields:panel.delete`) must exist in that
 * namespace; keys without one in at least one namespace (the component picks the namespace).
 * Keys built at runtime (template literals, variables) are not checked here.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const LANGUAGES = ['de', 'en'] as const;
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

const flatten = (node: unknown, prefix = '', out = new Set<string>()): Set<string> => {
  if (node !== null && typeof node === 'object' && !Array.isArray(node)) {
    for (const [key, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key;
      out.add(path);
      out.add(path.replace(PLURAL_SUFFIX, ''));
      flatten(value, path, out);
    }
  }
  return out;
};

const keysByLanguage = Object.fromEntries(
  LANGUAGES.map((lang) => {
    const dir = join(ROOT, 'public/locales', lang);
    const namespaces = Object.fromEntries(
      readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => [file.replace(/\.json$/, ''), flatten(JSON.parse(readFileSync(join(dir, file), 'utf-8')))]),
    );
    return [lang, namespaces];
  }),
) as Record<(typeof LANGUAGES)[number], Record<string, Set<string>>>;

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });

/** `t('key')`, `tFields('ns:key', …)`, `i18n.t("key")` – literal dotted or namespaced keys only. */
const CALL = /\bt(?:[A-Z]\w*)?\(\s*(['"])((?:[A-Za-z0-9_-]+:)?[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+|[A-Za-z0-9_-]+:[A-Za-z0-9_.-]+)\1/g;

const usedKeys = sourceFiles(join(ROOT, 'src')).flatMap((file) =>
  readFileSync(file, 'utf-8')
    .split('\n')
    .flatMap((line, index) => [...line.matchAll(CALL)].map((match) => ({ key: match[2], where: `${relative(ROOT, file)}:${index + 1}` }))),
);

const exists = (lang: (typeof LANGUAGES)[number], key: string): boolean => {
  const namespaces = keysByLanguage[lang];
  const colon = key.indexOf(':');
  if (colon > 0) return namespaces[key.slice(0, colon)]?.has(key.slice(colon + 1)) ?? false;
  return Object.values(namespaces).some((keys) => keys.has(key));
};

describe('translation keys used in the source', () => {
  it('finds the literal keys (sanity check of the scan)', () => {
    expect(usedKeys.length).toBeGreaterThan(500);
    expect(usedKeys.some(({ key }) => key === 'fields:panel.delete')).toBe(true);
  });

  it.each(LANGUAGES)('every literal key exists in public/locales/%s', (lang) => {
    const missing = usedKeys.filter(({ key }) => !exists(lang, key)).map(({ key, where }) => `${where} ${key}`);
    expect(missing).toEqual([]);
  });
});
