/**
 * Administration endpoints (`/api/admin/*`, role `admin` only): people,
 * invitations, registration and branding settings, e-mail sending (SMTP).
 *
 * Server-side safeguards (all answered with 422): an admin cannot delete,
 * deactivate or demote themselves, and there is always one active admin.
 */
import { apiFetch, type ApiFetchOptions } from './client';
import type {
  AdminUser,
  AppSettings,
  Branding,
  Invite,
  MailResult,
  MailSettingsResponse,
  Registration,
  Role,
  SmtpSettingsPatch,
} from './types';

type RequestOptions = Pick<ApiFetchOptions, 'signal'>;

/**
 * Time limit for calls that send an e-mail: the server waits for the mail
 * server for up to 30 s (SP_SMTP_TIMEOUT) before it answers.
 */
export const MAIL_TIMEOUT_MS = 45_000;

export interface CreateUserInput {
  name: string;
  email: string;
  role: Role;
  /** 10–200 characters. */
  password: string;
}

export interface UpdateUserInput {
  name?: string;
  email?: string;
  role?: Role;
  isActive?: boolean;
}

export interface ResetLink {
  /** Build the URL with `absoluteUrl(resetPath(token))` from `src/lib/routes.ts`. */
  token: string;
  /** Valid for 7 days; replaces older reset links of the person. */
  expiresAt: string;
  /** Only with `sendEmail`: the result of mailing the link (the link exists either way). */
  mail?: MailResult;
}

export interface CreateInviteInput {
  /** Restricts the invite to this address; omit for "anyone with the link". */
  email?: string;
  role: Role;
  /** 1–90, default 14. */
  expiresInDays?: number;
  /** Also send the link by e-mail (needs `email` and a ready mail setup, otherwise nothing is created). */
  sendEmail?: boolean;
}

export interface CreatedInvite {
  invite: Invite;
  /** Only returned here, once. Build the URL with `absoluteUrl(registerPath(token))`. */
  token: string;
  /** Only with `sendEmail`: the result of mailing the invitation (it exists either way). */
  mail?: MailResult;
}

export interface ResentInvite {
  invite: Invite;
  /** The new token if the mail was sent (the previous link no longer works); null if it failed (the previous link stays valid). */
  token: string | null;
  mail: MailResult;
}

export interface TestMailResult {
  result: MailResult;
  /** Sanitized SMTP conversation (no credentials). */
  transcript: string[];
}

export interface SettingsPatch {
  registration?: Registration;
  branding?: Branding;
}

const userPath = (id: number) => `/admin/users/${id}`;

/** `GET /api/admin/users` – all accounts including `sessionCount`. */
export const listUsers = async (options: RequestOptions = {}): Promise<AdminUser[]> =>
  (await apiFetch<{ users: AdminUser[] }>('/admin/users', options)).users;

/** `POST /api/admin/users` – creates an account with a password. */
export const createUser = async (input: CreateUserInput): Promise<AdminUser> =>
  (await apiFetch<{ user: AdminUser }>('/admin/users', { method: 'POST', body: input })).user;

/** `PATCH /api/admin/users/{id}` – name, e-mail, role, active flag. */
export const updateUser = async (id: number, patch: UpdateUserInput): Promise<AdminUser> =>
  (await apiFetch<{ user: AdminUser }>(userPath(id), { method: 'PATCH', body: patch })).user;

/** `DELETE /api/admin/users/{id}` – their sessions go to the acting admin; returns how many. */
export const deleteUser = async (id: number): Promise<number> =>
  (await apiFetch<{ ok: true; transferredSessions: number }>(userPath(id), { method: 'DELETE' })).transferredSessions;

/**
 * `POST /api/admin/users/{id}/reset-link` – a one-time password-reset token;
 * with `sendEmail` the link is also mailed to the person.
 */
export const createResetLink = (id: number, options: { sendEmail?: boolean } = {}): Promise<ResetLink> =>
  options.sendEmail
    ? apiFetch<ResetLink>(`${userPath(id)}/reset-link`, { method: 'POST', body: { sendEmail: true }, timeoutMs: MAIL_TIMEOUT_MS })
    : apiFetch<ResetLink>(`${userPath(id)}/reset-link`, { method: 'POST' });

/** `GET /api/admin/invites` – newest first. */
export const listInvites = async (options: RequestOptions = {}): Promise<Invite[]> =>
  (await apiFetch<{ invites: Invite[] }>('/admin/invites', options)).invites;

/** `POST /api/admin/invites`. */
export const createInvite = (input: CreateInviteInput): Promise<CreatedInvite> =>
  apiFetch<CreatedInvite>('/admin/invites', {
    method: 'POST',
    body: input,
    ...(input.sendEmail ? { timeoutMs: MAIL_TIMEOUT_MS } : {}),
  });

/** `POST /api/admin/invites/{id}/send` – mails the invitation again with a new link. */
export const resendInvite = (id: number): Promise<ResentInvite> =>
  apiFetch<ResentInvite>(`/admin/invites/${id}/send`, { method: 'POST', timeoutMs: MAIL_TIMEOUT_MS });

/** `DELETE /api/admin/invites/{id}` – revokes an invitation. */
export const deleteInvite = async (id: number): Promise<void> => {
  await apiFetch<{ ok: true }>(`/admin/invites/${id}`, { method: 'DELETE' });
};

/** `GET /api/admin/settings` – registration and branding. */
export const getAdminSettings = (options: RequestOptions = {}): Promise<AppSettings> =>
  apiFetch<AppSettings>('/admin/settings', options);

/**
 * `PUT /api/admin/settings` – updates registration and/or branding and
 * returns both. Afterwards call `useAuth().setBranding` / `setRegistration`
 * so the running app (title, login page) follows.
 */
export const updateAdminSettings = (patch: SettingsPatch): Promise<AppSettings> =>
  apiFetch<AppSettings>('/admin/settings', { method: 'PUT', body: patch });

/** `GET /api/admin/mail` – SMTP settings (never the password), status, last test, recent mails. */
export const getMailSettings = (options: RequestOptions = {}): Promise<MailSettingsResponse> =>
  apiFetch<MailSettingsResponse>('/admin/mail', options);

/**
 * `PUT /api/admin/mail` – send only changed fields; `password` only when
 * typed. Changing server, port, encryption or username without a password
 * removes the stored one (server rule).
 */
export const updateMailSettings = (smtp: SmtpSettingsPatch): Promise<MailSettingsResponse> =>
  apiFetch<MailSettingsResponse>('/admin/mail', { method: 'PUT', body: { smtp } });

/** `POST /api/admin/mail/test` – test mail with the saved settings (default recipient: yourself). */
export const sendTestMail = (to?: string): Promise<TestMailResult> =>
  apiFetch<TestMailResult>('/admin/mail/test', { method: 'POST', body: to ? { to } : {}, timeoutMs: MAIL_TIMEOUT_MS });
