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

  it('German and English use the same inline markup (<code>, <url>), balanced and nothing else', () => {
    const tags = (doc: unknown) => {
      const found = new Map<string, string>();
      walk(doc, (path, value) => {
        if (typeof value === 'string') found.set(path.join('.'), [...value.matchAll(/<\/?([A-Za-z0-9]+)\s*\/?>/g)].map((m) => m[0]).join(''));
      });
      return found;
    };
    const german = tags(de);
    const english = tags(en);
    const offenders: string[] = [];
    for (const [key, markup] of english) {
      if (german.has(key) && german.get(key) !== markup) offenders.push(`${key}: de ${german.get(key)} / en ${markup}`);
    }
    for (const [key, markup] of [...german, ...english]) {
      // Only what AiRichText knows (Trans would render anything else as text or drop it), each closed.
      const names = [...markup.matchAll(/<\/?([A-Za-z0-9]+)/g)].map((m) => m[1]);
      if (names.some((name) => name !== 'code' && name !== 'url')) offenders.push(`${key}: unknown tag in ${markup}`);
      if (markup.replace(/<(code|url)><\/\1>/g, '') !== '') offenders.push(`${key}: unbalanced ${markup}`);
    }
    expect(offenders).toEqual([]);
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

describe('wording', () => {
  const allStrings = (locale: string) => {
    const out: { key: string; value: string }[] = [];
    for (const file of namespaceFiles) {
      walk(readNamespace(locale, file), (path, value) => {
        if (typeof value === 'string') out.push({ key: `${file}:${path.join('.')}`, value });
      });
    }
    return out;
  };

  it('English says "log in" everywhere, not "sign in"', () => {
    const offenders = allStrings('en').filter(({ value }) => /\bsign(s|ed|ing)?[- ]?(in|out)\b/i.test(value)).map(({ key, value }) => `${key}: ${value}`);
    expect(offenders).toEqual([]);
  });

  it('the copy fallback does not assume the copied text is a link', () => {
    expect(JSON.stringify(readNamespace('de', 'account.json'))).toContain('Bitte markiere den Text und kopiere ihn selbst.');
    expect(JSON.stringify(readNamespace('en', 'account.json'))).toContain('Please select the text and copy it yourself.');
  });

  it('the branding description names everything the tab sets, including the font', () => {
    const description = (locale: string) => (readNamespace(locale, 'account.json') as { branding: { description: string } }).branding.description;
    expect(description('de')).toMatch(/Name, Logo, Farbe und Schrift/);
    expect(description('en')).toMatch(/Name, logo, colour and font/);
  });

  it('write access for AI apps names whose sessions it affects and in whose name', () => {
    for (const [locale, phrase] of [['de', 'in deinem Namen'], ['en', 'in your name']] as const) {
      const ai = readNamespace(locale, 'ai.json') as { consent: { writeDescription: string }; scopes: { writeDescription: string }; settings: { description: string } };
      for (const text of [ai.consent.writeDescription, ai.scopes.writeDescription, ai.settings.description]) {
        expect(text, `${locale}: ${text}`).toContain(phrase);
      }
    }
  });
});

describe('terminology across namespaces', () => {
  const strings = (locale: string) => {
    const out: string[] = [];
    for (const file of namespaceFiles) walk(readNamespace(locale, file), (path, value) => {
      if (typeof value === 'string') out.push(`${file}:${path.join('.')} ${value}`);
    });
    return out;
  };

  it('calls the people of a session "Cast" in English everywhere (the sidebar section)', () => {
    expect(strings('en').filter((entry) => /contributor/i.test(entry))).toEqual([]);
  });

  it('uses typographic quotes in English, not straight ones around names', () => {
    expect(strings('en').filter((entry) => /"\{\{|\}\}"/.test(entry))).toEqual([]);
  });
});

describe('one wording for read-only access', () => {
  it.each(['de', 'en'])('%s: the badge and the notice say the same, the member picker says what the share dialog says', (locale) => {
    const common = readNamespace(locale, 'common.json') as {
      planner: { readOnlyChip: string; readOnlyView: { sharedTitle: string } };
      dialog: { memberViewOnly: string };
    };
    const share = readNamespace(locale, 'share.json') as { permission: { view: string } };
    expect(common.planner.readOnlyView.sharedTitle).toBe(`${common.planner.readOnlyChip}.`);
    expect(common.dialog.memberViewOnly).toBe(share.permission.view.toLowerCase());
  });
});

describe('one wording for assigning people', () => {
  it('German: blocks get people „eingetragen“/„ausgetragen“ in toasts, the picker and the activity log; toasts end with a period', () => {
    const common = readNamespace('de', 'common.json') as {
      people: { assign: Record<string, string>; drop: Record<string, string> };
    };
    const history = readNamespace('de', 'history.json') as { change: { item: Record<string, string> } };
    const { assign, drop } = common.people;
    for (const key of ['added', 'teamAdded', 'created', 'assigned', 'noneAssigned', 'createLong']) expect(assign[key], key).toMatch(/[Ee]ingetragen|eintragen/);
    for (const key of ['removed', 'teamRemoved']) expect(assign[key], key).toMatch(/ausgetragen/);
    for (const key of ['assigned', 'assignedTeam', 'assignedTeamPartial_one', 'assignedTeamPartial_other', 'already', 'alreadyTeam']) {
      expect(drop[key], key).toMatch(/bei „\{\{item\}\}“ eingetragen\.$/);
    }
    for (const [key, value] of Object.entries(drop)) {
      if (/^(assigned|already|moved|removed)/.test(key)) expect(value, key).toMatch(/\.$/);
    }
    expect(history.change.item.personsAdded).toMatch(/eingetragen$/);
    expect(history.change.item.personsRemoved).toMatch(/ausgetragen$/);
    expect(JSON.stringify(common.people)).not.toMatch(/zugewiesen|hinzugefügt/);
  });
});
