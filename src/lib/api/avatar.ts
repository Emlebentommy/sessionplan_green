/**
 * Profile picture endpoints (docs/API.md "Profilbilder"):
 * `POST/DELETE /api/me/avatar` for oneself, `DELETE /api/admin/users/{id}/avatar`
 * for admins. Pictures are shown via the `avatarUrl` of user objects
 * (see `UserAvatar`), not fetched here.
 *
 * The browser crops and re-encodes a picture before uploading it
 * (`src/lib/imageResize.ts`): the server only accepts PNG, JPEG or WebP up to
 * {@link AVATAR_MAX_BYTES} and at most 1024 px per side.
 */
import { apiFetch } from './client';
import type { AdminUser, User } from './types';

/** Largest file the server accepts. */
export const AVATAR_MAX_BYTES = 512 * 1024;

/** Uploads are small, but a slow mobile connection gets more time than JSON calls. */
const AVATAR_UPLOAD_TIMEOUT_MS = 60_000;

const EXTENSIONS: Record<string, string> = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' };

/**
 * `POST /api/me/avatar` (multipart, field `file`) – sets or replaces the own
 * profile picture; resolves with the updated account (new `avatarUrl`).
 *
 * @throws {ApiError} 413 `payload_too_large` / 422 `validation` (`fields.file`), 429, network errors.
 */
export const uploadAvatar = async (image: Blob): Promise<User> => {
  const body = new FormData();
  body.append('file', image, `avatar.${EXTENSIONS[image.type] ?? 'png'}`);
  return (await apiFetch<{ user: User }>('/me/avatar', { method: 'POST', body, timeoutMs: AVATAR_UPLOAD_TIMEOUT_MS })).user;
};

/** `DELETE /api/me/avatar` – removes the own profile picture (idempotent). */
export const deleteAvatar = async (): Promise<User> =>
  (await apiFetch<{ user: User }>('/me/avatar', { method: 'DELETE' })).user;

/** `DELETE /api/admin/users/{id}/avatar` – an admin removes someone's picture (idempotent). */
export const removeUserAvatar = async (userId: number): Promise<AdminUser> =>
  (await apiFetch<{ user: AdminUser }>(`/admin/users/${encodeURIComponent(String(userId))}/avatar`, { method: 'DELETE' })).user;
