/**
 * Error toasts of the session overview: what failed (title) and, when it is
 * known, why (description).
 */
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import { isApiError } from '@/lib/api/client';

/** Actions of the overview that can fail; each has a `errors.<action>Failed` title. */
export type SessionAction = 'load' | 'create' | 'rename' | 'duplicate' | 'delete' | 'leave' | 'favorite' | 'archive' | 'unarchive';

/** The reason of a failed request in one sentence, or null if there is nothing specific to say. */
export const describeSessionError = (error: unknown, action: SessionAction, t: TFunction<'dashboard'>): string | null => {
  if (!isApiError(error)) return null;
  switch (error.code) {
    case 'offline':
      return t('errors.offline');
    case 'network':
    case 'timeout':
      return t('errors.network');
    case 'unauthenticated':
      return t('errors.unauthenticated');
    case 'forbidden':
      return t('errors.forbidden');
    case 'not_found':
      return t('errors.notFound');
    case 'payload_too_large':
      return t('errors.tooLarge');
    case 'validation': {
      const fieldMessage = Object.values(error.fields ?? {})[0];
      if (fieldMessage) return fieldMessage;
      // Without fields, creating and copying only fail on the per-person session limit.
      return action === 'create' || action === 'duplicate' ? t('errors.limitReached') : null;
    }
    case 'rate_limited':
      return t('errors.rateLimited');
    default:
      return error.status >= 500 ? t('errors.server') : null;
  }
};

/** Shows the error toast for a failed action. */
export const toastSessionError = (error: unknown, action: SessionAction, t: TFunction<'dashboard'>): void => {
  const description = describeSessionError(error, action, t);
  toast.error(t(`errors.${action}Failed`), description ? { description } : undefined);
};
