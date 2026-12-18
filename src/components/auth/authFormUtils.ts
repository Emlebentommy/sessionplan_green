/**
 * Validation and error texts shared by the account forms (login,
 * registration, setup, password reset; also usable by profile/admin forms).
 */
import type { TFunction } from 'i18next';
import { ApiError } from '@/lib/api/client';

/** Field limits of the API. */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 200;
export const NAME_MAX_LENGTH = 100;
export const EMAIL_MAX_LENGTH = 191;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const isPlausibleEmail = (value: string): boolean => EMAIL_PATTERN.test(value.trim());

export type FieldErrors = Partial<Record<string, string>>;

/** Client-side checks with translated messages (`auth:validation.*`). Returns only failing fields. */
export const validateAccountFields = (
  t: TFunction<'auth'>,
  values: { name?: string; email?: string; password?: string; passwordForLogin?: string },
): FieldErrors => {
  const errors: FieldErrors = {};
  if (values.name !== undefined && values.name.trim() === '') errors.name = t('validation.nameRequired');
  if (values.email !== undefined) {
    if (values.email.trim() === '') errors.email = t('validation.emailRequired');
    else if (!isPlausibleEmail(values.email)) errors.email = t('validation.emailInvalid');
  }
  if (values.password !== undefined) {
    if (values.password.length < PASSWORD_MIN_LENGTH) {
      errors.password = t('validation.passwordTooShort', { min: PASSWORD_MIN_LENGTH });
    } else if (values.password.length > PASSWORD_MAX_LENGTH) {
      errors.password = t('validation.passwordTooLong', { max: PASSWORD_MAX_LENGTH });
    }
  }
  if (values.passwordForLogin !== undefined && values.passwordForLogin === '') {
    errors.password = t('validation.passwordRequired');
  }
  return errors;
};

export interface DescribedError {
  /** Message for the form-level alert, or null when the field messages say it all. */
  message: string | null;
  /** Per-field messages from a 422 answer (German texts from the server). */
  fields: FieldErrors;
}

/**
 * Turns a failed request into what the form shows: for 422 the server's
 * messages at the fields the form has (`shownFields`) and any other field
 * message (e.g. an invalid invite or reset token) as form-level message;
 * otherwise one translated sentence (rate limit with waiting time, offline,
 * server trouble …). `unauthenticatedMessage` is used for a 401 (e.g. "e-mail
 * or password wrong" on the login form).
 */
export const describeAuthError = (
  error: unknown,
  t: TFunction<'auth'>,
  { shownFields = [], unauthenticatedMessage }: { shownFields?: readonly string[]; unauthenticatedMessage?: string } = {},
): DescribedError => {
  if (!(error instanceof ApiError)) return { message: t('errors.unknown'), fields: {} };
  switch (error.code) {
    case 'validation': {
      const fields: FieldErrors = {};
      const other: string[] = [];
      for (const [field, message] of Object.entries(error.fields ?? {})) {
        if (shownFields.includes(field)) fields[field] = message;
        else other.push(message);
      }
      const message = other.length > 0 ? other.join(' ') : Object.keys(fields).length > 0 ? null : error.message;
      return { message, fields };
    }
    case 'rate_limited': {
      const minutes = error.retryAfterMs ? Math.max(1, Math.ceil(error.retryAfterMs / 60_000)) : null;
      return {
        message: minutes ? t('errors.rateLimitedMinutes', { count: minutes }) : t('errors.rateLimited'),
        fields: {},
      };
    }
    case 'unauthenticated':
      return { message: unauthenticatedMessage ?? t('errors.unknown'), fields: {} };
    case 'csrf':
      return { message: t('errors.csrf'), fields: {} };
    case 'offline':
      return { message: t('errors.offline'), fields: {} };
    case 'network':
    case 'timeout':
      return { message: t('errors.network'), fields: {} };
    case 'server_error':
    case 'invalid_response':
      return { message: t('errors.server'), fields: {} };
    default:
      return { message: error.message || t('errors.unknown'), fields: {} };
  }
};
