/** Small helpers shared by the settings tabs. */
import type { TFunction } from 'i18next';
import { describeAuthError } from '@/components/auth/authFormUtils';

/** Formats an ISO timestamp as date (and time) in the UI language; empty for missing values. */
export const formatDateTime = (iso: string | null | undefined, locale: string, withTime = false): string => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(locale, withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });
};

/** Triggers a download of `text` as a file. */
export const downloadTextFile = (fileName: string, text: string, type = 'application/json'): void => {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

/** Reads a picked file as text. */
export const readFileAsText = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsText(file);
  });

/** Reads a picked file as `data:` URL. */
export const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(file);
  });

/** One sentence for a failed request (toasts): server field messages, rate limit, offline … */
export const errorMessage = (error: unknown, tAuth: TFunction<'auth'>): string =>
  describeAuthError(error, tAuth).message ?? tAuth('errors.unknown');

const DOMAIN_PATTERN = /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** Normalises an e-mail domain like the server (trim, lower case, leading `@` removed); null if it is not one. */
export const normalizeDomain = (raw: string): string | null => {
  const domain = raw.trim().toLowerCase().replace(/^@+/, '');
  return DOMAIN_PATTERN.test(domain) ? domain : null;
};
