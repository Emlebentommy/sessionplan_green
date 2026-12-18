/**
 * Live endpoints: the shared Live Mode state of a session (`session_live`),
 * versioned on its own, separate from the plan (docs/API.md, "Live-Zustand").
 *
 * - `GET  /api/sessions/{id}/live` (view), `GET /api/public/{token}/live` and
 *   `GET /api/agenda/{token}/live` (Ablauf-Link)
 * - `PUT  /api/sessions/{id}/live` (edit) with `{ state, baseVersion, event? }`;
 *   a stale `baseVersion` answers 409 with the current state, which is
 *   returned here as a result, not thrown. `event` tells the activity log what
 *   was done (start and stop the server derives itself).
 *
 * `live` and `serverTime` also come with every version poll and session load,
 * so these are only needed between polls and for writing.
 */
import { apiFetch, ApiError, type ApiFetchOptions } from './client';
import type { LiveEnvelope, LiveResponse, PublicLiveEnvelope } from './types';

type RequestOptions = Pick<ApiFetchOptions, 'signal' | 'timeoutMs' | 'retries'>;

/**
 * Optional hint of `PUT …/live` for the activity log („Live-Modus: weiter zu …“):
 * `itemId` (≤ 64 characters) is the block the run continues at, `ms` the extension
 * (±24 h), `value` the new auto-advance setting. Anything else → 422 `fields.event`.
 */
export interface LiveEventHint {
  type: 'jump' | 'next' | 'previous' | 'pause' | 'resume' | 'extend' | 'setAutoAdvance';
  itemId?: string;
  ms?: number;
  value?: boolean;
}

/** Result of {@link putSessionLive}: a version conflict is expected and returned. */
export type PutLiveResult =
  | { status: 'saved'; response: LiveResponse }
  | { status: 'conflict'; response: LiveResponse };

/** `GET /api/sessions/{id}/live`. */
export const getSessionLive = (id: string, options: RequestOptions = {}): Promise<LiveResponse> =>
  apiFetch<LiveResponse>(`/sessions/${encodeURIComponent(id)}/live`, options);

/** `GET /api/public/{token}/live` – without `updatedBy`. */
export const getPublicLive = (token: string, options: RequestOptions = {}): Promise<LiveResponse<PublicLiveEnvelope>> =>
  apiFetch<LiveResponse<PublicLiveEnvelope>>(`/public/${encodeURIComponent(token)}/live`, options);

/** `GET /api/agenda/{token}/live` – the Ablauf-Link's view, without `updatedBy`. */
export const getAgendaLive = (token: string, options: RequestOptions = {}): Promise<LiveResponse<PublicLiveEnvelope>> =>
  apiFetch<LiveResponse<PublicLiveEnvelope>>(`/agenda/${encodeURIComponent(token)}/live`, options);

/**
 * `PUT /api/sessions/{id}/live` – replaces the state on top of `baseVersion`
 * (0 = no state yet); `state: null` clears it (and also bumps the version).
 *
 * @throws {ApiError} for everything but a conflict (403 view-only, 404, 413, 422, network …).
 */
export const putSessionLive = async (
  id: string,
  state: object | null,
  baseVersion: number,
  options: Pick<ApiFetchOptions, 'signal' | 'timeoutMs' | 'keepalive'> & { event?: LiveEventHint | null } = {},
): Promise<PutLiveResult> => {
  const { event, ...fetchOptions } = options;
  try {
    const response = await apiFetch<LiveResponse>(`/sessions/${encodeURIComponent(id)}/live`, {
      method: 'PUT',
      body: event ? { state, baseVersion, event } : { state, baseVersion },
      ...fetchOptions,
    });
    return { status: 'saved', response };
  } catch (error) {
    const body = error instanceof ApiError && error.status === 409 ? error.body : undefined;
    const live = body?.live as LiveEnvelope | undefined;
    if (live && typeof live === 'object' && typeof body?.serverTime === 'string') {
      return { status: 'conflict', response: { live, serverTime: body.serverTime } };
    }
    throw error;
  }
};
