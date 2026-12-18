/**
 * The endpoint functions in src/lib/api against the in-memory fake API:
 * checks the request shapes and that the fake behaves like docs/API.md, so
 * other tests can rely on it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, setCsrfToken } from '@/lib/api/client';
import * as authApi from '@/lib/api/auth';
import * as adminApi from '@/lib/api/admin';
import { getLibrary, getMe, putLibrary, putPrefs, updateMe } from '@/lib/api/me';
import {
  COMMIT_ID_PATTERN,
  createCommitId,
  createSession,
  deleteSession,
  duplicateSession,
  getSession,
  getSessionVersion,
  listSessions,
  renameSession,
  saveSession,
  setSessionPrefs,
  transferSession,
} from '@/lib/api/sessions';
import {
  getSessionMembers,
  getShares,
  leaveSession,
  removeShare,
  setAgendaLink,
  setEditLink,
  setPublicLink,
  setShare,
} from '@/lib/api/shares';
import { getAgendaSession, getAgendaSessionVersion, getPublicSession, getPublicSessionVersion, joinSession } from '@/lib/api/publicLinks';
import { getAgendaLive } from '@/lib/api/live';
import { searchUsers } from '@/lib/api/users';
import { listAttachments, publicAttachmentUrl, sessionAttachmentUrl, uploadAttachment } from '@/lib/api/attachments';
import type { AttachmentRef } from '@/types/workshop';
import { createFakeApi, emptySessionData, type FakeApi } from './fake-api';
import { makeBlock } from './test-helpers';

let api: FakeApi;

const loginAs = (userId: number) => setCsrfToken(api.loginAs(userId));

beforeEach(() => {
  api = createFakeApi({
    users: [
      { name: 'Alex Admin', email: 'alex@example.org', role: 'admin', password: 'alex-passwort' },
      { name: 'Bea', email: 'bea@example.org' },
      { name: 'Can', email: 'can@example.org' },
    ],
  });
  api.install();
});

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

describe('auth endpoints', () => {
  it('reports setup state, logs in and exposes the CSRF token', async () => {
    const before = await authApi.getAuthState();
    expect(before).toMatchObject({ setupRequired: false, user: null, csrfToken: null, prefs: null });

    const session = await authApi.login({ email: 'alex@example.org', password: 'alex-passwort' });
    expect(session.user.name).toBe('Alex Admin');
    expect(session.csrfToken).toBe(api.csrfToken);

    const after = await authApi.getAuthState();
    expect(after.user?.id).toBe(1);
    expect(after.csrfToken).toBe(session.csrfToken);
  });

  it('answers wrong credentials with 401 and too many attempts with 429 + Retry-After', async () => {
    api = createFakeApi({ users: [{ email: 'a@example.org' }], loginAttemptLimit: 2 });
    api.install();
    for (let i = 0; i < 2; i += 1) {
      await expect(authApi.login({ email: 'a@example.org', password: 'falsch' })).rejects.toMatchObject({ status: 401 });
    }
    await expect(authApi.login({ email: 'a@example.org', password: 'falsch' }))
      .rejects.toMatchObject({ status: 429, code: 'rate_limited', retryAfterMs: 900_000 });
  });

  it('creates the first admin only while no account exists', async () => {
    api = createFakeApi({ setupToken: 'geheim' });
    api.install();
    expect((await authApi.getAuthState()).setupRequired).toBe(true);

    await expect(authApi.setupFirstAdmin({ name: 'Erste', email: 'erste@example.org', password: 'passwort1234' }))
      .rejects.toMatchObject({ status: 403 });
    const created = await authApi.setupFirstAdmin({ name: 'Erste', email: 'erste@example.org', password: 'passwort1234', setupToken: 'geheim' });
    expect(created.user.role).toBe('admin');
    await expect(authApi.setupFirstAdmin({ name: 'Zweite', email: 'z@example.org', password: 'passwort1234', setupToken: 'geheim' }))
      .rejects.toMatchObject({ status: 409, code: 'setup_done' });
  });

  it('registers with a single-use invitation', async () => {
    loginAs(1);
    const { token } = await adminApi.createInvite({ role: 'user', email: 'neu@example.org' });
    api.logout();
    setCsrfToken(null);

    expect(await authApi.getInviteInfo(token)).toEqual({ valid: true, email: 'neu@example.org', role: 'user' });
    const registered = await authApi.register({ name: 'Neu', email: 'neu@example.org', password: 'passwort1234', inviteToken: token });
    expect(registered.user.email).toBe('neu@example.org');
    expect(await authApi.getInviteInfo(token)).toMatchObject({ valid: false });
  });

  it('rejects public writes without X-Requested-With and logged-in writes without CSRF token', async () => {
    const raw = await fetch('/api/auth/login', { method: 'POST', body: '{}' });
    expect(raw.status).toBe(403);
    expect(await raw.json()).toMatchObject({ error: 'csrf' });

    api.loginAs(2);
    await expect(createSession()).rejects.toMatchObject({ status: 403, code: 'csrf' });
  });

  it('resets a password via an admin-made link', async () => {
    loginAs(1);
    const { token } = await adminApi.createResetLink(2);
    expect(await authApi.getResetInfo(token)).toEqual({ valid: true, email: 'bea@example.org' });
    const result = await authApi.resetPassword({ token, password: 'neues-passwort-1' });
    expect(result.user.id).toBe(2);
    expect(await authApi.getResetInfo(token)).toMatchObject({ valid: false });
  });
});

describe('session endpoints', () => {
  beforeEach(() => loginAs(2));

  it('creates, lists, reads and polls a session', async () => {
    const created = await createSession();
    expect(created).toMatchObject({ permission: 'owner', title: 'Neue Session', version: 1, commitId: null });
    expect(created.data.items).toEqual([]);

    expect((await listSessions()).map((s) => s.id)).toEqual([created.id]);
    expect((await getSession(created.id)).id).toBe(created.id);
    expect(await getSessionVersion(created.id)).toMatchObject({ version: 1, updatedBy: { id: 2, name: 'Bea' }, commitId: null });
  });

  it('saves with optimistic versioning and returns a conflict with the current state', async () => {
    const created = await createSession({ data: emptySessionData('Plan') });
    const data = { ...created.data, items: [makeBlock({ title: 'Start' })] };
    const commitId = createCommitId();
    expect(commitId).toMatch(COMMIT_ID_PATTERN);

    const saved = await saveSession(created.id, { data, baseVersion: 1, commitId });
    expect(saved).toMatchObject({ status: 'saved', version: 2 });
    expect(await getSessionVersion(created.id)).toMatchObject({ version: 2, commitId });

    const stale = await saveSession(created.id, { data, baseVersion: 1, commitId: createCommitId() });
    expect(stale.status).toBe('conflict');
    if (stale.status === 'conflict') {
      expect(stale.session).toMatchObject({ version: 2, commitId });
      expect(stale.session.data.items).toHaveLength(1);
    }
  });

  it('lets view-only people read but not save (403) and hides foreign sessions (404)', async () => {
    const owned = api.addSession({ ownerId: 1, shares: { 2: 'view' } });
    const foreign = api.addSession({ ownerId: 3 });

    const detail = await getSession(owned.id);
    expect(detail).toMatchObject({ permission: 'view', publicToken: null, editToken: null });
    await expect(saveSession(owned.id, { data: detail.data, baseVersion: 1 })).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    await expect(getSession(foreign.id)).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });

  it('renames, duplicates, transfers and deletes', async () => {
    const created = await createSession();
    expect((await renameSession(created.id, 'Klausur')).title).toBe('Klausur');
    const copy = await duplicateSession(created.id);
    expect(copy.title).toBe('Klausur (Kopie)');

    const moved = await transferSession(created.id, 3);
    expect(moved).toMatchObject({ permission: 'edit', owner: { id: 3, name: 'Can' } });
    await expect(deleteSession(created.id)).rejects.toMatchObject({ status: 403 });
    await deleteSession(copy.id);
    expect((await listSessions()).map((s) => s.id)).toEqual([created.id]);
  });

  it('shares with people, toggles links and serves the public view', async () => {
    const created = await createSession({ data: emptySessionData('Teilen') });
    expect((await setShare(created.id, 3, 'edit')).shares).toMatchObject([{ user: { id: 3 }, permission: 'edit' }]);
    await expect(setShare(created.id, 2, 'view')).rejects.toMatchObject({ status: 422, fields: { userId: expect.any(String) } });

    // The owner (Bea) is listed from the start; the share added Can (wave 6): version 2. The
    // public view leaves out persons with an account that nobody is assigned to.
    expect((await getSession(created.id)).data.persons.map((person) => [person.name, person.userId])).toEqual([['Bea', 2], ['Can', 3]]);
    const publicToken = await setPublicLink(created.id, true);
    expect(publicToken).toEqual(expect.any(String));
    const shown = await getPublicSession(publicToken!);
    expect(shown).toMatchObject({ title: 'Teilen', version: 2 });
    expect(shown.data.persons).toEqual([]);
    expect(await getPublicSessionVersion(publicToken!)).toMatchObject({ version: 2 });
    const renewed = await setPublicLink(created.id, true);
    expect(renewed).not.toBe(publicToken);
    await expect(getPublicSession(publicToken!)).rejects.toMatchObject({ status: 404 });

    const editToken = await setEditLink(created.id, true);
    expect(await getShares(created.id)).toMatchObject({ publicToken: renewed, editToken });
    expect((await removeShare(created.id, 3)).shares).toEqual([]);
    // No access any more and assigned nowhere: Can's person is gone again.
    expect((await getSession(created.id)).data.persons.map((person) => person.name)).toEqual(['Bea']);
    expect(await setEditLink(created.id, false)).toBeNull();
  });

  it('lists the members (owner first, no emails; permissions only for editors) and strips account links publicly', async () => {
    api.setAvatar(1);
    const session = api.addSession({
      ownerId: 1,
      shares: { 2: 'edit', 3: 'view' },
      publicToken: 'public-token-1',
      data: {
        ...emptySessionData('Mitglieder'),
        persons: [{ id: 'p1', name: 'Bea', color: '#1d4ed8', userId: 2 }],
        // Assigned: the public view keeps Bea (without the link); unassigned account persons are left out.
        items: [{ id: 'b1', type: 'block', title: 'Begrüßung', duration: 10, blockTypeId: null, notes: '', personIds: ['p1'] }],
      },
    });
    const members = await getSessionMembers(session.id);
    expect(api.requestsTo('GET', `/sessions/${session.id}/members`)).toHaveLength(1);
    expect(members).toEqual([
      { id: 1, name: 'Alex Admin', avatarUrl: expect.stringMatching(/^\/api\/users\/1\/avatar\?v=/), permission: 'owner' },
      { id: 2, name: 'Bea', avatarUrl: null, permission: 'edit' },
      { id: 3, name: 'Can', avatarUrl: null, permission: 'view' },
    ]);
    expect(JSON.stringify(members)).not.toContain('@');

    loginAs(3);
    expect((await getSessionMembers(session.id)).map((member) => Object.keys(member).sort())).toEqual([
      ['avatarUrl', 'id', 'name'],
      ['avatarUrl', 'id', 'name'],
      ['avatarUrl', 'id', 'name'],
    ]);
    expect((await getSession(session.id)).data.persons).toEqual([{ id: 'p1', name: 'Bea', color: '#1d4ed8', userId: 2 }]);
    expect((await getPublicSession('public-token-1')).data.persons).toEqual([{ id: 'p1', name: 'Bea', color: '#1d4ed8' }]);

    const foreign = api.addSession({ ownerId: 1 });
    await expect(getSessionMembers(foreign.id)).rejects.toMatchObject({ status: 404 });
  });

  it('serves the Ablauf-Link on its own token with only the agenda, and opens nothing else with it', async () => {
    const session = api.addSession({
      ownerId: 2,
      publicToken: 'public-token-1',
      data: {
        ...emptySessionData('Parteitag'),
        persons: [{ id: 'p1', name: 'Geheimname', color: '#1d4ed8', userId: 3 }],
        fields: [{ id: 'f1', name: 'Geheimfeld', type: 'longtext' }],
        items: [makeBlock({ id: 'b1', title: 'Begrüßung', duration: 15, notes: 'Geheime Notiz', personIds: ['p1'], fieldValues: { f1: 'geheim' } })],
      },
    });
    const agendaToken = await setAgendaLink(session.id, true);
    expect(agendaToken).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(api.requestsTo('POST', `/sessions/${session.id}/agenda-link`).at(-1)?.body).toEqual({ enabled: true });
    expect(await getShares(session.id)).toMatchObject({ publicToken: 'public-token-1', agendaToken });
    expect((await getSession(session.id)).agendaToken).toBe(agendaToken);
    expect((await listSessions()).find((entry) => entry.id === session.id)).toMatchObject({ hasAgendaLink: true, isPublic: true });

    const agenda = await getAgendaSession(agendaToken!);
    expect(api.requestsTo('GET', `/agenda/${agendaToken}`)).toHaveLength(1);
    expect(agenda).toMatchObject({ title: 'Parteitag', version: 1 });
    expect(agenda.data.items).toEqual([
      { id: 'b1', type: 'block', title: 'Begrüßung', blockTypeId: null, duration: 15, notes: '' },
    ]);
    expect(agenda.data.persons).toEqual([]);
    expect(agenda.data).not.toHaveProperty('fields');
    expect(JSON.stringify(agenda)).not.toMatch(/Geheim|geheim/);
    expect(await getAgendaSessionVersion(agendaToken!)).toMatchObject({ version: 1 });
    expect(await getAgendaLive(agendaToken!)).toMatchObject({ live: { version: 0, state: null } });

    // Each token opens only its own view.
    await expect(getPublicSession(agendaToken!)).rejects.toMatchObject({ status: 404 });
    await expect(getAgendaSession('public-token-1')).rejects.toMatchObject({ status: 404 });

    const renewed = await setAgendaLink(session.id, true);
    expect(renewed).not.toBe(agendaToken);
    await expect(getAgendaSession(agendaToken!)).rejects.toMatchObject({ status: 404 });
    expect(await setAgendaLink(session.id, false)).toBeNull();
    await expect(getAgendaSessionVersion(renewed!)).rejects.toMatchObject({ status: 404 });
    await expect(getAgendaLive(renewed!)).rejects.toMatchObject({ status: 404 });
    expect(await getPublicSession('public-token-1')).toMatchObject({ title: 'Parteitag' });
  });

  it('keeps favourite and archive per person, without changing the session', async () => {
    const session = api.addSession({ ownerId: 2, shares: { 3: 'view' } });
    expect(await setSessionPrefs(session.id, { favorite: true })).toEqual({ favorite: true, archivedAt: null });
    expect(api.requestsTo('PATCH', `/sessions/${session.id}/prefs`).at(-1)?.body).toEqual({ favorite: true });
    const archived = await setSessionPrefs(session.id, { archived: true });
    expect(archived).toEqual({ favorite: true, archivedAt: expect.any(String) });
    // Setting it again keeps the first time.
    expect(await setSessionPrefs(session.id, { archived: true })).toEqual(archived);
    expect((await listSessions()).find((entry) => entry.id === session.id)).toMatchObject({
      favorite: true,
      archivedAt: archived.archivedAt,
      version: 1,
    });
    expect(await getSession(session.id)).toMatchObject({ favorite: true, archivedAt: archived.archivedAt });

    await expect(setSessionPrefs(session.id, {})).rejects.toMatchObject({ status: 422, fields: { favorite: expect.any(String) } });
    await expect(setSessionPrefs(session.id, { archived: 'ja' as unknown as boolean })).rejects.toMatchObject({
      status: 422,
      fields: { archived: expect.any(String) },
    });

    loginAs(3);
    expect((await listSessions()).find((entry) => entry.id === session.id)).toMatchObject({ favorite: false, archivedAt: null });
    expect(await setSessionPrefs(session.id, { archived: true })).toMatchObject({ favorite: false });
    loginAs(1);
    await expect(setSessionPrefs(session.id, { favorite: true })).rejects.toMatchObject({ status: 404 });
  });

  it('redeems an edit link and lets the person leave the session again', async () => {
    const session = api.addSession({ ownerId: 1, editToken: 'edit-token-1' });
    expect(await joinSession('edit-token-1')).toBe(session.id);
    expect((await getSession(session.id)).permission).toBe('edit');
    await leaveSession(session.id);
    await expect(getSession(session.id)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('own account and admin endpoints', () => {
  it('reads and writes profile, prefs and library', async () => {
    loginAs(2);
    expect(await getMe()).toMatchObject({ user: { name: 'Bea' }, prefs: null });
    expect((await updateMe({ name: 'Bea B.' })).name).toBe('Bea B.');
    await expect(updateMe({ email: 'alex@example.org' })).rejects.toMatchObject({ status: 422, fields: { email: expect.any(String) } });

    expect(await putPrefs({ v: 1, locale: 'en' })).toEqual({ v: 1, locale: 'en' });
    expect((await getMe()).prefs).toEqual({ v: 1, locale: 'en' });

    expect(await getLibrary()).toEqual({ library: null, updatedAt: null });
    const updatedAt = await putLibrary({ v: 1, blocks: [] });
    expect(await getLibrary()).toEqual({ library: { v: 1, blocks: [] }, updatedAt });
  });

  it('searches other active people', async () => {
    loginAs(2);
    expect((await searchUsers('')).map((u) => u.name)).toEqual(['Alex Admin', 'Can']);
    expect((await searchUsers('ca')).map((u) => u.email)).toEqual(['can@example.org']);
  });

  it('keeps admin endpoints to admins and protects the last admin', async () => {
    loginAs(2);
    await expect(adminApi.listUsers()).rejects.toMatchObject({ status: 403 });

    loginAs(1);
    expect((await adminApi.listUsers()).map((u) => u.sessionCount)).toEqual([0, 0, 0]);
    await expect(adminApi.updateUser(1, { role: 'user' })).rejects.toMatchObject({ status: 422 });
    expect((await adminApi.updateUser(3, { isActive: false })).isActive).toBe(false);

    const settings = await adminApi.updateAdminSettings({ registration: { mode: 'open', allowedDomains: ['example.org'] } });
    expect(settings.registration.mode).toBe('open');
    expect((await authApi.getAuthState()).registration).toEqual({ mode: 'open', allowedDomains: ['example.org'] });
  });
});

describe('fault injection', () => {
  it('can lose the response of a request the server applied', async () => {
    loginAs(2);
    const created = await createSession();
    api.fail({ method: 'PUT', path: `/sessions/${created.id}`, network: 'after' });

    await expect(saveSession(created.id, { data: created.data, baseVersion: 1, commitId: 'lost-write' }))
      .rejects.toMatchObject({ status: 0, code: 'network' });
    expect(await getSessionVersion(created.id)).toMatchObject({ version: 2, commitId: 'lost-write' });
  });

  it('answers with an injected HTTP error once', async () => {
    loginAs(2);
    api.fail({ method: 'GET', path: '/sessions', status: 503, retryAfterSeconds: 5 });
    await expect(listSessions()).rejects.toMatchObject({ status: 503, retryAfterMs: 5_000 });
    await expect(listSessions()).resolves.toEqual([]);
  });
});

describe('attachment endpoints', () => {
  const pdf = (name = 'Antrag.pdf', content = '%PDF-1.4 x') => new File([content], name, { type: 'application/pdf' });
  const planWith = (...refs: AttachmentRef[]) => ({
    ...emptySessionData(),
    fields: [{ id: 'f', name: 'Anhänge', type: 'file' as const }],
    items: [makeBlock({ id: 'b', fieldValues: { f: refs } })],
  });

  it('names the upload limit in the auth state', async () => {
    expect((await authApi.getAuthState()).limits).toEqual({ attachmentMaxBytes: 10 * 1024 * 1024 });
  });

  it('uploads as multipart without a JSON content type and lists the file', async () => {
    loginAs(2);
    const session = await createSession();
    const ref = await uploadAttachment(session.id, pdf());

    expect(ref).toMatchObject({ name: 'Antrag.pdf', mime: 'application/pdf', size: 10 });
    expect(ref.attachmentId).toMatch(/^[A-Za-z0-9]{16}$/);
    const request = api.requestsTo('POST', `/sessions/${session.id}/attachments`)[0];
    expect(request.body).toBeInstanceOf(FormData);
    expect(request.headers.get('Content-Type')).toBeNull();
    expect(request.headers.get('X-CSRF-Token')).toBe(api.csrfToken);

    const list = await listAttachments(session.id);
    expect(list.attachments).toEqual([expect.objectContaining({ ...ref, referenced: false, inVersions: false })]);
    expect(list.usage.sessionBytes).toBe(10);
    // A saved version that mentions the file holds it (AttachmentInfo.inVersions).
    const held = structuredClone(api.sessions.get(session.id)!.data);
    held.items = [{ id: 'b1', type: 'block', title: 'B', duration: 10, notes: '', blockTypeId: null, fieldValues: { f1: [ref] } }];
    api.addVersion(session.id, { data: held });
    expect((await listAttachments(session.id)).attachments).toEqual([expect.objectContaining({ referenced: false, inVersions: true })]);
    expect(sessionAttachmentUrl(session.id, ref.attachmentId)).toBe(`/api/sessions/${session.id}/attachments/${ref.attachmentId}`);
    expect(publicAttachmentUrl('tok en', 'a')).toBe('/api/public/tok%20en/attachments/a');
  });

  it('rejects files that are too large, of a forbidden type, and uploads by view-only people', async () => {
    loginAs(2);
    const session = await createSession();
    api.attachmentMaxBytes = 5;
    await expect(uploadAttachment(session.id, pdf())).rejects.toMatchObject({ status: 413, code: 'payload_too_large' });
    api.attachmentMaxBytes = 1024;
    await expect(uploadAttachment(session.id, new File(['<svg/>'], 'bild.svg'))).rejects.toMatchObject({
      status: 422,
      fields: { file: expect.any(String) },
    });
    api.attachmentMaxBytes = 0;
    await expect(uploadAttachment(session.id, pdf())).rejects.toMatchObject({ status: 422 });

    api.attachmentMaxBytes = 1024;
    await setShare(session.id, 3, 'view');
    loginAs(3);
    await expect(uploadAttachment(session.id, pdf())).rejects.toMatchObject({ status: 403 });
  });

  it('shows editors only used files and their own unsaved uploads, like the server', async () => {
    loginAs(2);
    const session = await createSession();
    const ownerUpload = await uploadAttachment(session.id, pdf('Eigentuemerin.pdf'));
    await setShare(session.id, 3, 'edit');
    loginAs(3);
    const own = await uploadAttachment(session.id, pdf('Eigen.pdf'));
    expect((await listAttachments(session.id)).attachments.map((a) => a.attachmentId)).toEqual([own.attachmentId]);
    const copy = await createSession({ data: planWith(ownerUpload), attachmentsFrom: { sessionId: session.id } });
    expect((await listAttachments(copy.id)).attachments).toEqual([]);
    loginAs(2);
    expect((await listAttachments(session.id)).attachments.map((a) => a.attachmentId).sort())
      .toEqual([ownerUpload.attachmentId, own.attachmentId].sort());
  });

  it('copies the files a new session refers to with attachmentsFrom', async () => {
    loginAs(2);
    const source = await createSession();
    const used = await uploadAttachment(source.id, pdf());
    await uploadAttachment(source.id, pdf('Unbenutzt.pdf'));

    const copy = await createSession({ data: planWith(used), attachmentsFrom: { sessionId: source.id } });
    expect((await listAttachments(copy.id)).attachments.map((a) => a.attachmentId)).toEqual([used.attachmentId]);
    expect(api.requestsTo('POST', '/sessions').at(-1)!.body).toMatchObject({ attachmentsFrom: { sessionId: source.id } });

    await expect(createSession({ data: planWith(used), attachmentsFrom: { sessionId: 'nope' } })).rejects.toMatchObject({
      status: 422,
      fields: { attachmentsFrom: expect.any(String) },
    });
  });
});

describe('e-mail sending endpoints (admin)', () => {
  const useMail = (mode: 'off' | 'ready' | 'locked') => {
    api = createFakeApi({ users: [{ name: 'Alex Admin', email: 'alex@example.org', role: 'admin' }, { name: 'Bea', email: 'bea@example.org' }], mail: mode });
    api.install();
    loginAs(1);
  };

  it('reads and changes the SMTP settings without ever returning the password', async () => {
    useMail('off');
    const before = await adminApi.getMailSettings();
    expect(before).toMatchObject({ source: 'settings', smtp: { enabled: false, passwordSet: false }, status: { ready: false } });
    expect(before.status.problems.map((p) => p.code)).toEqual(['not_configured']);
    const saved = await adminApi.updateMailSettings({ enabled: true, host: 'smtp.example.org', username: 'u', password: 'geheim', fromAddress: 'a@example.org' });
    expect(api.requestsTo('PUT', '/admin/mail').at(-1)?.body).toEqual({
      smtp: { enabled: true, host: 'smtp.example.org', username: 'u', password: 'geheim', fromAddress: 'a@example.org' },
    });
    expect(saved.smtp).toMatchObject({ passwordSet: true, host: 'smtp.example.org' });
    expect(JSON.stringify(saved)).not.toContain('geheim');
    expect(saved.status.ready).toBe(true);
    // Changing the server without a password drops the stored one (server rule).
    expect((await adminApi.updateMailSettings({ host: 'other.example.org' })).smtp.passwordSet).toBe(false);
    await expect(adminApi.updateMailSettings({ port: 0 })).rejects.toMatchObject({ status: 422, fields: { 'smtp.port': expect.any(String) } });
  });

  it('answers 409 mail_locked when the settings come from the environment', async () => {
    useMail('locked');
    expect((await adminApi.getMailSettings()).source).toBe('environment');
    await expect(adminApi.updateMailSettings({ host: 'x.example.org' })).rejects.toMatchObject({ status: 409, code: 'mail_locked' });
  });

  it('sends test mails, invitations (create and resend) and password links', async () => {
    useMail('ready');
    const test = await adminApi.sendTestMail('bea@example.org');
    expect(api.requestsTo('POST', '/admin/mail/test').at(-1)?.body).toEqual({ to: 'bea@example.org' });
    expect(test.result).toMatchObject({ status: 'sent', to: 'bea@example.org' });
    expect(test.transcript.length).toBeGreaterThan(0);
    await adminApi.sendTestMail();
    expect(api.requestsTo('POST', '/admin/mail/test').at(-1)?.body).toEqual({});

    const created = await adminApi.createInvite({ email: 'neu@example.org', role: 'user', sendEmail: true });
    expect(api.requestsTo('POST', '/admin/invites').at(-1)?.body).toEqual({ email: 'neu@example.org', role: 'user', sendEmail: true });
    expect(created.mail).toMatchObject({ status: 'sent', to: 'neu@example.org' });
    expect(created.invite.mail).toMatchObject({ sentCount: 1, lastStatus: 'sent' });
    expect(api.mail.sent.at(-1)).toMatchObject({ kind: 'invite', token: created.token });

    const resent = await adminApi.resendInvite(created.invite.id);
    expect(api.requestsTo('POST', `/admin/invites/${created.invite.id}/send`)).toHaveLength(1);
    expect(resent.token).not.toBe(created.token);
    expect(resent.invite.mail).toMatchObject({ sentCount: 2 });
    api.mail.failNext = 'recipient_rejected';
    const failed = await adminApi.resendInvite(created.invite.id);
    expect(failed).toMatchObject({ token: null, mail: { status: 'failed', error: { code: 'recipient_rejected' } } });

    await expect(adminApi.createInvite({ role: 'user', sendEmail: true })).rejects.toMatchObject({ status: 422, fields: { email: expect.any(String) } });

    const reset = await adminApi.createResetLink(2, { sendEmail: true });
    expect(api.requestsTo('POST', '/admin/users/2/reset-link').at(-1)?.body).toEqual({ sendEmail: true });
    expect(reset.mail).toMatchObject({ status: 'sent', to: 'bea@example.org' });
    const plain = await adminApi.createResetLink(2);
    expect(plain.mail).toBeUndefined();
    expect(api.requestsTo('POST', '/admin/users/2/reset-link').at(-1)?.body).toBeUndefined();
  });

  it('answers 409 mail_unavailable when mail is not ready, and creates nothing', async () => {
    useMail('off');
    await expect(adminApi.sendTestMail()).rejects.toMatchObject({ status: 409, code: 'mail_unavailable' });
    await expect(adminApi.createInvite({ email: 'neu@example.org', role: 'user', sendEmail: true }))
      .rejects.toMatchObject({ status: 409, code: 'mail_unavailable', body: { problem: 'not_configured' } });
    expect(api.invites).toHaveLength(0);
  });

  it('waits longer than the default 15 s for calls that send a mail', async () => {
    useMail('ready');
    vi.useFakeTimers();
    try {
      api.fail({ method: 'POST', path: '/admin/mail/test', delayMs: 30_000 });
      const pending = adminApi.sendTestMail();
      const settled = expect(pending).resolves.toMatchObject({ result: { status: 'sent' } });
      await vi.advanceTimersByTimeAsync(30_100);
      await settled;
      // The fake notices the abort (after MAIL_TIMEOUT_MS) when its delay ends.
      api.fail({ method: 'POST', path: '/admin/mail/test', delayMs: adminApi.MAIL_TIMEOUT_MS + 5_000 });
      const tooSlow = adminApi.sendTestMail();
      const timedOut = expect(tooSlow).rejects.toMatchObject({ code: 'timeout' });
      await vi.advanceTimersByTimeAsync(adminApi.MAIL_TIMEOUT_MS + 5_100);
      await timedOut;
    } finally {
      vi.useRealTimers();
    }
  });
});
