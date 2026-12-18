/**
 * Package PLUS in the real planner (fake API): the round "+" on a card
 * assigns persons, creates a person by name and links an account with
 * access; the card shows them, the server stores them, and each of these is
 * one undo step. Viewers and the public link get no "+". A non-owner editor
 * links an account in a session with a restricted field without a refusal
 * (no team changes, so no field audience grows).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { avatarColor } from '@/lib/userAvatar';
import type { WorkshopSource } from '@/lib/workshopServer';
import type { PlanField, WorkshopData } from '@/types/workshop';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { createFakeApi, type FakeApi } from './fake-api';

const OWNER = 1;
const EDITOR = 2;
const VIEWER = 3;

const REGIE: PlanField = { id: 'f-tech', name: 'Regie', type: 'longtext', visibleTo: { teamIds: ['tech'] } };
const SECRET: PlanField = { id: 'f-anna', name: 'Nur Anna', type: 'longtext', visibleTo: { personIds: ['a'] } };

const plan = (fields?: PlanField[]): WorkshopData => makeWorkshop({
  teams: [{ id: 'tech', name: 'Technik', color: '#0891B2' }],
  persons: [
    { id: 'a', name: 'Anna Berg', color: '#111111', teamId: 'tech' },
    { id: 'b', name: 'Ben Kurz', color: '#222222', teamId: 'tech' },
    { id: 'c', name: 'Carla Diaz', color: '#333333' },
  ],
  ...(fields && { fields }),
  items: [
    makeBlock({ id: 'b1', title: 'Begrüßung', ...(fields && { fieldValues: { 'f-tech': 'Licht aus', 'f-anna': 'Nur für Anna' } }) }),
    makeBlock({ id: 'b2', title: 'Pause' }),
  ],
});

const setup = (as: number, data = plan()) => {
  const api = createFakeApi({ users: [{ id: OWNER, name: 'Olga' }, { id: EDITOR, name: 'Alex' }, { id: VIEWER, name: 'Bea' }] });
  const session = api.addSession({ ownerId: OWNER, data, shares: { [EDITOR]: 'edit', [VIEWER]: 'view' }, publicToken: 'public-token' });
  setCsrfToken(api.loginAs(as));
  api.install();
  return { api, sessionId: session.id, source: { kind: 'session', id: session.id } as WorkshopSource };
};

const renderPlanner = (api: FakeApi, source: WorkshopSource) => {
  render(
    <AuthProvider initialState={api.authState()}>
      <LibraryProvider>
        <MemoryRouter initialEntries={['/s']}>
          <Toaster />
          <Routes>
            <Route path="/s" element={<WorkshopPlanner source={source} />} />
          </Routes>
        </MemoryRouter>
      </LibraryProvider>
    </AuthProvider>,
  );
};

const card = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!;
const plusOf = (id: string) => card(id).querySelector<HTMLButtonElement>('[data-person-add]');
const stored = (api: FakeApi, id: string) => api.sessions.get(id)!.data;
const membersLoaded = (api: FakeApi) =>
  waitFor(() => expect(api.requests.some((request) => request.method === 'GET' && /\/members$/.test(request.path))).toBe(true));

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => clearAllStorage());
afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('the "+" on cards in the planner', () => {
  it('assigns a person, creates one by name and links an account; saved, shown, each one undo step', async () => {
    const { api, sessionId, source } = setup(OWNER);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Begrüßung');
    await membersLoaded(api);

    const plus = plusOf('b1')!;
    expect(plus).toHaveAccessibleName('people.assign.buttonNamed');
    fireEvent.click(plus);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('option', { name: 'Carla Diaz' }));
    const search = within(dialog).getByRole('combobox');
    fireEvent.change(search, { target: { value: 'Karl' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    // An account with access that no person stands for yet (Bea can view).
    fireEvent.click(within(dialog).getByRole('option', { name: /^Bea/ }));
    fireEvent.keyDown(search, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await waitFor(() => expect(stored(api, sessionId).items[0].personIds).toHaveLength(3), { timeout: 4000 });
    const data = stored(api, sessionId);
    const karl = data.persons.find((person) => person.name === 'Karl')!;
    const bea = data.persons.find((person) => person.userId === VIEWER)!;
    expect(karl).toEqual({ id: karl.id, name: 'Karl', color: avatarColor('Karl') });
    expect(bea).toMatchObject({ name: 'Bea', userId: VIEWER });
    expect(bea).not.toHaveProperty('teamId');
    expect(data.items[0].personIds).toEqual(['c', karl.id, bea.id]);
    expect(data.items[1].personIds ?? []).toEqual([]);
    // The card shows them (in assignment order) and the "+" describes them.
    const avatars = Array.from(card('b1').querySelectorAll('.person-avatar-list [title]')).map((element) => element.getAttribute('title'));
    expect(avatars).toEqual(['Carla Diaz', 'Karl', 'Bea']);
    expect(plusOf('b1')).toHaveAccessibleDescription('people.assign.assigned');

    // Undo: the account link with its assignment, then Karl with his — one step each.
    fireEvent.click(screen.getAllByRole('button', { name: 'planner.undo' })[0]);
    await waitFor(() => expect(stored(api, sessionId).persons.some((person) => person.userId === VIEWER)).toBe(false), { timeout: 4000 });
    expect(stored(api, sessionId).items[0].personIds).toEqual(['c', karl.id]);
    fireEvent.click(screen.getAllByRole('button', { name: 'planner.undo' })[0]);
    await waitFor(() => expect(stored(api, sessionId).persons.some((person) => person.name === 'Karl')).toBe(false), { timeout: 4000 });
    expect(stored(api, sessionId).items[0].personIds).toEqual(['c']);
    fireEvent.click(screen.getAllByRole('button', { name: 'planner.undo' })[0]);
    // Back to the plan as it was (the block had no personIds at all).
    await waitFor(() => expect(stored(api, sessionId).items[0]).not.toHaveProperty('personIds'), { timeout: 4000 });
  }, 20_000);

  it('assigns a whole team with one pick', async () => {
    const { api, sessionId, source } = setup(OWNER);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Pause');
    fireEvent.click(plusOf('b2')!);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('option', { name: 'dialog.wholeTeamOf' }));
    await waitFor(() => expect(stored(api, sessionId).items[1].personIds).toEqual(['a', 'b']), { timeout: 4000 });
    expect(card('b2').querySelector('[data-team-pill="tech"]')).not.toBeNull();
  });

  it('is not there for viewers', async () => {
    const viewer = setup(VIEWER);
    renderPlanner(viewer.api, viewer.source);
    await screen.findByText('Begrüßung');
    expect(document.querySelectorAll('[data-person-add]')).toHaveLength(0);
  });

  it('is not there on the public link', async () => {
    const { api } = setup(VIEWER);
    renderPlanner(api, { kind: 'public', token: 'public-token' });
    await screen.findByText('Begrüßung');
    expect(document.querySelectorAll('[data-person-add]')).toHaveLength(0);
  });

  it('lets an editor outside restricted fields link an account: saved without a refusal, hidden values kept', async () => {
    const { api, sessionId, source } = setup(EDITOR, plan([REGIE, SECRET]));
    renderPlanner(api, source);
    await screen.findByDisplayValue('Begrüßung');
    await membersLoaded(api);
    fireEvent.click(plusOf('b1')!);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('option', { name: /^Olga/ }));
    fireEvent.click(within(dialog).getByRole('option', { name: 'Carla Diaz' }));
    await waitFor(() => expect(stored(api, sessionId).items[0].personIds).toHaveLength(2), { timeout: 4000 });
    const data = stored(api, sessionId);
    expect(data.persons.find((person) => person.userId === OWNER)).not.toHaveProperty('teamId');
    // The hidden values and who may read them stay as they were.
    expect(data.items[0].fieldValues).toEqual({ 'f-tech': 'Licht aus', 'f-anna': 'Nur für Anna' });
    expect(data.fields).toEqual([REGIE, SECRET]);
    expect(screen.queryByText('planner.syncRejectedChangeTitle')).toBeNull();
  });
});
