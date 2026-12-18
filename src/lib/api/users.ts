/** People search for the share dialog (`GET /api/users?q=`). */
import { apiFetch, type ApiFetchOptions } from './client';
import type { UserSearchResult } from './types';

/**
 * Active people whose name or e-mail contains `query` (at most 20). Pass a
 * `signal` to cancel superseded searches while the person types.
 */
export const searchUsers = async (
  query: string,
  options: Pick<ApiFetchOptions, 'signal'> = {},
): Promise<UserSearchResult[]> =>
  (await apiFetch<{ users: UserSearchResult[] }>(`/users?q=${encodeURIComponent(query)}`, options)).users;
