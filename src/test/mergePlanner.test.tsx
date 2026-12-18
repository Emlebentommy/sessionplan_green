/**
 * Wave 6 people (R4 + R5) in the real planner with the fake API:
 * - „Zusammenlegen“ from the share dialog is ONE undo step: the toast's Undo
 *   brings both entries and their assignments back and saves them;
 * - „Mit Konto zusammenlegen …“ in the „Mitwirkende“ row menu, as a view of
 *   the panel (owner and editors; an editor sees why a merge that changes who
 *   reads a restricted field needs the owner);
 * - persons whose account has no access any more are greyed out and marked
 *   „Inaktiv“ („Mitwirkende“ and card avatars);
 * - sharing from the planner's dialog shows the new account's person at
 *   once, without a reload and without a conflict.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { setCsrfToken } from '@/lib/api/client';
import type { SharePermission } from '@/lib/api/types';
import { resetPrefs } from '@/lib/userPrefsStore';
import type { Person, PlanField, WorkshopData } from '@/types/workshop';
import { createFakeApi, type FakeApi } from './fake-api';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { openMenuOf, openTool, resetScreen, setScreen } from './planner-tools';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const OLGA = 1;
const ALEX = 2;
const BEA = 3;
const CARL = 4;
const GONE = 5;

const BUDGET: PlanField = { id: 'f-budget', name: 'Budget', type: 'longtext', visibleTo: { personIds: ['p-bea'] } };

const persons = (): Person[] => [
  { id: 'p-olga', name: 'Olga', color: '#111111', userId: OLGA },
  { id: 'p-alex', name: 'Alex', color: '#222222', userId: ALEX },
  { id: 'p-bea', name: 'Bea Berg', color: '#333333' },
  { id: 'p-jana', name: 'Jana', color: '#444444' },
  { id: 'p-bea-auto', name: 'Bea Berg', color: '#555555', userId: BEA },
  // Linked to an account that has no access any more, but still assigned: inactive.
  { id: 'p-gone', name: 'Gerd', color: '#666666', userId: GONE },
];

const plan = ({ restricted = false, fields }: { restricted?: boolean; fields?: PlanField[] } = {}): WorkshopData => makeWorkshop({
  persons: persons(),
  ...(restricted && { fields: [BUDGET] }),
  ...(fields && { fields }),
  items: [
    makeBlock({ id: 'b1', title: 'Begrüßung', personIds: ['p-bea', 'p-gone'] }),
    makeBlock({ id: 'b2', title: 'Workshop', personIds: ['p-jana'] }),
    makeBlock({ id: 'b3', title: 'Abschluss', personIds: ['p-bea-auto'] }),
  ],
});

const open = ({ as = OLGA, restricted = false, fields, shares = { [ALEX]: 'edit', [BEA]: 'view', [CARL]: 'view' } }: {
  as?: number; restricted?: boolean; fields?: PlanField[]; shares?: Record<number, SharePermission>;
} = {}) => {
  const api = createFakeApi({
    users: [
      { id: OLGA, name: 'Olga', email: 'olga@example.org' },
      { id: ALEX, name: 'Alex', email: 'alex@example.org' },
      { id: BEA, name: 'Bea Berg', email: 'bea@example.org' },
      { id: CARL, name: 'Carl', email: 'carl@example.org' },
      { id: GONE, name: 'Gerd', email: 'gerd@example.org' },
    ],
  });
  const session = api.addSession({ ownerId: OLGA, data: plan({ restricted, fields }), shares });
  setCsrfToken(api.loginAs(as));
  api.install();
  render(
    <AuthProvider initialState={api.authState()}>
      <MemoryRouter initialEntries={['/s']}>
        <Toaster />
        <Routes>
          <Route path="/s" element={<WorkshopPlanner source={{ kind: 'session', id: session.id }} />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
  return { api, sessionId: session.id };
};

const stored = (api: FakeApi, sessionId: string) => api.sessions.get(sessionId)!.data;
const membersLoaded = (api: FakeApi) => waitFor(() => expect(api.requests.some((r) => r.method === 'GET' && /\/members$/.test(r.path))).toBe(true));
const card = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!;
const openPersonsSection = () => openTool('people');
/** „Mit Konto zusammenlegen …“ from the row „…“ of a person: the merge view of „Mitwirkende“. */
const openMergeView = (personId: string) => {
  const panel = openTool('people');
  const menu = openMenuOf(panel.querySelector<HTMLElement>(`[data-person-id="${personId}"] [data-row-menu-trigger]`)!);
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'tools.people.merge' }));
  return panel.querySelector<HTMLElement>('[data-panel-view="merge"]')!;
};
const mergeEntries = () => [...document.querySelectorAll<HTMLElement>('#tool-panel-people [data-person-id]')]
  .filter((row) => {
    const menu = openMenuOf(row.querySelector<HTMLElement>('[data-row-menu-trigger]')!);
    const has = within(menu).queryByRole('menuitem', { name: 'tools.people.merge' }) !== null;
    fireEvent.keyDown(menu, { key: 'Escape' });
    return has;
  })
  .map((row) => row.getAttribute('data-person-id'));
const openShareDialog = async () => {
  fireEvent.click(screen.getByRole('button', { name: /^planner\.share/ }));
  return screen.findByRole('dialog');
};
const rowOf = (userId: number) => document.querySelector<HTMLElement>(`[data-member-person="${userId}"]`)!;

beforeEach(() => {
  clearAllStorage();
  setScreen({ width: 1440 });
});
afterEach(() => {
  resetScreen();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('merging in the planner', () => {
  it('merges from the share dialog as one undo step: Undo brings both entries and their assignments back', async () => {
    const { api, sessionId } = open();
    await screen.findByDisplayValue('Begrüßung');
    await membersLoaded(api);
    await openShareDialog();
    await waitFor(() => expect(rowOf(BEA)).not.toBeNull());
    fireEvent.click(within(rowOf(BEA)).getByRole('button', { name: 'persons.mergeLabel' }));
    fireEvent.click(within(rowOf(BEA)).getByRole('button', { name: 'merge.confirm' }));

    await waitFor(() => expect(stored(api, sessionId).persons!.some((person) => person.id === 'p-bea-auto')).toBe(false));
    expect(stored(api, sessionId).persons!.find((person) => person.id === 'p-bea')?.userId).toBe(BEA);
    expect(stored(api, sessionId).items[2].personIds).toEqual(['p-bea']);
    // No conflict: the planner took the answer over.
    expect(screen.queryByText('planner.incomingUpdateBanner')).toBeNull();

    const undo = await screen.findByRole('button', { name: 'actions.undo' });
    const puts = api.requestsTo('PUT', `/sessions/${sessionId}`).length;
    fireEvent.click(undo);
    await waitFor(() => expect(api.requestsTo('PUT', `/sessions/${sessionId}`).length).toBeGreaterThan(puts), { timeout: 4000 });
    await waitFor(() => expect(stored(api, sessionId).persons!.map((person) => [person.id, person.userId ?? null])).toEqual([
      ['p-olga', OLGA], ['p-alex', ALEX], ['p-bea', null], ['p-jana', null], ['p-bea-auto', BEA], ['p-gone', GONE],
    ]), { timeout: 4000 });
    expect(stored(api, sessionId).items[2].personIds).toEqual(['p-bea-auto']);
  });

  it('lets an editor merge an entry with the account whose own entry reads a hidden field, without Undo', async () => {
    // The owner restricted „Honorar“ to Bea's own (automatic) entry; Alex cannot see the field.
    const fee: PlanField = { id: 'f-fee', name: 'Honorar', type: 'longtext', visibleTo: { personIds: ['p-bea-auto'] } };
    const { api, sessionId } = open({ as: ALEX, fields: [fee] });
    await screen.findByDisplayValue('Begrüßung');
    await membersLoaded(api);
    const view = openMergeView('p-bea');
    fireEvent.click(within(view).getByRole('radio', { name: /Bea Berg/ }));
    // The server points the hidden field to the survivor: nobody's reading changes, so it is allowed.
    expect(within(view).queryByRole('alert')).toBeNull();
    const confirm = within(view).getByRole('button', { name: 'merge.confirm' });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(stored(api, sessionId).persons!.find((person) => person.id === 'p-bea')?.userId).toBe(BEA));
    expect(stored(api, sessionId).fields).toEqual([{ ...fee, visibleTo: { personIds: ['p-bea'] } }]);
    // Undo would put Bea's own entry back while the hidden field stays with the survivor (Bea would
    // lose „Honorar“): the toast offers no Undo, and earlier steps cannot bring the old entries back.
    await screen.findByText(/merge\./);
    expect(screen.queryByRole('button', { name: 'actions.undo' })).toBeNull();
    const puts = api.requestsTo('PUT', `/sessions/${sessionId}`).length;
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(api.requestsTo('PUT', `/sessions/${sessionId}`).length).toBe(puts);
    expect(stored(api, sessionId).persons!.some((person) => person.id === 'p-bea-auto')).toBe(false);
  });

  it('offers „Mit Konto zusammenlegen …“ in the row menu of a person without account (a view of the panel)', async () => {
    const { api, sessionId } = open();
    await screen.findByDisplayValue('Begrüßung');
    await membersLoaded(api);
    openPersonsSection();
    // Linked persons have no such entry: Bea Berg (by hand) and Jana are the two persons without account.
    expect(mergeEntries()).toEqual(['p-bea', 'p-jana']);

    const view = openMergeView('p-jana');
    const form = view.querySelector<HTMLElement>('[data-merge-form="person"]')!;
    // Accounts without person first, then those already listed (Gerd has no access: not offered);
    // the owner sees their addresses (accounts choose their names), none is chosen beforehand.
    expect(within(form).getAllByRole('radio').map((radio) => radio.closest('label')!.textContent)).toEqual([
      'CCarlcarl@example.org',
      'Omerge.youolga@example.org · merge.alreadyListed',
      'AAlexalex@example.org · merge.alreadyListed',
      'BBBea Bergbea@example.org · merge.alreadyListed',
    ]);
    expect(within(form).getAllByRole('radio').some((radio) => (radio as HTMLInputElement).checked)).toBe(false);
    fireEvent.click(within(form).getByRole('radio', { name: /Carl/ }));
    fireEvent.click(within(form).getByRole('radio', { name: 'merge.keepName' }));
    fireEvent.click(within(form).getByRole('button', { name: 'merge.confirm' }));
    await waitFor(() => expect(stored(api, sessionId).persons!.find((person) => person.id === 'p-jana')?.userId).toBe(CARL));
    // Back to the list (no dialog at all).
    await waitFor(() => expect(document.querySelector('[data-panel-view="merge"]')).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lets an editor merge too, and says why a merge that changes who reads a restricted field needs the owner', async () => {
    const { api, sessionId } = open({ as: ALEX, restricted: true });
    await screen.findByDisplayValue('Begrüßung');
    await membersLoaded(api);
    openPersonsSection();
    const dialog = openMergeView('p-bea'); // Bea Berg (by hand)
    // Same name: Bea's account comes first but is not chosen beforehand (no address for editors);
    // the hidden „Budget“ names this entry.
    expect(within(dialog).getAllByRole('radio')[0]).not.toBeChecked();
    expect(within(dialog).getAllByRole('radio')[0].closest('label')!.textContent).not.toContain('@');
    fireEvent.click(within(dialog).getAllByRole('radio')[0]);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('merge.ownerOnly');
    expect(within(dialog).getByRole('button', { name: 'merge.confirm' })).toBeDisabled();
    // Any account would read „Budget“ through this entry.
    fireEvent.click(within(dialog).getByRole('radio', { name: /Carl/ }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('merge.ownerOnly');
    fireEvent.click(within(dialog).getByRole('button', { name: 'merge.cancel' }));
    await waitFor(() => expect(document.querySelector('[data-panel-view="merge"]')).toBeNull());

    // Jana with Carl's account changes nobody's reading: allowed for editors.
    const second = openMergeView('p-jana');
    fireEvent.click(within(second).getByRole('radio', { name: /Carl/ }));
    fireEvent.click(within(second).getByRole('radio', { name: 'merge.accountName' }));
    fireEvent.click(within(second).getByRole('button', { name: 'merge.confirm' }));
    await waitFor(() => expect(stored(api, sessionId).persons!.find((person) => person.id === 'p-jana')).toMatchObject({ userId: CARL, name: 'Carl' }));
    expect(api.sessions.get(sessionId)!.updatedBy).toBe(ALEX);
    // The field the editor cannot see is untouched.
    expect(stored(api, sessionId).fields![0].visibleTo).toEqual({ personIds: ['p-bea'] });
  });
});

describe('inactive persons in the planner', () => {
  it('greys out a person whose account has no access any more, in „Mitwirkende“ and on the card', async () => {
    const { api } = open();
    await screen.findByDisplayValue('Begrüßung');
    await membersLoaded(api);
    await waitFor(() => expect(card('b1').querySelector('[data-avatar][data-inactive]')).not.toBeNull());
    const inactive = card('b1').querySelector<HTMLElement>('[data-avatar][data-inactive]')!;
    expect(inactive).toHaveClass('person-avatar--inactive');
    expect(inactive).toHaveAttribute('title', 'people.inactiveSuffix');
    // Persons of accounts with access and persons without account are not inactive.
    expect(card('b1').querySelectorAll('[data-avatar][data-inactive]')).toHaveLength(1);

    openPersonsSection();
    const badge = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-account-badge="inactive"]');
      expect(found).not.toBeNull();
      return found!;
    });
    const row = badge.closest<HTMLElement>('[data-person-id]')!;
    expect(row).toHaveTextContent('Gerd');
    // Still deletable (and „Verknüpfung lösen“ cleans up).
    const menu = openMenuOf(row.querySelector<HTMLElement>('[data-row-menu-trigger]')!);
    expect(within(menu).getByRole('menuitem', { name: 'tools.people.deletePerson' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'tools.people.unlink' })).toBeInTheDocument();
  });

  it('marks the inactive person in the presenter (facilitation view)', async () => {
    const { api } = open();
    await screen.findByDisplayValue('Begrüßung');
    await membersLoaded(api);
    fireEvent.click(screen.getByRole('button', { name: 'planner.startLiveMode' }));
    await screen.findByRole('region', { name: 'bar.region' });
    act(() => { fireEvent.keyDown(document.body, { key: 'f', code: 'KeyF' }); });
    const presenter = await screen.findByRole('dialog');
    fireEvent.click(within(presenter).getByRole('radio', { name: 'presenter.moderation' }));
    const name = await within(presenter).findByText('Gerd');
    expect(name).toHaveClass('person-name--inactive');
    expect(name.parentElement!.querySelector('[data-person-inactive]')).toHaveTextContent('people.inactive');
    expect(within(presenter).getByText('Bea Berg', { exact: false })).not.toHaveClass('person-name--inactive');
  });
});

describe('sharing from the planner', () => {
  it('shows the account’s person at once after sharing, without a reload or a conflict', async () => {
    const { api, sessionId } = open({ shares: {} });
    await screen.findByDisplayValue('Begrüßung');
    await membersLoaded(api);
    openPersonsSection();
    expect(screen.queryByText('Carl')).toBeNull();

    const dialog = await openShareDialog();
    const search = await within(dialog).findByRole('combobox', { name: 'people.add' });
    fireEvent.change(search, { target: { value: 'carl' } });
    fireEvent.click(await screen.findByRole('option', { name: /Carl/ }));

    await waitFor(() => expect(stored(api, sessionId).persons!.some((person) => person.userId === CARL)).toBe(true));
    // The planner polled at once (no need to wait for the next poll).
    await waitFor(() => expect(document.querySelectorAll('#tool-panel-people [data-person-id]')).not.toHaveLength(0));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getAllByText('Carl').length).toBeGreaterThan(0), { timeout: 3000 });
    expect(screen.queryByText('planner.incomingUpdateBanner')).toBeNull();
  });
});
