import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyLanguageSideEffects,
  getStoredLocale,
  isLocale,
  LOCALE_STORAGE_KEY,
  LOCALES,
  NAMESPACES,
} from '@/lib/i18n';

describe('i18n constants', () => {
  it('supports German and English, German first', () => {
    expect(LOCALES).toEqual(['de', 'en']);
    expect(isLocale('de')).toBe(true);
    expect(isLocale('fr')).toBe(false);
  });

  it('has a translation file for every namespace in both languages', () => {
    for (const locale of LOCALES) {
      for (const namespace of NAMESPACES) {
        expect(existsSync(join(process.cwd(), `public/locales/${locale}/${namespace}.json`)), `${locale}/${namespace}`).toBe(true);
      }
    }
  });
});

describe('device language cache', () => {
  it('starts in German without a stored choice', () => {
    expect(getStoredLocale()).toBe('de');
  });

  it('uses a stored valid choice and ignores anything else', () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    expect(getStoredLocale()).toBe('en');
    localStorage.setItem(LOCALE_STORAGE_KEY, 'xx');
    expect(getStoredLocale()).toBe('de');
  });

  it('mirrors a language change into <html lang> and the cache', () => {
    applyLanguageSideEffects('en');
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');

    applyLanguageSideEffects('cimode');
    expect(document.documentElement.lang).toBe('de');
  });
});
