/**
 * A real i18next instance with the history strings (and what they use from
 * `common` and `fields`), German and English, for tests that check the
 * actual sentences of the activity log and versions.
 */
import i18next, { type i18n as I18n } from 'i18next';
import { initReactI18next } from 'react-i18next';
import deCommon from '../../public/locales/de/common.json';
import enCommon from '../../public/locales/en/common.json';
import deFields from '../../public/locales/de/fields.json';
import enFields from '../../public/locales/en/fields.json';
import deHistory from '../../public/locales/de/history.json';
import enHistory from '../../public/locales/en/history.json';
import deLive from '../../public/locales/de/live.json';
import enLive from '../../public/locales/en/live.json';

export const createHistoryI18n = (lng: 'de' | 'en' = 'de', withReact = false): I18n => {
  const instance = i18next.createInstance();
  if (withReact) instance.use(initReactI18next);
  void instance.init({
    lng,
    fallbackLng: 'de',
    defaultNS: 'common',
    ns: ['common', 'fields', 'history', 'live'],
    resources: {
      de: { common: deCommon, fields: deFields, history: deHistory, live: deLive },
      en: { common: enCommon, fields: enFields, history: enHistory, live: enLive },
    },
    interpolation: { escapeValue: false },
    initAsync: false,
  });
  return instance;
};

/** `t` of the history namespace that also resolves `common:`/`fields:` keys (like useTranslation(['history', …])). */
export const historyT = (instance: I18n) => instance.getFixedT(null, ['history', 'common', 'fields']) as unknown as (key: string, options?: Record<string, unknown>) => string;
