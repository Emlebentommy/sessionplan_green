/**
 * Field visibility in the real planner against the fake API (which mirrors
 * api/_lib/field_visibility.php): who sees a restricted field, merge-back of
 * hidden values when someone else saves, the owner-only "Sichtbar für", the
 * field limit with hidden fields, the public link, and a refused save
 * (403 visibility_owner_only) that keeps the planner editable.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { readUnsavedEdits } from '@/lib/unsavedSessionEdits';
import type { WorkshopSource } from '@/lib/workshopServer';
import type { PlanField, WorkshopData } from '@/types/workshop';
import { openMenuOf, openTool, resetScreen, setScreen, toolPanel } from './planner-tools';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { createFakeApi, type FakeApi } from './fake-api';

const OWNER = 1;
const ANNA = 2; // edit, linked to p-anna in team Technik
const BEN = 3; // edit, not in any audience
const VERA = 4; // view, linked to p-vera in team Technik
const UWE = 5; // view, not linked

const REGIE: PlanField = { id: 'f-tech', name: 'Regie', type: 'longtext', visibleTo: { teamIds: ['t-tech'] } };
const ROOM: PlanField = { id: 'f-room', name: 'Raum', type: 'longtext' };
const FEE: PlanField = { id: 'f-fee', name: 'Honorar', type: 'longtext', visibleTo: {} };

const plan = (fields: PlanField[] = [ROOM, REGIE, FEE]): WorkshopData => makeWorkshop({
  teams: [{ id: 't-tech', name: 'Technik', color: '#0891B2' }],
  persons: [
    { id: 'p-anna', name: 'Anna', color: '#111111', teamId: 't-tech', userId: ANNA },
    { id: 'p-vera', name: 'Vera', color: '#222222', teamId: 't-tech', userId: VERA },
    { id: 'p-ben', name: 'Ben', color: '#333333', userId: BEN },
  ],
  fields,
  items: [
    makeBlock({ id: 'b1', title: 'Eröffnung', fieldValues: { 'f-room': 'Saal 1', 'f-tech': 'Licht aus', 'f-fee': '500 Euro' } }),
    makeBlock({ id: 'b2', title: 'Pause', fieldValues: { 'f-tech': 'Musik an' } }),
  ],
});

const setup = (as: number, data = plan()) => {
  const api = createFakeApi({
    users: [{ id: OWNER, name: 'Olga' }, { id: ANNA, name: 'Anna' }, { id: BEN, name: 'Ben' }, { id: VERA, name: 'Vera' }, { id: UWE, name: 'Uwe' }],
  });
  const session = api.addSession({
    ownerId: OWNER,
    data,
    shares: { [ANNA]: 'edit', [BEN]: 'edit', [VERA]: 'view', [UWE]: 'view' },
    publicToken: 'public-token',
  });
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
/** The tools (from lg): „Session einrichten“ for the fields, „Mitwirkende“ for persons and teams. */
const sidebar = () => document.querySelector<HTMLElement>('[data-planner-tools]')!;
const openFields = () => openTool('setup');
const fieldRow = (name: string) => within(toolPanel('setup')).getByText(name).closest<HTMLElement>('[data-tool-item]')!;
const editField = (name: string) => {
  fireEvent.click(fieldRow(name).querySelector<HTMLElement>('[data-tool-row]')!);
  return within(toolPanel('setup')).getByRole('form', { name: 'tools.view.fieldEdit' });
};
const stored = (api: FakeApi, id: string) => api.sessions.get(id)!.data;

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

describe('restricted fields for readers', () => {
  it('shows a viewer in the team the field with its lock, and a viewer outside nothing of it', async () => {
    const first = setup(VERA);
    renderPlanner(first.api, first.source);
    expect(await screen.findByText('Licht aus')).toBeInTheDocument();
    expect(screen.getByText('Saal 1')).toBeInTheDocument();
    expect(screen.queryByText('500 Euro')).toBeNull();
    expect(card('b1').querySelector('[data-field-id="f-tech"] [data-field-lock]')).not.toBeNull();
    expect(card('b1').querySelector('[data-field-id="f-room"] [data-field-lock]')).toBeNull();
  });

  it('never sends hidden fields to a viewer outside the audience', async () => {
    const { api, sessionId, source } = setup(UWE);
    renderPlanner(api, source);
    expect(await screen.findByText('Saal 1')).toBeInTheDocument();
    expect(screen.queryByText('Licht aus')).toBeNull();
    const detail = api.sessionDetail(sessionId, UWE);
    expect(JSON.stringify(detail.data)).not.toMatch(/Licht aus|500 Euro|visibleTo/);
    expect(detail.hiddenFieldCount).toBe(2);
  });

  it('leaves restricted fields out of the public link', async () => {
    const { api } = setup(UWE);
    renderPlanner(api, { kind: 'public', token: 'public-token' });
    expect(await screen.findByText('Saal 1')).toBeInTheDocument();
    expect(screen.queryByText('Licht aus')).toBeNull();
    expect(screen.queryByText('500 Euro')).toBeNull();
  });
});

describe('editing with restricted fields', () => {
  it('keeps the hidden fields and values when an editor outside the audience saves', async () => {
    const { api, sessionId, source } = setup(BEN);
    renderPlanner(api, source);
    const title = await screen.findByDisplayValue('Eröffnung');
    expect(screen.queryByText('Licht aus')).toBeNull();
    fireEvent.change(title, { target: { value: 'Begrüßung' } });
    await waitFor(() => expect(stored(api, sessionId).items[0].title).toBe('Begrüßung'), { timeout: 4000 });
    const data = stored(api, sessionId);
    expect(data.fields).toEqual([ROOM, REGIE, FEE]);
    expect(data.items[0].fieldValues).toEqual({ 'f-room': 'Saal 1', 'f-tech': 'Licht aus', 'f-fee': '500 Euro' });
    expect(data.items[1].fieldValues).toEqual({ 'f-tech': 'Musik an' });
  });

  it('offers "Sichtbar für" to the owner only; others see the lock', async () => {
    const owner = setup(OWNER);
    renderPlanner(owner.api, owner.source);
    await screen.findByDisplayValue('Eröffnung');
    openFields();
    expect(fieldRow('Honorar').querySelector('[data-field-lock]')).toHaveAttribute('title', 'visibility.badgeOwnerOnly');
    const form = editField('Honorar');
    expect(within(form).getByRole('group', { name: 'visibility.legend' })).toBeInTheDocument();
    // Make "Raum" visible to the owner and team Technik only.
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.cancel' }));
    const roomForm = editField('Raum');
    fireEvent.click(within(roomForm).getByRole('radio', { name: 'visibility.selected' }));
    fireEvent.click(within(roomForm).getByRole('checkbox', { name: 'visibility.teamOption' }));
    fireEvent.click(within(roomForm).getByRole('button', { name: 'tools.view.save' }));
    await waitFor(() => expect(stored(owner.api, owner.sessionId).fields![0]).toEqual({ ...ROOM, visibleTo: { teamIds: ['t-tech'] } }), { timeout: 4000 });
  });

  it('shows an editor in the audience the lock and no visibility control', async () => {
    const { api, source } = setup(ANNA);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Eröffnung');
    openFields();
    expect(fieldRow('Regie').querySelector('[data-field-lock]')).toHaveAttribute('title', 'visibility.badge');
    expect(within(toolPanel('setup')).queryByText('Honorar')).toBeNull();
    const form = editField('Regie');
    expect(within(form).queryByRole('group', { name: 'visibility.legend' })).toBeNull();
    // Read-only: who sees it, and that only the owner decides.
    expect(form.querySelector('[data-visibility-readonly]')).toHaveTextContent('visibility.badge');
    expect(form.querySelector('[data-visibility-readonly]')).toHaveTextContent('tools.view.visibilityOwnerOnly');
  });

  it('offers no empty editor on the card for a field hidden from the editor', async () => {
    const { api, source } = setup(BEN);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Eröffnung');
    // Ben does not read „Regie“ or „Honorar“: only „Raum“ (and the notes) can be written to.
    expect(card('b2').querySelector('[data-field-id="f-tech"]')).toBeNull();
    expect(card('b2').querySelector('[data-field-id="f-fee"]')).toBeNull();
    expect(card('b2').querySelector('[data-field-id="f-room"]')).toHaveAttribute('data-field-state', 'ghost');
  });

  it('shows the lock on a restricted text field the editor reads, and describes its audience', async () => {
    const { api, source } = setup(ANNA);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Eröffnung');
    const regie = card('b1').querySelector<HTMLElement>('[data-field-id="f-tech"]')!;
    expect(regie).toHaveAttribute('data-field-state', 'preview');
    expect(regie.querySelector('[data-field-lock]')).not.toBeNull();
    // Named after the field and the block (inline.fieldLabel: „Regie – „Eröffnung““).
    expect(within(regie).getByRole('textbox', { name: 'inline.fieldLabel' })).toHaveAccessibleDescription('visibility.badge');
  });

  it('counts hidden fields towards the limit of 20', async () => {
    const many = Array.from({ length: 18 }, (_, i): PlanField => ({ id: `f${i}`, name: `Feld ${i}`, type: 'longtext' }));
    const { api, source } = setup(BEN, plan([...many, REGIE, FEE]));
    renderPlanner(api, source);
    await screen.findByDisplayValue('Eröffnung');
    openFields();
    expect(within(toolPanel('setup')).queryByRole('button', { name: 'tools.setup.addField' })).toBeNull();
    expect(within(toolPanel('setup')).getByText(/panel\.limit.*visibility\.limitHidden/)).toBeInTheDocument();
  });

  it('treats a refused visibility change as a rejected save: local state and editing stay, the next edit is saved', async () => {
    const { api, sessionId, source } = setup(ANNA);
    renderPlanner(api, source);
    const title = await screen.findByDisplayValue('Eröffnung');
    api.fail({
      method: 'PUT',
      path: `/sessions/${sessionId}`,
      status: 403,
      code: 'visibility_owner_only',
      message: 'Nur die Eigentümer*in kann ändern, wer eingeschränkte Felder sieht.',
    });
    fireEvent.change(title, { target: { value: 'Begrüßung' } });
    expect(await screen.findByText('planner.syncRejectedChangeTitle', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.queryByText('planner.writeAccessLostBanner')).toBeNull();
    // Still editable, with the local change.
    expect(screen.getByDisplayValue('Begrüßung')).not.toHaveAttribute('readonly');
    expect(sidebar()).not.toBeNull();
    expect(stored(api, sessionId).items[0].title).toBe('Eröffnung');

    fireEvent.change(screen.getByDisplayValue('Begrüßung'), { target: { value: 'Begrüßung!' } });
    await waitFor(() => expect(stored(api, sessionId).items[0].title).toBe('Begrüßung!'), { timeout: 4000 });
    await waitFor(() => expect(screen.queryByText('planner.syncRejectedChangeTitle')).toBeNull());
    expect(stored(api, sessionId).items[0].fieldValues).toEqual({ 'f-room': 'Saal 1', 'f-tech': 'Licht aus', 'f-fee': '500 Euro' });
  });

  it('refuses in the fake API, like the server, when an editor lifts a restriction', async () => {
    const { api, sessionId } = setup(ANNA);
    const visible = api.sessionDetail(sessionId, ANNA);
    expect(visible.data.fields!.map((f) => f.id)).toEqual(['f-room', 'f-tech']);
    const lifted = structuredClone(visible.data);
    delete lifted.fields![1].visibleTo;
    const response = await fetch(`/api/sessions/${sessionId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': api.csrfToken! },
      body: JSON.stringify({ data: lifted, baseVersion: visible.version }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: 'visibility_owner_only', reason: 'changed' });
    expect(stored(api, sessionId).fields![1]).toEqual(REGIE);
  });
});

describe('undo, deletions and refused saves with fields hidden from the editor', () => {
  const deleteTeam = async () => {
    const panel = openTool('people');
    const team = await within(panel).findByRole('group', { name: 'Technik' });
    const menu = openMenuOf(team.querySelector<HTMLElement>('[data-team-id] [data-row-menu-trigger]')!);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'tools.people.deleteTeam' }));
  };

  it('refuses an Undo the server would refuse (a hidden field names the team) and keeps saving', async () => {
    const { api, sessionId, source } = setup(BEN);
    // Ben learns who reads the fields hidden from him (ids only), not their names or values.
    expect(api.sessionDetail(sessionId, BEN)).toMatchObject({ hiddenFieldCount: 2, hiddenFieldAudiences: [{ teamIds: ['t-tech'] }, {}] });
    renderPlanner(api, source);
    await screen.findByDisplayValue('Eröffnung');
    await deleteTeam();
    // Narrowing is allowed and saved.
    await waitFor(() => expect(stored(api, sessionId).teams).toBeUndefined(), { timeout: 4000 });
    fireEvent.click(await screen.findByRole('button', { name: 'actions.undo' }));
    expect(await screen.findByText(/visibility\.undoRefused/)).toBeInTheDocument();
    expect(screen.queryByText('planner.syncRejectedChangeTitle')).toBeNull();
    // The refused step is gone, and saving goes on.
    fireEvent.change(screen.getByDisplayValue('Eröffnung'), { target: { value: 'Begrüßung' } });
    await waitFor(() => expect(stored(api, sessionId).items[0].title).toBe('Begrüßung'), { timeout: 4000 });
    expect(stored(api, sessionId).teams).toBeUndefined();
    expect(stored(api, sessionId).items[0].fieldValues).toEqual({ 'f-room': 'Saal 1', 'f-tech': 'Licht aus', 'f-fee': '500 Euro' });
  });

  it('never removes a block that only looks empty on Backspace; deleting it offers Undo, which brings its hidden values back', async () => {
    const data = plan();
    data.items.push(makeBlock({ id: 'b3', title: '', fieldValues: { 'f-fee': '300 Euro' } }));
    const { api, sessionId, source } = setup(BEN, data);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Eröffnung');
    const input = card('b3').querySelector<HTMLInputElement>('[data-block-title-input]')!;
    input.focus();
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(card('b3')).not.toBeNull();

    // Deleted through its menu: Undo is offered although the block looks empty.
    const items = () => stored(api, sessionId).items.map((item) => item.id);
    fireEvent.keyDown(within(card('b3')).getAllByRole('button', { name: 'actions.menu' })[0], { key: 'Enter' });
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'actions.delete' }));
    await waitFor(() => expect(items()).toEqual(['b1', 'b2']), { timeout: 4000 });
    fireEvent.click(await screen.findByRole('button', { name: 'actions.undo' }));
    await waitFor(() => expect(items()).toEqual(['b1', 'b2', 'b3']), { timeout: 4000 });
    expect(stored(api, sessionId).items[2].fieldValues).toEqual({ 'f-fee': '300 Euro' });
  });

  it('offers Undo and "Gespeicherten Stand laden" in the refused-save banner', async () => {
    const { api, sessionId, source } = setup(ANNA);
    renderPlanner(api, source);
    const title = await screen.findByDisplayValue('Eröffnung');
    api.fail({
      method: 'PUT',
      path: `/sessions/${sessionId}`,
      status: 403,
      code: 'visibility_owner_only',
      message: 'Nur die Eigentümer*in kann ändern, wer eingeschränkte Felder sieht.',
    });
    fireEvent.change(title, { target: { value: 'Begrüßung' } });
    const banner = (await screen.findByText('planner.syncRejectedChangeTitle', {}, { timeout: 4000 })).closest<HTMLElement>('[role="alert"]')!;
    // Leaving now would keep the refused state for the next visit …
    window.dispatchEvent(new Event('pagehide'));
    expect(readUnsavedEdits(sessionId, ANNA)?.data.items[0].title).toBe('Begrüßung');
    expect(within(banner).getByRole('button', { name: 'actions.undo' })).toBeInTheDocument();
    fireEvent.click(within(banner).getByRole('button', { name: 'planner.syncRejectedReload' }));
    // Asks first: the local changes are given up.
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('planner.syncRejectedReloadText');
    fireEvent.click(within(confirm).getByRole('button', { name: 'planner.syncRejectedReload' }));
    expect(await screen.findByDisplayValue('Eröffnung')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('planner.syncRejectedChangeTitle')).toBeNull());
    // Nothing refused is kept for the next visit either.
    expect(readUnsavedEdits(sessionId, ANNA)).toBeNull();
    // Saving works again.
    fireEvent.change(screen.getByDisplayValue('Eröffnung'), { target: { value: 'Neu' } });
    await waitFor(() => expect(stored(api, sessionId).items[0].title).toBe('Neu'), { timeout: 4000 });
  });

  it('warns an editor before moving a linked person into a team that reads a hidden field', async () => {
    const data = plan([ROOM, { ...REGIE, visibleTo: { teamIds: ['t-tech'] } }]);
    data.teams!.push({ id: 't-press', name: 'Presse', color: '#C2410C' });
    const { api, source } = setup(BEN, data);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Eröffnung');
    const panel = openTool('people');
    const ben = (await within(panel).findAllByText('Ben')).map((el) => el.closest<HTMLElement>('[data-person-id]')).find(Boolean)!;
    fireEvent.click(ben.querySelector<HTMLElement>('[data-tool-row]')!);
    const form = within(panel).getByRole('form', { name: 'tools.view.personEdit' });
    const choose = (option: string) => {
      fireEvent.keyDown(within(form).getByRole('combobox', { name: 'tools.view.team' }), { key: 'Enter' });
      fireEvent.click(screen.getByRole('option', { name: option }));
    };
    // "Regie" is hidden from Ben and readable by team Technik: the server would refuse the move.
    choose('Technik');
    expect(within(form).getByText('visibility.teamChangeBlocked')).toBeInTheDocument();
    expect(within(form).getByRole('button', { name: 'tools.view.save' })).toBeDisabled();
    choose('Presse');
    expect(within(form).queryByText('visibility.teamChangeBlocked')).toBeNull();
    expect(within(form).getByRole('button', { name: 'tools.view.save' })).toBeEnabled();
  });
});
