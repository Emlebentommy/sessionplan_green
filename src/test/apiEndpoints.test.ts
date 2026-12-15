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
  transferSession,
} from '@/lib/api/sessions';
import { getShares, leaveSession, removeShare, setEditLink, setPublicLink, setShare } from '@/lib/api/shares';
import { getPublicSession, getPublicSessionVersion, joinSession } from '@/lib/api/publicLinks';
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

    const publicToken = await setPublicLink(created.id, true);
    expect(publicToken).toEqual(expect.any(String));
    expect(await getPublicSession(publicToken!)).toMatchObject({ title: 'Teilen', version: 1 });
    expect(await getPublicSessionVersion(publicToken!)).toMatchObject({ version: 1 });
    const renewed = await setPublicLink(created.id, true);
    expect(renewed).not.toBe(publicToken);
    await expect(getPublicSession(publicToken!)).rejects.toMatchObject({ status: 404 });

    const editToken = await setEditLink(created.id, true);
    expect(await getShares(created.id)).toMatchObject({ publicToken: renewed, editToken });
    expect((await removeShare(created.id, 3)).shares).toEqual([]);
    expect(await setEditLink(created.id, false)).toBeNull();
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
    expect(list.attachments).toEqual([expect.objectContaining({ ...ref, referenced: false })]);
    expect(list.usage.sessionBytes).toBe(10);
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
