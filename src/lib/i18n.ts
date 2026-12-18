/**
 * i18n — initialises i18next with the HTTP backend.
 *
 * German is the default; English is a personal preference (`prefs.locale`),
 * there are no language prefixes in URLs. Until the prefs are known the last
 * choice on this device (`localStorage['sp:lang']`) is used, and every change
 * of language updates `<html lang>` and that cache.
 *
 * Strings are split into namespaces so parallel features do not edit the same
 * file: `common` (planner), `app` (shell, navigation, error pages), `auth`
 * (login, registration, setup, password reset), `dashboard`, `share`,
 * `account` (settings, design, administration), `fields`, `live`, `ai`
 * (AI connection via MCP, consent page) and `history` (activity log and
 * saved versions of a session). Each lives in
 * `public/locales/{de,en}/<namespace>.json` with identical keys.
 */
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import HttpBackend from 'i18next-http-backend';

export type Locale = 'de' | 'en';

export const LOCALES: Locale[] = ['de', 'en'];

export const DEFAULT_LOCALE: Locale = 'de';

/** Device-local cache of the last UI language. */
export const LOCALE_STORAGE_KEY = 'sp:lang';

export const NAMESPACES = ['common', 'app', 'auth', 'dashboard', 'share', 'account', 'fields', 'live', 'ai', 'history'] as const;
export type Namespace = (typeof NAMESPACES)[number];

export const isLocale = (value: unknown): value is Locale => value === 'de' || value === 'en';

/** The cached UI language of this device, or German. */
export const getStoredLocale = (): Locale => {
  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(stored) ? stored : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
};

/** Mirrors the active language into `<html lang>` and the device cache. */
export const applyLanguageSideEffects = (language: string): void => {
  const locale = isLocale(language) ? language : DEFAULT_LOCALE;
  document.documentElement.lang = locale;
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage unavailable (private mode): the language still applies for this visit.
  }
};

const reportedMissingKeys = new Set<string>();

/**
 * Reports a key that resolved in no language (the UI shows the raw key).
 * i18next only calls this after the fallback language missed too, so a key
 * that exists in DE but not EN is not reported. Keys are code constants, never
 * user content; each one is reported once per page load.
 */
export const handleMissingTranslation = (namespace: string, key: string, lng?: string): void => {
  const locale = lng ?? i18next.language;
  // Before (or after a failed) bundle load every key looks missing.
  if (!locale || !i18next.hasResourceBundle(locale, namespace)) return;
  const id = `${locale}:${namespace}:${key}`;
  if (reportedMissingKeys.has(id)) return;
  reportedMissingKeys.add(id);
};

i18next.on('languageChanged', applyLanguageSideEffects);

i18next
  .use(HttpBackend)
  .use(initReactI18next)
  .init({
    lng: getStoredLocale(),
    fallbackLng: DEFAULT_LOCALE,
    supportedLngs: LOCALES,
    defaultNS: 'common',
    ns: [...NAMESPACES],
    backend: {
      loadPath: '/locales/{{lng}}/{{ns}}.json',
      // Build number ties the translation file to the JS bundle that asks
      // for it, so a cached file from an older deploy is never paired with
      // newer code. The service worker ignores `v` (see vite.config.ts).
      queryStringParams: { v: String(__APP_BUILD__) },
    },
    saveMissing: true,
    // One report per key instead of one per plural suffix.
    saveMissingPlurals: false,
    missingKeyHandler: (_lngs, namespace, key, _fallback, _update, options) =>
      handleMissingTranslation(namespace, key, typeof options?.lng === 'string' ? options.lng : undefined),
    interpolation: {
      escapeValue: false, // React already escapes
    },
    react: {
      useSuspense: false, // Prevents Suspense waterfall; pages handle loading state
    },
  });

export default i18next;
