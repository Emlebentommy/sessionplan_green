/**
 * Attachment endpoints (`/api/sessions/{id}/attachments*`, public download):
 * files of "Datei" fields, stored with one session (docs/API.md, "Anhänge").
 *
 * Uploads are `multipart/form-data` with the field `file`; the answer is the
 * {@link AttachmentRef} the plan stores as the field value. Removing a value
 * and saving releases the file on the server after a grace period (undo).
 * Downloads are plain links (cookies authenticate them), not fetches.
 */
import { API_BASE, apiFetch, type ApiFetchOptions } from './client';
import type { UserRef } from './types';
import type { AttachmentRef } from '@/types/workshop';

export type { AttachmentRef } from '@/types/workshop';

/** An attachment as the list returns it. */
export interface AttachmentInfo extends AttachmentRef {
  createdAt: string;
  createdBy: UserRef | null;
  /** The plan currently refers to it (fresh uploads are unreferenced until saved). */
  referenced: boolean;
  /** A saved version holds it („Verlauf und Versionen“): it stays until that version is deleted. */
  inVersions: boolean;
}

/** Limits of attachments; quotas of 0 mean unlimited, `attachmentMaxBytes` 0 = uploads off. */
export interface AttachmentLimits {
  attachmentMaxBytes: number;
  sessionQuotaBytes: number;
  ownerQuotaBytes: number;
  maxAttachmentsPerSession: number;
  /** Attachment rows over all sessions of one owner (copies count). */
  maxAttachmentsPerOwner: number;
}

/** `GET /api/sessions/{id}/attachments`. */
export interface AttachmentList {
  attachments: AttachmentInfo[];
  /** `ownerBytes` is only reported to the owner (null for everyone else). */
  usage: { sessionBytes: number; ownerBytes: number | null };
  limits: AttachmentLimits;
}

/** Uploads may be large: their own time limit (fetch reports no progress). */
export const UPLOAD_TIMEOUT_MS = 120_000;

/** File extensions the server accepts (it checks the content as well). */
export const ATTACHMENT_EXTENSIONS = [
  'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'txt', 'csv', 'md',
  'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'doc', 'xls', 'ppt', 'zip',
] as const;

/** `accept` of a file input for attachments. */
export const ATTACHMENT_ACCEPT = ATTACHMENT_EXTENSIONS.map((ext) => `.${ext}`).join(',');

/** Whether the server would accept a file of this name (by its extension). */
export const isAllowedAttachmentName = (name: string): boolean => {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return (ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext);
};

const attachmentsPath = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}/attachments`;

/**
 * `POST /api/sessions/{id}/attachments` (edit permission). Resolves with the
 * reference to store in the plan.
 *
 * @throws {ApiError} 413 `payload_too_large` (too large, `fields.file`), 422
 *   `validation` (type not allowed, empty, quota, uploads off; `fields.file`),
 *   403 view-only, 404, network errors (status 0).
 */
export const uploadAttachment = async (
  sessionId: string,
  file: File,
  options: Pick<ApiFetchOptions, 'signal'> = {},
): Promise<AttachmentRef> => {
  const body = new FormData();
  body.append('file', file, file.name);
  const result = await apiFetch<{ attachment: AttachmentRef }>(attachmentsPath(sessionId), {
    method: 'POST',
    body,
    timeoutMs: UPLOAD_TIMEOUT_MS,
    ...options,
  });
  return result.attachment;
};

/** `GET /api/sessions/{id}/attachments` (view permission): files, storage used and limits. */
export const listAttachments = (
  sessionId: string,
  options: Pick<ApiFetchOptions, 'signal' | 'retries'> = {},
): Promise<AttachmentList> => apiFetch<AttachmentList>(attachmentsPath(sessionId), options);

/** Download URL of a session's attachment (needs the login cookie). */
export const sessionAttachmentUrl = (sessionId: string, attachmentId: string): string =>
  `${API_BASE}${attachmentsPath(sessionId)}/${encodeURIComponent(attachmentId)}`;

/** Download URL through the public read link (only attachments the plan uses). */
export const publicAttachmentUrl = (token: string, attachmentId: string): string =>
  `${API_BASE}/public/${encodeURIComponent(token)}/attachments/${encodeURIComponent(attachmentId)}`;
