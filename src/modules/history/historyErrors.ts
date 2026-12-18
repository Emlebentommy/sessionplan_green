/**
 * historyErrors — what the history UI says when a request failed (pure).
 */
import { isApiError } from '@/lib/api/client';
import type { HistoryT } from './historyFormat';

/** Why a capture or restore could not start: the state of saving the plan. */
export type HistoryWriteState = 'ready' | 'saving' | 'conflict' | 'rejected' | 'offline' | 'failing' | 'readOnly' | 'busy';

/** The hint for a write state that blocks capturing (null: nothing to say). */
export const writeStateMessage = (state: HistoryWriteState | string, t: HistoryT): string | null => {
  switch (state) {
    case 'conflict':
    case 'rejected':
    case 'failing':
    case 'offline':
    case 'readOnly':
    case 'busy':
      return t(`versions.writeState.${state}`);
    default:
      return null;
  }
};

/** A failed history request in words; `kind` picks the text for a 409 conflict. */
export const historyErrorMessage = (error: unknown, t: HistoryT, kind: 'version' | 'restore' = 'version'): string => {
  if (!isApiError(error)) return t('errors.generic');
  if (error.status === 0) return t('errors.offline');
  if (error.status === 403) return t('errors.forbidden');
  if (error.status === 404) return t('versions.gone');
  if (error.status === 429) return t('errors.rateLimited');
  if (error.code === 'version_limit') return t('errors.versionLimit');
  if (error.code === 'version_quota') return t('errors.versionQuota');
  if (error.status === 409) return t(kind === 'restore' ? 'restore.busy' : 'errors.generic');
  if (error.status === 422) return error.fields?.name ?? error.message;
  return t(kind === 'restore' ? 'restore.failed' : 'errors.generic');
};
