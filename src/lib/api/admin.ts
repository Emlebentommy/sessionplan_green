/**
 * Administration endpoints (`/api/admin/*`, role `admin` only): people,
 * invitations, registration and branding settings.
 *
 * Server-side safeguards (all answered with 422): an admin cannot delete,
 * deactivate or demote themselves, and there is always one active admin.
 */
import { apiFetch, type ApiFetchOptions } from './client';
import type { AdminUser, AppSettings, Branding, Invite, Registration, Role } from './types';

type RequestOptions = Pick<ApiFetchOptions, 'signal'>;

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
}

export interface CreateInviteInput {
  /** Restricts the invite to this address; omit for "anyone with the link". */
  email?: string;
  role: Role;
  /** 1–90, default 14. */
  expiresInDays?: number;
}

export interface CreatedInvite {
  invite: Invite;
  /** Only returned here, once. Build the URL with `absoluteUrl(registerPath(token))`. */
  token: string;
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

/** `POST /api/admin/users/{id}/reset-link` – a one-time password-reset token. */
export const createResetLink = (id: number): Promise<ResetLink> =>
  apiFetch<ResetLink>(`${userPath(id)}/reset-link`, { method: 'POST' });

/** `GET /api/admin/invites` – newest first. */
export const listInvites = async (options: RequestOptions = {}): Promise<Invite[]> =>
  (await apiFetch<{ invites: Invite[] }>('/admin/invites', options)).invites;

/** `POST /api/admin/invites`. */
export const createInvite = (input: CreateInviteInput): Promise<CreatedInvite> =>
  apiFetch<CreatedInvite>('/admin/invites', { method: 'POST', body: input });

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
