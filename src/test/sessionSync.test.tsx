/**
 * Server sync of a stored session (useWorkshop + useWorkshopServerSync) against
 * the fake API: debounced saves, polling, conflicts, lost responses (commitId),
 * retries, permissions, deletion, an ended login and unsaved edits kept across
 * a reload or the trip through the login page; rebasing onto a newer server
 * state (persons the server adds or removes, text-only local edits).
 */
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBlockFormState } from '@/hooks/useBlockFormState';
import { useWorkshop } from '@/hooks/useWorkshop';
import { DEBOUNCE_TIMES, POLLING_INTERVALS, SERVER_PUT_RETRY_MS } from '@/lib/timing';
import { readUnsavedEdits, stashUnsavedEdits } from '@/lib/unsavedSessionEdits';
import type { Person, WorkshopData, WorkshopItem } from '@/types/workshop';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { GUEST_ID, OWNER_ID, serveSession, stopServing, type ServeSessionOptions } from './planner-session';

const withTitle = (title: string) => makeWorkshop({ workshop: { ...makeWorkshop().workshop, title } });

/**
 * The fake API plus the transport faults it cannot inject on its own: a
 * response held back until released, GETs held back (they read the server
 * state on release), a PUT that times out and reaches the server only later,
 * and a server without commitId support.
 */
function createServer(options: ServeSessionOptions = {}, data: WorkshopData = makeWorkshop()) {
  const served = serveSession(data, options);
  const { api, sessionId } = served;
  const session = () => api.sessions.get(sessionId)!;
  const s = {
    ...served,
    heldResponses: [] as (() => void)[],
    heldGets: [] as (() => void)[],
    lateArrivals: [] as (() => void)[],
    holdNextPut: false,
    holdGets: false,
    lateNextPut: false,
    ignoreCommitIds: false,
    version: () => session().version,
    title: () => session().data.workshop.title,
    puts: () => api.requestsTo('PUT', `/sessions/${sessionId}`).map((r) => r.body as { baseVersion: number; commitId?: string }),
    gets: () => api.requests.filter((r) => r.method === 'GET').length,
    foreignWrite: (title: string) => {
      api.editSessionAs(sessionId, options.as && options.as !== 'owner' ? OWNER_ID : GUEST_ID, withTitle(title));
    },
  };
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    if (method === 'PUT' && s.ignoreCommitIds && typeof init.body === 'string') {
      const { commitId: _ignored, ...rest } = JSON.parse(init.body);
      init = { ...init, body: JSON.stringify(rest) };
    }
    if (method === 'PUT' && s.lateNextPut) {
      s.lateNextPut = false;
      s.lateArrivals.push(() => { void api.fetch(input, init); });
      throw new TypeError('Failed to fetch');
    }
    if (method === 'GET' && s.holdGets) await new Promise<void>((resolve) => s.heldGets.push(resolve));
    const response = await api.fetch(input, init);
    if (method === 'PUT' && s.holdNextPut) {
      s.holdNextPut = false;
      await new Promise<void>((resolve) => s.heldResponses.push(resolve));
    }
    return response;
  });
  return s;
}

/** Advances fake time and lets the fake API's answers (microtasks) arrive. */
const tick = (ms = 0) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(0);
});

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

const setOnline = (online: boolean) => {
  if (online) delete (navigator as { onLine?: boolean }).onLine;
  else Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
};

describe('session sync', () => {
  let server: ReturnType<typeof createServer>;

  const openSession = async () => {
    const hook = renderHook(() => useWorkshop(server.source), { wrapper });
    await tick();
    expect(hook.result.current.isLoading).toBe(false);
    return hook;
  };
  type Hook = Awaited<ReturnType<typeof openSession>>;
  const edit = (hook: Hook, title: string) => {
    act(() => hook.result.current.updateMetadata({ title }));
  };
  const hasConflict = (hook: Hook) => hook.result.current.incomingUpdate !== null;
  const localTitle = (hook: Hook) => hook.result.current.workshop.workshop.title;

  beforeEach(() => {
    clearAllStorage();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    server = createServer();
  });

  afterEach(() => {
    setOnline(true);
    stopServing();
    vi.useRealTimers();
  });

  describe('working alone never shows a conflict', () => {
    it('saves an edit once after the debounce, with commitId and stats', async () => {
      const hook = await openSession();
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.puts()).toHaveLength(1);
      expect(server.puts()[0]).toMatchObject({ baseVersion: 1, stats: { itemCount: 0, totalDuration: 0, dayCount: null } });
      expect(server.puts()[0].commitId).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(server.title()).toBe('One');
      expect(hook.result.current.hasUnsyncedChanges).toBe(false);
    });

    it('keeps the version when editing during a running PUT', async () => {
      const hook = await openSession();
      server.holdNextPut = true;
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      edit(hook, 'Two');
      server.heldResponses.forEach((release) => release());
      await tick();
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.puts().map((put) => put.baseVersion)).toEqual([1, 2]);
      expect(hasConflict(hook)).toBe(false);
      expect(server.title()).toBe('Two');
      expect(hook.result.current.hasUnsyncedChanges).toBe(false);
    });

    it('runs one PUT at a time and merges edits made meanwhile into one follow-up', async () => {
      const hook = await openSession();
      server.holdNextPut = true;
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      edit(hook, 'Two');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      edit(hook, 'Three');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.puts()).toHaveLength(1);
      server.heldResponses.forEach((release) => release());
      await tick();
      expect(server.puts()).toHaveLength(2);
      expect(server.title()).toBe('Three');
      expect(hasConflict(hook)).toBe(false);
    });

    it('saves during continuous typing after the maximum wait at the latest', async () => {
      const hook = await openSession();
      const step = DEBOUNCE_TIMES.SERVER_PUT / 2;
      for (let elapsed = 0; elapsed < DEBOUNCE_TIMES.SERVER_PUT_MAX_WAIT - step; elapsed += step) {
        edit(hook, `Typing ${elapsed}`);
        await tick(step);
      }
      expect(server.puts()).toHaveLength(0);
      edit(hook, 'Typing on');
      await tick(step);
      expect(server.puts()).toHaveLength(1);
    });

    it('does not poll while a PUT runs or is due', async () => {
      const hook = await openSession();
      const getsBefore = server.gets();
      edit(hook, 'One');
      act(() => { window.dispatchEvent(new Event('focus')); });
      await tick();
      expect(server.gets()).toBe(getsBefore);
      server.holdNextPut = true;
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      act(() => { window.dispatchEvent(new Event('focus')); });
      await tick();
      expect(server.gets()).toBe(getsBefore);
      server.heldResponses.forEach((release) => release());
      await tick();
      expect(hasConflict(hook)).toBe(false);
    });

    it('polls the cheap version first and loads the plan only when it changed', async () => {
      await openSession();
      await tick(POLLING_INTERVALS.IDLE);
      expect(server.api.requestsTo('GET', `/sessions/${server.sessionId}/version`).length).toBeGreaterThan(0);
      expect(server.api.requestsTo('GET', `/sessions/${server.sessionId}`)).toHaveLength(1);
    });

    it('ignores a poll result that already contains the own running PUT', async () => {
      const hook = await openSession();
      server.holdGets = true;
      act(() => { window.dispatchEvent(new Event('focus')); });
      await tick();
      server.holdGets = false;
      server.holdNextPut = true;
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.version()).toBe(2);
      server.heldGets.forEach((release) => release());
      await tick();
      expect(hasConflict(hook)).toBe(false);
      server.heldResponses.forEach((release) => release());
      await tick();
      expect(hasConflict(hook)).toBe(false);
      expect(hook.result.current.hasUnsyncedChanges).toBe(false);
    });

    it('sends nothing when undo returns to the synced state', async () => {
      const hook = await openSession();
      edit(hook, 'One');
      act(() => { hook.result.current.undo(); });
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.puts()).toHaveLength(0);
      expect(hook.result.current.hasUnsyncedChanges).toBe(false);
    });
  });

  describe('loading', () => {
    it('shows a load error when the server cannot be reached, and loads on retry', async () => {
      server.api.fail({ method: 'GET', path: `/sessions/${server.sessionId}`, network: 'before', times: 2 });
      const hook = renderHook(() => useWorkshop(server.source), { wrapper });
      await tick(1_000);
      expect(hook.result.current.loadError).toBe('network');

      act(() => hook.result.current.retryLoad());
      await tick();
      expect(hook.result.current.loadError).toBeNull();
      expect(hook.result.current.canEdit).toBe(true);
    });

    it('reports a session that does not exist or is not shared as notFound', async () => {
      server.api.sessions.delete(server.sessionId);
      const hook = renderHook(() => useWorkshop(server.source), { wrapper });
      await tick();
      expect(hook.result.current.loadError).toBe('notFound');
      expect(hook.result.current.isLoading).toBe(false);
    });
  });

  describe('network problems', () => {
    it('recognises an own PUT whose response got lost, without an extra PUT', async () => {
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, network: 'after' });
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hook.result.current.syncFailureReason).toBeNull();
      await tick(SERVER_PUT_RETRY_MS);
      expect(server.puts().map((put) => put.baseVersion)).toEqual([1, 1]);
      expect(hasConflict(hook)).toBe(false);
      expect(hook.result.current.hasUnsyncedChanges).toBe(false);
      expect(server.version()).toBe(2);
      await tick(POLLING_INTERVALS.ACTIVE);
      expect(server.puts()).toHaveLength(2);
    });

    it('confirms a lost own PUT from the polled version alone', async () => {
      server = createServer({ as: 'edit' });
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, network: 'after' });
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      // The retry is refused: the write permission was withdrawn meanwhile.
      server.api.sessions.get(server.sessionId)!.shares.set(GUEST_ID, { permission: 'view', createdAt: '' });
      await tick(SERVER_PUT_RETRY_MS);
      expect(hook.result.current.syncFailureReason).toBe('forbidden');
      expect(hook.result.current.hasUnsyncedChanges).toBe(true);

      act(() => { window.dispatchEvent(new Event('focus')); });
      await tick();
      expect(hasConflict(hook)).toBe(false);
      expect(hook.result.current.hasUnsyncedChanges).toBe(false);
      expect(hook.result.current.canEdit).toBe(false);
      // The version and commitId were enough: the plan itself was loaded only once.
      expect(server.api.requestsTo('GET', `/sessions/${server.sessionId}`)).toHaveLength(1);
    });

    it('sends newer edits after an own PUT whose response got lost', async () => {
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, network: 'after' });
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      edit(hook, 'Two');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      await tick();
      expect(hasConflict(hook)).toBe(false);
      expect(server.title()).toBe('Two');
      expect(hook.result.current.hasUnsyncedChanges).toBe(false);
    });

    it('recognises an older lost PUT even if a newer one was rejected', async () => {
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, network: 'after', times: 2 });
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      edit(hook, 'Two');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.version()).toBe(2);
      await tick(SERVER_PUT_RETRY_MS * 2);
      expect(hasConflict(hook)).toBe(false);
      expect(server.title()).toBe('Two');
    });

    it('lets the server reject a timed-out PUT that arrives after its retry', async () => {
      const hook = await openSession();
      server.lateNextPut = true;
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      edit(hook, 'Two');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.title()).toBe('Two');
      server.lateArrivals.forEach((arrive) => arrive());
      await tick(POLLING_INTERVALS.ACTIVE);
      expect(server.title()).toBe('Two');
      expect(hasConflict(hook)).toBe(false);
    });

    it('retries server errors with a growing delay and shows the banner from the second failure', async () => {
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, status: 503, times: 2 });
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, status: 429 });
      expect(server.puts()).toHaveLength(1);
      expect(hook.result.current.syncFailureReason).toBeNull();
      await tick(SERVER_PUT_RETRY_MS);
      expect(server.puts()).toHaveLength(2);
      expect(hook.result.current.syncFailureReason).toBe('server');
      await tick(SERVER_PUT_RETRY_MS);
      expect(server.puts()).toHaveLength(2);
      await tick(SERVER_PUT_RETRY_MS);
      expect(server.puts()).toHaveLength(3);
      await tick(SERVER_PUT_RETRY_MS * 4);
      expect(server.puts()).toHaveLength(4);
      expect(hook.result.current.syncFailureReason).toBeNull();
      expect(server.title()).toBe('One');
    });

    it('sends nothing while offline and syncs when back online', async () => {
      const hook = await openSession();
      setOnline(false);
      const getsBefore = server.gets();
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      await tick(POLLING_INTERVALS.ACTIVE);
      expect(server.puts()).toHaveLength(0);
      expect(server.gets()).toBe(getsBefore);
      expect(hook.result.current.syncFailureReason).toBe('server');
      setOnline(true);
      act(() => { window.dispatchEvent(new Event('online')); });
      await tick();
      expect(server.puts()).toHaveLength(1);
      expect(hook.result.current.syncFailureReason).toBeNull();
    });

    it('takes over a server state that is exactly the lost save when the server keeps no commitId (no banner)', async () => {
      const hook = await openSession();
      server.ignoreCommitIds = true;
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, network: 'after' });
      edit(hook, 'Mine');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      await tick(SERVER_PUT_RETRY_MS);
      expect(server.puts()).toHaveLength(2);
      // The 409 holds exactly what was sent (the content confirms it): nothing to decide.
      expect(hasConflict(hook)).toBe(false);
      expect(localTitle(hook)).toBe('Mine');
      expect(server.title()).toBe('Mine');
    });

    it('falls back to the conflict banner after a lost response when the server keeps no commitId and someone else wrote too', async () => {
      const hook = await openSession();
      server.ignoreCommitIds = true;
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, network: 'after' });
      edit(hook, 'Mine');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.title()).toBe('Mine');
      server.foreignWrite('Theirs');
      await tick(SERVER_PUT_RETRY_MS);
      expect(hasConflict(hook)).toBe(true);
      expect(localTitle(hook)).toBe('Mine');
      expect(server.title()).toBe('Theirs');
    });
  });

  describe('real conflicts are always detected', () => {
    it('applies a foreign change when nothing is pending', async () => {
      const hook = await openSession();
      server.foreignWrite('Foreign');
      await tick(POLLING_INTERVALS.IDLE);
      expect(localTitle(hook)).toBe('Foreign');
      expect(hasConflict(hook)).toBe(false);
      expect(server.puts()).toHaveLength(0);
    });

    it('makes an applied foreign change an undo step that is saved on top of it', async () => {
      const hook = await openSession();
      server.foreignWrite('Foreign');
      await tick(POLLING_INTERVALS.IDLE);
      act(() => { hook.result.current.undo(); });
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.puts().at(-1)?.baseVersion).toBe(2);
      expect(server.title()).not.toBe('Foreign');
    });

    it('raises a conflict instead of overwriting a foreign change', async () => {
      const hook = await openSession();
      edit(hook, 'Mine');
      server.foreignWrite('Foreign');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(true);
      expect(localTitle(hook)).toBe('Mine');
      expect(server.title()).toBe('Foreign');
      expect(hook.result.current.hasUnsyncedChanges).toBe(true);
      expect(hook.result.current.getHasUnsavedCloseRisk()).toBe(true);
    });

    it('raises a conflict when a foreign change lands on top of a lost own PUT', async () => {
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, network: 'after' });
      edit(hook, 'Mine');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      server.foreignWrite('Foreign');
      await tick(SERVER_PUT_RETRY_MS);
      expect(hasConflict(hook)).toBe(true);
      expect(server.title()).toBe('Foreign');
    });

    it('raises a conflict when an edit starts during a poll that brings a foreign change', async () => {
      const hook = await openSession();
      server.foreignWrite('Foreign');
      server.holdGets = true;
      act(() => { window.dispatchEvent(new Event('focus')); });
      await tick();
      server.holdGets = false;
      edit(hook, 'Mine');
      server.heldGets.forEach((release) => release());
      await tick();
      expect(hasConflict(hook)).toBe(true);
      expect(localTitle(hook)).toBe('Mine');
    });

    it('freezes syncing during a conflict: no requests, local edits stay', async () => {
      const hook = await openSession();
      edit(hook, 'Mine');
      server.foreignWrite('Foreign');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      const putsBefore = server.puts().length;
      const getsBefore = server.gets();

      edit(hook, 'Mine, continued');
      server.foreignWrite('Foreign again');
      await tick(POLLING_INTERVALS.IDLE);

      expect(server.puts()).toHaveLength(putsBefore);
      expect(server.gets()).toBe(getsBefore);
      expect(localTitle(hook)).toBe('Mine, continued');
      expect(server.title()).toBe('Foreign again');
    });

    it('loads the newest version on accept and keeps working from it', async () => {
      const hook = await openSession();
      edit(hook, 'Mine');
      server.foreignWrite('Foreign');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      server.foreignWrite('Foreign again');

      act(() => { hook.result.current.acceptIncomingUpdate(); });
      await tick();
      expect(hasConflict(hook)).toBe(false);
      expect(localTitle(hook)).toBe('Foreign again');

      edit(hook, 'Mine after accept');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(false);
      expect(server.title()).toBe('Mine after accept');
    });

    it('does not lose unsaved dialog input to a foreign change', async () => {
      const hook = await openSession();
      act(() => hook.result.current.setHasPendingFormEdits(true));
      server.foreignWrite('Foreign');
      await tick(POLLING_INTERVALS.IDLE);
      expect(hasConflict(hook)).toBe(true);
      expect(localTitle(hook)).not.toBe('Foreign');

      act(() => hook.result.current.setHasPendingFormEdits(false));
      act(() => { hook.result.current.acceptIncomingUpdate(); });
      await tick();
      expect(localTitle(hook)).toBe('Foreign');
    });

    it('gives up the local state of a conflict once it was saved elsewhere', async () => {
      const hook = await openSession();
      edit(hook, 'Mine');
      server.foreignWrite('Foreign');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      act(() => { hook.result.current.discardUnsavedChanges(); });
      expect(hasConflict(hook)).toBe(false);
      hook.unmount();
      await tick();
      expect(readUnsavedEdits(server.sessionId, null)).toBeNull();
      expect(server.title()).toBe('Foreign');
    });
  });

  describe('rebasing onto a newer server state', () => {
    const olga: Person = { id: 'p-olga', name: 'Olga', color: '#111111', userId: OWNER_ID };
    const alex: Person = { id: 'p-alex', name: 'Alex', color: '#222222', userId: GUEST_ID };
    const ines: Person = { id: 'p-ines', name: 'Ines', color: '#333333' };
    const plan = (persons: Person[] = [olga, ines]) => makeWorkshop({
      persons,
      fields: [{ id: 'text-field', name: 'Regie', type: 'longtext', width: 'half' }],
      items: [makeBlock({ id: 'b1', title: 'Start', notes: '' }), makeBlock({ id: 'b2', title: 'Pause', duration: 10 })],
    });
    const serverData = () => server.api.sessions.get(server.sessionId)!.data;
    const serverItem = (id: string) => serverData().items.find((item) => item.id === id)!;
    /** Someone else saves a change of the server state. */
    const foreignChange = (change: (data: WorkshopData) => void) => {
      const next = structuredClone(serverData());
      change(next);
      server.api.editSessionAs(server.sessionId, GUEST_ID, next);
    };
    /** What the server does when an account gains or loses access: only `persons` changes. */
    const serverPersons = (persons: Person[]) => {
      server.api.editSessionAs(server.sessionId, OWNER_ID, { ...structuredClone(serverData()), persons });
    };
    const typeNotes = (hook: Hook, id: string, notes: string) => act(() => hook.result.current.updateItem(id, { notes }));
    const localItem = (hook: Hook, id: string) => hook.result.current.workshop.items.find((item) => item.id === id)!;
    const personIds = (data: WorkshopData) => data.persons.map((person) => person.id);
    const reopen = (persons?: Person[]) => {
      stopServing();
      server = createServer({}, plan(persons));
    };

    it('(a) takes over persons the server added while nothing is pending: no undo step, undo keeps them', async () => {
      reopen();
      const hook = await openSession();
      act(() => hook.result.current.updateItem('b2', { duration: 20 }));
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      serverPersons([...serverData().persons, alex]);
      await tick(POLLING_INTERVALS.IDLE);
      expect(personIds(hook.result.current.workshop)).toEqual(['p-olga', 'p-ines', 'p-alex']);
      expect(hasConflict(hook)).toBe(false);
      expect(hook.result.current.latestUndoKey).toBe('item:b2');

      act(() => { hook.result.current.undo(); });
      expect(localItem(hook, 'b2').duration).toBe(10);
      expect(personIds(hook.result.current.workshop)).toEqual(['p-olga', 'p-ines', 'p-alex']);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(serverItem('b2').duration).toBe(10);
      expect(personIds(serverData())).toEqual(['p-olga', 'p-ines', 'p-alex']);
    });

    it('(a) lays a persons change under unsaved typing (PUT answered 409): no banner, both are saved', async () => {
      reopen();
      const hook = await openSession();
      typeNotes(hook, 'b1', 'Begrüßung');
      serverPersons([...serverData().persons, alex]);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(false);
      expect(server.puts().map((put) => put.baseVersion)).toEqual([1, 2]);
      expect(serverItem('b1').notes).toBe('Begrüßung');
      expect(personIds(serverData())).toEqual(['p-olga', 'p-ines', 'p-alex']);
      expect(personIds(hook.result.current.workshop)).toEqual(['p-olga', 'p-ines', 'p-alex']);
      expect(localItem(hook, 'b1').notes).toBe('Begrüßung');
      // The server's change is no undo step of its own.
      expect(hook.result.current.latestUndoKey).toBe('item:b1');
      expect(hook.result.current.hasUnsyncedChanges).toBe(false);
    });

    it('(a) takes over a persons change on top of an own save whose answer got lost (structural edit): no banner', async () => {
      reopen();
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, network: 'after' });
      act(() => hook.result.current.updateItem('b2', { duration: 25 }));
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      // The PUT reached the server (version 2), its answer got lost.
      expect(serverItem('b2').duration).toBe(25);
      // An account gains access: the server appends its person (no commit id).
      server.api.editSessionAs(server.sessionId, OWNER_ID, { ...structuredClone(serverData()), persons: [...serverData().persons, alex] }, null);
      act(() => hook.result.current.updateItem('b1', { duration: 30 }));
      await tick(SERVER_PUT_RETRY_MS);
      await tick(POLLING_INTERVALS.ACTIVE);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(false);
      expect(personIds(hook.result.current.workshop)).toEqual(['p-olga', 'p-ines', 'p-alex']);
      expect(localItem(hook, 'b2').duration).toBe(25);
      expect(localItem(hook, 'b1').duration).toBe(30);
      expect(serverItem('b1').duration).toBe(30);
      expect(personIds(serverData())).toEqual(['p-olga', 'p-ines', 'p-alex']);
      expect(hook.result.current.hasUnsyncedChanges).toBe(false);
    });

    it('(a) drops a linked person the server removed when nothing refers to it locally', async () => {
      reopen([olga, ines, alex]);
      const hook = await openSession();
      typeNotes(hook, 'b1', 'Begrüßung');
      serverPersons([olga, ines]);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(false);
      expect(personIds(hook.result.current.workshop)).toEqual(['p-olga', 'p-ines']);
      expect(personIds(serverData())).toEqual(['p-olga', 'p-ines']);
      expect(serverItem('b1').notes).toBe('Begrüßung');
    });

    it('(a) is a conflict when the removed person was just assigned locally', async () => {
      reopen([olga, ines, alex]);
      const hook = await openSession();
      act(() => { hook.result.current.assignPersons('b1', ['p-alex']); });
      serverPersons([olga, ines]);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(true);
      expect(localItem(hook, 'b1').personIds).toEqual(['p-alex']);
      expect(personIds(hook.result.current.workshop)).toContain('p-alex');
    });

    it('(a) adds no second person for an account linked locally meanwhile', async () => {
      reopen();
      const hook = await openSession();
      act(() => { hook.result.current.addPerson({ name: 'Alex B.', color: '#444444', userId: GUEST_ID }); });
      serverPersons([...serverData().persons, alex]);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(false);
      const linked = hook.result.current.workshop.persons.filter((person) => person.userId === GUEST_ID);
      expect(linked.map((person) => person.name)).toEqual(['Alex B.']);
      expect(serverData().persons.filter((person) => person.userId === GUEST_ID)).toHaveLength(1);
    });

    it('(a) takes a version bump without a change as base and saves the local edit on top', async () => {
      reopen();
      const hook = await openSession();
      typeNotes(hook, 'b1', 'Begrüßung');
      foreignChange(() => {});
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(false);
      expect(server.puts().map((put) => put.baseVersion)).toEqual([1, 2]);
      expect(serverItem('b1').notes).toBe('Begrüßung');
    });

    it('(a) also rebases from a poll while a refused local state waits for the next edit', async () => {
      reopen();
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, status: 413 });
      typeNotes(hook, 'b1', 'Begrüßung');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hook.result.current.syncFailureReason).toBe('rejected');
      serverPersons([...serverData().persons, alex]);
      await tick(POLLING_INTERVALS.IDLE);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(false);
      expect(personIds(serverData())).toEqual(['p-olga', 'p-ines', 'p-alex']);
      expect(serverItem('b1').notes).toBe('Begrüßung');
    });

    it('(b) lays text-only edits over someone else\'s change: no banner, an undo step, both saved', async () => {
      reopen();
      const hook = await openSession();
      typeNotes(hook, 'b1', 'Begrüßung');
      act(() => hook.result.current.updateItem('b1', (item) => ({ fieldValues: { ...item.fieldValues, 'text-field': 'Licht an' } })));
      foreignChange((data) => {
        data.items[1].duration = 45;
        data.items[1].title = 'Kaffeepause';
      });
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(false);
      expect(serverItem('b1')).toMatchObject({ notes: 'Begrüßung', fieldValues: { 'text-field': 'Licht an' } });
      expect(serverItem('b2')).toMatchObject({ duration: 45, title: 'Kaffeepause' });
      expect(localItem(hook, 'b2')).toMatchObject({ duration: 45, title: 'Kaffeepause' });
      expect(hook.result.current.latestUndoKey).toBe('external:2');
    });

    it('(b) keeps the banner when the same text changed on both sides, or its item is gone', async () => {
      reopen();
      const hook = await openSession();
      typeNotes(hook, 'b1', 'Meine Notiz');
      foreignChange((data) => { data.items[0].notes = 'Deine Notiz'; });
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(true);
      expect(localItem(hook, 'b1').notes).toBe('Meine Notiz');
      expect(serverItem('b1').notes).toBe('Deine Notiz');

      reopen();
      const second = await openSession();
      typeNotes(second, 'b1', 'Meine Notiz');
      foreignChange((data) => { data.items = data.items.slice(1); });
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(second)).toBe(true);
    });

    it('never rebases across a restore of a version', async () => {
      reopen();
      const hook = await openSession();
      typeNotes(hook, 'b1', 'Begrüßung');
      serverPersons([...serverData().persons, alex]);
      const session = server.api.sessions.get(server.sessionId)!;
      session.lastRestore = { sessionVersion: session.version, at: session.updatedAt, by: OWNER_ID, versionId: 1, commitId: null };
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(true);
      expect(hook.result.current.incomingUpdate?.restore).not.toBeNull();
      expect(serverItem('b1').notes).toBe('');
    });

    it('never rebases under unsaved dialog input', async () => {
      reopen();
      const hook = await openSession();
      act(() => hook.result.current.setHasPendingFormEdits(true));
      serverPersons([...serverData().persons, alex]);
      await tick(POLLING_INTERVALS.IDLE);
      expect(hasConflict(hook)).toBe(true);
      expect(personIds(hook.result.current.workshop)).toEqual(['p-olga', 'p-ines']);
    });
  });

  describe('permissions', () => {
    it('makes a view share read-only: edits are ignored, foreign changes still arrive', async () => {
      server = createServer({ as: 'view' });
      const hook = await openSession();
      expect(hook.result.current.canEdit).toBe(false);
      expect(hook.result.current.sessionInfo?.permission).toBe('view');
      edit(hook, 'Private');
      expect(localTitle(hook)).not.toBe('Private');
      expect(hook.result.current.canUndo).toBe(false);

      server.foreignWrite('Foreign');
      await tick(POLLING_INTERVALS.IDLE);
      expect(localTitle(hook)).toBe('Foreign');
      expect(server.puts()).toHaveLength(0);
    });

    it('turns read-only on a 403 and keeps the unsaved edit without retrying', async () => {
      server = createServer({ as: 'edit' });
      const hook = await openSession();
      expect(hook.result.current.canEdit).toBe(true);
      server.api.sessions.get(server.sessionId)!.shares.set(GUEST_ID, { permission: 'view', createdAt: '' });

      edit(hook, 'Mine');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hook.result.current.syncFailureReason).toBe('forbidden');
      expect(hook.result.current.canEdit).toBe(false);
      expect(localTitle(hook)).toBe('Mine');
      expect(hook.result.current.hasUnsyncedChanges).toBe(true);

      edit(hook, 'Ignored');
      await tick(SERVER_PUT_RETRY_MS * 4);
      expect(localTitle(hook)).toBe('Mine');
      expect(server.puts()).toHaveLength(1);
    });
  });

  describe('session lifecycle', () => {
    it('sends a pending edit when leaving the planner', async () => {
      const hook = await openSession();
      edit(hook, 'Last edit');
      hook.unmount();
      await tick();
      expect(server.puts()).toHaveLength(1);
      expect(server.api.requestsTo('PUT', `/sessions/${server.sessionId}`)[0].headers.get('X-CSRF-Token')).toBe(server.api.csrfToken);
      expect(server.title()).toBe('Last edit');
      expect(readUnsavedEdits(server.sessionId, null)).toBeNull();
    });

    it('keeps an edit whose save fails while leaving, and restores it on the next visit', async () => {
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, network: 'before' });
      edit(hook, 'Last edit');
      hook.unmount();
      await tick(SERVER_PUT_RETRY_MS * 4);
      expect(server.puts()).toHaveLength(1);
      expect(readUnsavedEdits(server.sessionId, null)?.data.workshop.title).toBe('Last edit');

      const reopened = await openSession();
      expect(reopened.result.current.restoredEdits).toBe('applied');
      expect(localTitle(reopened)).toBe('Last edit');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.title()).toBe('Last edit');
      expect(readUnsavedEdits(server.sessionId, null)).toBeNull();
    });

    it('keeps edits when the login ends, without retrying', async () => {
      const hook = await openSession();
      server.api.logout();
      edit(hook, 'Mine');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hook.result.current.syncFailureReason).toBe('unauthenticated');
      expect(readUnsavedEdits(server.sessionId, null)?.data.workshop.title).toBe('Mine');
      await tick(SERVER_PUT_RETRY_MS * 4);
      expect(server.puts()).toHaveLength(1);
    });

    it('shows restored edits as a conflict when the session changed in the meantime', async () => {
      stashUnsavedEdits(server.sessionId, { userId: null, data: withTitle('Mine'), baseVersion: 1, commitId: null });
      server.foreignWrite('Foreign');
      const hook = await openSession();
      expect(hook.result.current.restoredEdits).toBe('conflict');
      expect(hasConflict(hook)).toBe(true);
      expect(localTitle(hook)).toBe('Mine');
      expect(hook.result.current.incomingUpdate?.data.workshop.title).toBe('Foreign');
    });

    it('drops a stash whose save reached the server after all', async () => {
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, network: 'after' });
      edit(hook, 'Saved after all');
      hook.unmount();
      await tick();
      expect(readUnsavedEdits(server.sessionId, null)).not.toBeNull();

      const reopened = await openSession();
      expect(reopened.result.current.restoredEdits).toBeNull();
      expect(hasConflict(reopened)).toBe(false);
      expect(localTitle(reopened)).toBe('Saved after all');
      expect(readUnsavedEdits(server.sessionId, null)).toBeNull();
    });

    it('never restores the stash of another person', async () => {
      stashUnsavedEdits(server.sessionId, { userId: 42, data: withTitle('Not mine'), baseVersion: 1, commitId: null });
      const hook = await openSession();
      expect(hook.result.current.restoredEdits).toBeNull();
      expect(localTitle(hook)).not.toBe('Not mine');
    });

    it('stops syncing when the session was deleted', async () => {
      const hook = await openSession();
      server.api.sessions.delete(server.sessionId);
      edit(hook, 'One');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hook.result.current.syncFailureReason).toBe('deleted');
      const putsBefore = server.puts().length;
      const getsBefore = server.gets();
      await tick(SERVER_PUT_RETRY_MS * 4);
      await tick(POLLING_INTERVALS.ACTIVE);
      expect(server.puts()).toHaveLength(putsBefore);
      expect(server.gets()).toBe(getsBefore);
      expect(hook.result.current.getHasUnsavedCloseRisk()).toBe(true);
    });

    it('notices a deleted session while polling, without a close warning', async () => {
      const hook = await openSession();
      server.api.sessions.delete(server.sessionId);
      await tick(POLLING_INTERVALS.IDLE);
      expect(hook.result.current.syncFailureReason).toBe('deleted');
      expect(hook.result.current.getHasUnsavedCloseRisk()).toBe(false);
    });

    it('does not retry a refused payload until the next edit', async () => {
      const hook = await openSession();
      server.api.fail({ method: 'PUT', path: /^\/sessions\//, status: 413 });
      edit(hook, 'Too large');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hook.result.current.syncFailureReason).toBe('rejected');
      await tick(SERVER_PUT_RETRY_MS * 4);
      expect(server.puts()).toHaveLength(1);

      edit(hook, 'Smaller');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(server.puts()).toHaveLength(2);
      expect(hook.result.current.syncFailureReason).toBeNull();
    });
  });

  describe('shared live state', () => {
    const liveGets = () => server.api.requests.filter((r) => r.method === 'GET' && /\/(version|live)$/.test(r.path)).length;

    it('hands the live state of the load and of each poll to Live Mode', async () => {
      server.api.setLiveAs(server.sessionId, GUEST_ID, { hello: 1 });
      const hook = await openSession();
      const channel = hook.result.current.liveChannel!;
      expect(channel.latest()?.live).toMatchObject({ version: 1, state: { hello: 1 } });

      server.api.setLiveAs(server.sessionId, GUEST_ID, { hello: 2 });
      await tick(POLLING_INTERVALS.IDLE);
      expect(channel.latest()?.live).toMatchObject({ version: 2, state: { hello: 2 } });
      // A live change is no plan change.
      expect(hook.result.current.incomingUpdate).toBeNull();
    });

    it('polls every few seconds while Live Mode asks for it', async () => {
      const hook = await openSession();
      const channel = hook.result.current.liveChannel!;
      await tick(POLLING_INTERVALS.IDLE);
      const slow = liveGets();
      act(() => channel.setFastPolling(true));
      await tick(0);
      await tick(POLLING_INTERVALS.LIVE);
      await tick(POLLING_INTERVALS.LIVE);
      expect(liveGets() - slow).toBeGreaterThanOrEqual(3);
      act(() => channel.setFastPolling(false));
      const fast = liveGets();
      await tick(POLLING_INTERVALS.LIVE * 2);
      expect(liveGets()).toBe(fast);
    });

    it('keeps the live state current while a plan conflict pauses plan polling', async () => {
      const hook = await openSession();
      const channel = hook.result.current.liveChannel!;
      server.foreignWrite('Theirs');
      edit(hook, 'Mine');
      await tick(DEBOUNCE_TIMES.SERVER_PUT);
      expect(hasConflict(hook)).toBe(true);
      act(() => channel.setFastPolling(true));
      server.api.setLiveAs(server.sessionId, GUEST_ID, { during: 'conflict' });
      await tick(POLLING_INTERVALS.LIVE);
      expect(channel.latest()?.live.state).toEqual({ during: 'conflict' });
      expect(server.api.requestsTo('GET', `/sessions/${server.sessionId}/live`).length).toBeGreaterThan(0);
    });
  });
});

describe('useBlockFormState', () => {
  const item = { id: 'a', type: 'block', title: 'Block', duration: 10 } as WorkshopItem;

  it('reports unsaved input until the item catches up', () => {
    const { result, rerender } = renderHook(
      ({ current }: { current: WorkshopItem | null }) => useBlockFormState(current, () => {}),
      { initialProps: { current: item as WorkshopItem | null } },
    );
    expect(result.current.hasUnsavedChanges).toBe(false);
    act(() => result.current.setFormData((prev) => ({ ...prev, title: 'Typed' })));
    expect(result.current.hasUnsavedChanges).toBe(true);
    rerender({ current: { ...item, title: 'Typed' } });
    expect(result.current.hasUnsavedChanges).toBe(false);
    rerender({ current: null });
    expect(result.current.hasUnsavedChanges).toBe(false);
  });
});
