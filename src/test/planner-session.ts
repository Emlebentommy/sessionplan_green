/**
 * Opens plans in the planner the way the app does: as a stored session that
 * the fake API serves to a logged-in person. For tests that need an editable
 * `useWorkshop` (read-only views use `{ kind: 'snapshot', data }` directly).
 *
 *   const served = serveSession(makeWorkshop({ items }));
 *   render(<Probe source={served.source} />);
 *   await waitFor(() => expect(hook().isLoading).toBe(false));
 *   afterEach(stopServing);
 */
import { cleanup } from '@testing-library/react';
import { vi } from 'vitest';
import { setCsrfToken } from '@/lib/api/client';
import type { SharePermission } from '@/lib/api/types';
import { resetPrefs } from '@/lib/userPrefsStore';
import type { WorkshopData } from '@/types/workshop';
import { createFakeApi, type FakeApi } from './fake-api';

/** The session's owner. */
export const OWNER_ID = 1;
/** Someone the session is shared with (when served `as` a share). */
export const GUEST_ID = 2;

export interface ServedSession {
  api: FakeApi;
  sessionId: string;
  source: { kind: 'session'; id: string };
}

export interface ServeSessionOptions {
  /** Whose view: the owner (default) or a person the session is shared with. */
  as?: 'owner' | SharePermission;
  version?: number;
  commitId?: string | null;
}

/** Installs a fake API (global fetch) serving `data` as a session to a logged-in person. */
export const serveSession = (
  data: WorkshopData,
  { as = 'owner', version = 1, commitId = null }: ServeSessionOptions = {},
): ServedSession => {
  const api = createFakeApi({ users: [{ id: OWNER_ID, name: 'Olga' }, { id: GUEST_ID, name: 'Alex' }] });
  const session = api.addSession({
    ownerId: OWNER_ID,
    data,
    version,
    commitId,
    shares: as === 'owner' ? {} : { [GUEST_ID]: as },
  });
  setCsrfToken(api.loginAs(as === 'owner' ? OWNER_ID : GUEST_ID));
  api.install();
  return { api, sessionId: session.id, source: { kind: 'session', id: session.id } };
};

/** For `afterEach`: unmounts first (pending saves still reach the fake API), then restores fetch and the auth plumbing. */
export const stopServing = (): void => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
};
