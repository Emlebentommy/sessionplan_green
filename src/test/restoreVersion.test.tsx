/**
 * Restoring a saved version in the planner's sync (useWorkshop +
 * useWorkshopServerSync) against the fake API: pending edits are saved first,
 * the answer is adopted without a conflict, undo/redo start afresh, a lost
 * answer is settled by the commitId, refusals change nothing; other planners
 * recognise a restore by `lastRestore` (no undo across it, a notice, or the
 * conflict banner's restore text when they have unsaved edits).
 */
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkshop } from '@/hooks/useWorkshop';
import { DEBOUNCE_TIMES, POLLING_INTERVALS } from '@/lib/timing';
import { isApiError } from '@/lib/api/client';
import type { PlanField, WorkshopData } from '@/types/workshop';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { GUEST_ID, OWNER_ID, serveSession, stopServing, type ServeSessionOptions, type ServedSession } from './planner-session';

const withTitle = (title: string, base: WorkshopData = makeWorkshop()) => ({ ...base, workshop: { ...base.workshop, title } });

const tick = (ms = 0) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(0);
});

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

let served: ServedSession;
const session = () => served.api.sessions.get(served.sessionId)!;

const open = async (data: WorkshopData = withTitle('Stand A'), options?: ServeSessionOptions) => {
  served = serveSession(data, options);
  const hook = renderHook(() => useWorkshop(served.source), { wrapper });
  await tick();
  expect(hook.result.current.isLoading).toBe(false);
  return hook;
};
type Hook = Awaited<ReturnType<typeof open>>;
const title = (hook: Hook) => hook.result.current.workshop.workshop.title;
const edit = (hook: Hook, next: string) => act(() => hook.result.current.updateMetadata({ title: next }));

/** A version of the current server state, then the server moves on to `then` (as the owner would). */
const versionThenChange = (then: string) => {
  const version = served.api.addVersion(served.sessionId, { name: 'Stand A' });
  served.api.editSessionAs(served.sessionId, OWNER_ID, withTitle(then));
  return version;
};

beforeEach(() => {
  clearAllStorage();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  stopServing();
  vi.useRealTimers();
});

describe('flushPendingSave', () => {
  it('sends a pending edit at once and resolves clean', async () => {
    const hook = await open();
    edit(hook, 'Neu');
    let result: string | undefined;
    await act(async () => {
      result = await hook.result.current.flushPendingSave();
    });
    expect(result).toBe('clean');
    expect(session().data.workshop.title).toBe('Neu');
    expect(hook.result.current.hasUnsyncedChanges).toBe(false);
  });

  it('waits for a running save, and reports an open conflict', async () => {
    const hook = await open();
    edit(hook, 'Lokal');
    // Someone else saves first: the PUT conflicts.
    served.api.editSessionAs(served.sessionId, GUEST_ID, withTitle('Fremd'));
    let result: string | undefined;
    await act(async () => {
      result = await hook.result.current.flushPendingSave();
    });
    expect(result).toBe('conflict');
    expect(hook.result.current.incomingUpdate).not.toBeNull();
  });

  it('reports a refused state and being offline', async () => {
    const hook = await open();
    served.api.fail({ method: 'PUT', path: `/sessions/${served.sessionId}`, status: 422, times: 5 });
    edit(hook, 'Abgelehnt');
    let result: string | undefined;
    await act(async () => {
      result = await hook.result.current.flushPendingSave();
    });
    expect(result).toBe('rejected');

    const second = await (async () => {
      stopServing();
      return open();
    })();
    edit(second, 'Offline');
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    try {
      await act(async () => {
        result = await second.result.current.flushPendingSave();
      });
      expect(result).toBe('offline');
    } finally {
      delete (navigator as { onLine?: boolean }).onLine;
    }
  });
});

describe('restoring on this planner', () => {
  it('adopts the restored state: no PUT afterwards, no conflict, undo and redo start afresh', async () => {
    const hook = await open();
    const version = versionThenChange('Stand B');
    await tick(POLLING_INTERVALS.ACTIVE);
    expect(title(hook)).toBe('Stand B');
    edit(hook, 'Stand C');
    await tick(DEBOUNCE_TIMES.SERVER_PUT);
    expect(hook.result.current.canUndo).toBe(true);
    const putsBefore = served.api.requestsTo('PUT', `/sessions/${served.sessionId}`).length;

    let outcome: Awaited<ReturnType<Hook['result']['current']['restoreVersion']>> | undefined;
    await act(async () => {
      outcome = await hook.result.current.restoreVersion(version.id);
    });
    expect(outcome?.status).toBe('restored');
    expect(title(hook)).toBe('Stand A');
    expect(session().data.workshop.title).toBe('Stand A');
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.canRedo).toBe(false);
    expect(hook.result.current.incomingUpdate).toBeNull();
    expect(hook.result.current.hasUnsyncedChanges).toBe(false);
    // The current state was kept first; the restore carried a commitId.
    const kinds = served.api.versionsOf(served.sessionId).map((v) => v.kind);
    expect(kinds).toEqual(['manual', 'before_restore']);
    expect(served.api.versionsOf(served.sessionId)[1].data.workshop.title).toBe('Stand C');
    const restoreRequest = served.api.requestsTo('POST', /\/restore$/)[0];
    expect((restoreRequest.body as { commitId: string }).commitId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(session().commitId).toBe((restoreRequest.body as { commitId: string }).commitId);

    await tick(POLLING_INTERVALS.ACTIVE * 2);
    expect(served.api.requestsTo('PUT', `/sessions/${served.sessionId}`)).toHaveLength(putsBefore);
    expect(hook.result.current.restoreNotice).toBeNull();
  });

  it('saves pending edits first: the before-restore version holds them', async () => {
    const hook = await open();
    const version = served.api.addVersion(served.sessionId, { name: 'Stand A' });
    edit(hook, 'Noch nicht gespeichert');
    await act(async () => {
      await hook.result.current.restoreVersion(version.id);
    });
    const order = served.api.requests.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path.endsWith('/restore') ? 'restore' : 'session'}`);
    expect(order).toEqual(['PUT session', 'POST restore']);
    const before = served.api.versionsOf(served.sessionId).find((v) => v.kind === 'before_restore');
    expect(before?.data.workshop.title).toBe('Noch nicht gespeichert');
    expect(title(hook)).toBe('Stand A');
  });

  it('ignores edits while the restore runs', async () => {
    const hook = await open();
    const version = versionThenChange('Stand B');
    await tick(POLLING_INTERVALS.ACTIVE);
    served.api.fail({ method: 'POST', path: /\/restore$/, delayMs: 1000 });
    let pending: Promise<unknown> | undefined;
    act(() => {
      pending = hook.result.current.restoreVersion(version.id);
    });
    await tick(10);
    expect(hook.result.current.isReplacing).toBe(true);
    edit(hook, 'Dazwischen');
    expect(title(hook)).toBe('Stand B');
    await tick(1000);
    await act(async () => {
      await pending;
    });
    expect(title(hook)).toBe('Stand A');
    expect(hook.result.current.isReplacing).toBe(false);
    await tick(DEBOUNCE_TIMES.SERVER_PUT_MAX_WAIT);
    expect(served.api.requestsTo('PUT', `/sessions/${served.sessionId}`)).toHaveLength(0);
  });

  it('a lost answer: the reloaded state tells whether it went through', async () => {
    const hook = await open();
    const version = versionThenChange('Stand B');
    await tick(POLLING_INTERVALS.ACTIVE);
    served.api.fail({ method: 'POST', path: /\/restore$/, network: 'after' });
    let outcome: { status: string } | undefined;
    await act(async () => {
      outcome = await hook.result.current.restoreVersion(version.id);
    });
    expect(outcome?.status).toBe('restored');
    expect(title(hook)).toBe('Stand A');
    expect(hook.result.current.canUndo).toBe(false);

    served.api.fail({ method: 'POST', path: /\/restore$/, network: 'before' });
    served.api.editSessionAs(served.sessionId, OWNER_ID, withTitle('Stand D'));
    await tick(POLLING_INTERVALS.ACTIVE);
    await act(async () => {
      outcome = await hook.result.current.restoreVersion(version.id);
    });
    expect(outcome?.status).toBe('notRestored');
    expect(title(hook)).toBe('Stand D');
  });

  it('a refusal changes nothing (owner only, gone) and keeps the sync healthy', async () => {
    const hook = await open();
    const version = versionThenChange('Stand B');
    await tick(POLLING_INTERVALS.ACTIVE);
    served.api.fail({ method: 'POST', path: /\/restore$/, status: 403, code: 'visibility_owner_only' });
    let outcome: { status: string; error?: unknown } | undefined;
    await act(async () => {
      outcome = await hook.result.current.restoreVersion(version.id);
    });
    expect(outcome?.status).toBe('failed');
    expect(isApiError(outcome?.error) && outcome.error.code).toBe('visibility_owner_only');
    expect(title(hook)).toBe('Stand B');
    expect(hook.result.current.syncFailureReason).toBeNull();

    await act(async () => {
      outcome = await hook.result.current.restoreVersion(9999);
    });
    expect(outcome?.status).toBe('failed');
    expect(isApiError(outcome?.error) && outcome.error.status).toBe(404);
  });

  it('is blocked while a conflict is open', async () => {
    const hook = await open();
    const version = served.api.addVersion(served.sessionId);
    edit(hook, 'Lokal');
    served.api.editSessionAs(served.sessionId, GUEST_ID, withTitle('Fremd'));
    await tick(DEBOUNCE_TIMES.SERVER_PUT);
    expect(hook.result.current.incomingUpdate).not.toBeNull();
    let outcome: { status: string; reason?: string } | undefined;
    await act(async () => {
      outcome = await hook.result.current.restoreVersion(version.id);
    });
    expect(outcome).toEqual({ status: 'blocked', reason: 'conflict' });
    expect(served.api.requestsTo('POST', /\/restore$/)).toHaveLength(0);
  });

  it('never writes the live state', async () => {
    const hook = await open();
    served.api.setLiveAs(served.sessionId, OWNER_ID, { runId: 'r1', dayId: 'day-1', startedAt: 1, endedAt: null });
    const version = versionThenChange('Stand B');
    await tick(POLLING_INTERVALS.ACTIVE);
    await act(async () => {
      await hook.result.current.restoreVersion(version.id);
    });
    expect(served.api.requestsTo('PUT', /\/live$/)).toHaveLength(0);
    expect(session().live.version).toBe(1);
  });
});

describe('a restore made elsewhere', () => {
  it('a clean editor applies it without an undo step across it, and is told who restored what', async () => {
    const hook = await open(withTitle('Stand A'), { as: 'edit' });
    edit(hook, 'Meins');
    await tick(DEBOUNCE_TIMES.SERVER_PUT);
    expect(hook.result.current.canUndo).toBe(true);
    const version = served.api.addVersion(served.sessionId, { name: 'Vorher', data: withTitle('Vorher') });
    served.api.restoreAs(served.sessionId, OWNER_ID, version.id, 'other-client-commit');
    await tick(POLLING_INTERVALS.ACTIVE);
    expect(title(hook)).toBe('Vorher');
    expect(hook.result.current.incomingUpdate).toBeNull();
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.restoreNotice).toMatchObject({ by: { id: OWNER_ID, name: 'Olga' }, version: { id: version.id, name: 'Vorher' } });
    act(() => hook.result.current.clearRestoreNotice());
    expect(hook.result.current.restoreNotice).toBeNull();
  });

  it('an ordinary change from elsewhere still becomes an undo step', async () => {
    const hook = await open(withTitle('Stand A'), { as: 'edit' });
    served.api.editSessionAs(served.sessionId, OWNER_ID, withTitle('Fremd'));
    await tick(POLLING_INTERVALS.ACTIVE);
    expect(title(hook)).toBe('Fremd');
    expect(hook.result.current.canUndo).toBe(true);
    expect(hook.result.current.restoreNotice).toBeNull();
  });

  it('an editor with unsaved edits gets the conflict with the restore, and accepting starts the history afresh', async () => {
    const hook = await open(withTitle('Stand A'), { as: 'edit' });
    const version = served.api.addVersion(served.sessionId, { name: 'Vorher', data: withTitle('Vorher') });
    served.api.restoreAs(served.sessionId, OWNER_ID, version.id);
    edit(hook, 'Ungespeichert');
    await tick(DEBOUNCE_TIMES.SERVER_PUT);
    expect(hook.result.current.incomingUpdate?.restore).toMatchObject({ version: { id: version.id } });
    act(() => hook.result.current.acceptIncomingUpdate());
    await tick();
    expect(title(hook)).toBe('Vorher');
    expect(hook.result.current.canUndo).toBe(false);
  });

  it('a viewer gets no restore information', async () => {
    const hook = await open(withTitle('Stand A'), { as: 'view' });
    const version = served.api.addVersion(served.sessionId, { name: 'Vorher', data: withTitle('Vorher') });
    served.api.restoreAs(served.sessionId, OWNER_ID, version.id);
    await tick(POLLING_INTERVALS.ACTIVE);
    expect(title(hook)).toBe('Vorher');
    expect(hook.result.current.restoreNotice).toBeNull();
    expect(served.api.sessionDetail(served.sessionId, GUEST_ID).lastRestore).toBeNull();
  });
});

describe('field visibility', () => {
  const restricted: PlanField = { id: 'secret', name: 'Geheim', type: 'longtext', visibleTo: { personIds: [] } } as PlanField;

  it('a non-owner restore keeps the fields hidden from them and their current values', async () => {
    const block = makeBlock({ id: 'b1', title: 'A', fieldValues: { secret: 'heute' } });
    const data = { ...withTitle('Stand A'), fields: [restricted], items: [block] } as WorkshopData;
    const hook = await open(data, { as: 'edit' });
    const version = served.api.addVersion(served.sessionId, {
      name: 'Alt',
      data: { ...data, workshop: { ...data.workshop, title: 'Alt' }, items: [{ ...block, fieldValues: { secret: 'damals' } }] } as WorkshopData,
    });
    expect(hook.result.current.workshop.fields ?? []).toEqual([]);
    await act(async () => {
      await hook.result.current.restoreVersion(version.id);
    });
    expect(title(hook)).toBe('Alt');
    expect(hook.result.current.workshop.fields ?? []).toEqual([]);
    expect(session().data.items[0].fieldValues).toEqual({ secret: 'heute' });
  });
});
