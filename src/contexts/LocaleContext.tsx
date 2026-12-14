/**
 * LocaleContext — the UI language.
 *
 * German is the default; the language is a personal preference stored in
 * `prefs.locale` (server, via the prefs store) and cached per device in
 * `localStorage['sp:lang']` (see `src/lib/i18n.ts`). The LocaleProvider applies
 * `prefs.locale` whenever the prefs change (e.g. after login); `setLocale`
 * switches the language and stores the choice.
 *
 * `useLocale()` also works outside the provider (tests, isolated components):
 * it then follows i18next without applying stored prefs.
 */
import { useCallback, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import i18next from 'i18next';
import { DEFAULT_LOCALE, isLocale, type Locale } from '@/lib/i18n';
import { setPrefs, useUserPrefs } from '@/lib/userPrefsStore';

/** BCP-47 tags for dates and times per UI language. */
const DATE_LOCALES: Record<Locale, string> = { de: 'de-DE', en: 'en-GB' };

export interface LocaleValue {
  /** Active UI language. */
  locale: Locale;
  /** Locale for `toLocaleDateString` & co. (`de-DE` / `en-GB`). */
  dateLocale: string;
  /** Switches the UI language and stores it in the prefs (server when logged in, else this device). */
  setLocale(locale: Locale): void;
}

const subscribeLanguage = (onChange: () => void) => {
  i18next.on('languageChanged', onChange);
  return () => i18next.off('languageChanged', onChange);
};

const readLanguage = (): Locale => (isLocale(i18next.language) ? i18next.language : DEFAULT_LOCALE);

/** Applies the stored language preference; place it above everything that renders text. */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const preferred = useUserPrefs((prefs) => prefs.locale);
  useEffect(() => {
    if (preferred && preferred !== i18next.language) void i18next.changeLanguage(preferred);
  }, [preferred]);
  return <>{children}</>;
}

/** The active language and a setter. */
export function useLocale(): LocaleValue {
  const locale = useSyncExternalStore(subscribeLanguage, readLanguage, readLanguage);
  const setLocale = useCallback((next: Locale) => {
    setPrefs({ locale: next });
    if (next !== i18next.language) void i18next.changeLanguage(next);
  }, []);
  return { locale, dateLocale: DATE_LOCALES[locale], setLocale };
}
