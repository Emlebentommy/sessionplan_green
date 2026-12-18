/**
 * The share dialog against the fake API: the owner's people, public link,
 * Ablauf-Link, edit link and ownership transfer; the view of a person the session is
 * shared with; snapshot link and exports (with the plan of the planner or
 * loaded by the dialog); dialog on desktop, drawer on phones.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { toast } from 'sonner';
import { ShareDialog, type ShareDialogProps } from '@/modules/planner/ShareDialog';
import { AuthProvider } from '@/contexts/AuthContext';
import { setCsrfToken } from '@/lib/api/client';
import { encodeWorkshopToUrl, getWorkshopFromHash } from '@/lib/workshopUrl';
import { resetPrefs } from '@/lib/userPrefsStore';
import type { SharePermission } from '@/lib/api/types';
import type { WorkshopData } from '@/types/workshop';
import { createFakeApi, type FakeApi } from './fake-api';
import { installClipboardMock, makeBlock, makeWorkshop } from './test-helpers';

const i18n = vi.hoisted(() => {
  const t = (key: string, options?: Record<string, unknown>) =>
    options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key;
  return { t, i18n: { language: 'de' } };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => i18n,
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
const device = vi.hoisted(() => ({ mobile: false }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => device.mobile }));

// Radix switches measure themselves; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const OLGA = 1;
const ALEX = 2;
const BEA = 3;

const twoDays = (): WorkshopData => makeWorkshop({
  workshop: { ...makeWorkshop().workshop, title: 'Retreat', lastModified: '2026-12-14T09:30:00Z' },
  items: [makeBlock({ title: 'Day one' })],
  days: [{ id: 'day-1' }, { id: 'day-2', items: [makeBlock({ title: 'Day two' })] }],
});

interface Setup {
  as?: number;
  shares?: Record<number, SharePermission>;
  publicToken?: string | null;
  editToken?: string | null;
}

const setup = ({ as = OLGA, shares = {}, publicToken = null, editToken = null }: Setup = {}) => {
  const api = createFakeApi({
    users: [
      { id: OLGA, name: 'Olga', email: 'olga@example.org' },
      { id: ALEX, name: 'Alex', email: 'alex@example.org' },
      { id: BEA, name: 'Bea', email: 'bea@example.org' },
      { id: 4, name: 'Carl', email: 'carl@example.org' },
    ],
  });
  const session = api.addSession({ ownerId: OLGA, data: twoDays(), shares, publicToken, editToken });
  setCsrfToken(api.loginAs(as));
  api.install();
  return { api, sessionId: session.id };
};

const renderDialog = (api: FakeApi, props: Partial<ShareDialogProps> & Pick<ShareDialogProps, 'sessionId'>) => {
  const all: ShareDialogProps = {
    open: true,
    onOpenChange: vi.fn(),
    title: 'Retreat',
    permission: 'owner',
    onSharingChanged: vi.fn(),
    ...props,
  };
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>overview</p> },
      { path: '/s/:sessionId', element: <ShareDialog {...all} /> },
    ],
    { initialEntries: [`/s/${props.sessionId}`] },
  );
  render(
    <AuthProvider initialState={api.authState()}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return { props: all, router };
};

const openMenu = (name: string | RegExp) => {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });
  return within(screen.getByRole('menu'));
};

const confirm = (name: string) => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name }));

const peopleList = () => within(screen.getByRole('list', { name: 'people.listLabel' }));

let clipboard: ReturnType<typeof installClipboardMock>;
beforeEach(() => {
  device.mobile = false;
  clipboard = installClipboardMock();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('owner: people', () => {
  it('lists the owner and the people with their permission, and reports the state', async () => {
    const { api, sessionId } = setup({ shares: { [BEA]: 'edit' } });
    const { props } = renderDialog(api, { sessionId, plan: twoDays() });

    expect(await screen.findByText('people.you Olga')).toBeInTheDocument();
    expect(peopleList().getByText('Bea')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'people.access Bea permission.edit' })).toHaveTextContent('permission.edit');
    expect(props.onSharingChanged).toHaveBeenLastCalledWith({ isPublic: false, hasAgendaLink: false, hasEditLink: false, shareCount: 1 });
    // The planner passed the plan: the session itself is not loaded.
    expect(api.requestsTo('GET', `/sessions/${sessionId}`)).toHaveLength(0);
  });

  it('finds people by keyboard, skips those with access and adds the pick with the chosen permission', async () => {
    const { api, sessionId } = setup({ shares: { [BEA]: 'edit' } });
    const { props } = renderDialog(api, { sessionId, plan: twoDays() });
    const search = await screen.findByRole('combobox', { name: 'people.add' });

    const newPermission = openMenu('people.newPermission permission.view');
    fireEvent.click(newPermission.getByRole('menuitemradio', { name: /permission\.edit/ }));
    expect(screen.getByRole('button', { name: 'people.newPermission permission.edit' })).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'example' } });
    const listbox = screen.getByRole('listbox', { name: 'people.add' });
    expect(await within(listbox).findByRole('option', { name: /Alex/ })).toBeInTheDocument();
    expect(api.requestsTo('GET', '/users')).toHaveLength(1);
    expect(api.requestsTo('GET', '/users')[0].query.get('q')).toBe('example');
    expect(within(listbox).getByRole('option', { name: /Bea/ })).toHaveAttribute('aria-disabled', 'true');
    expect(within(listbox).getByRole('option', { name: /Bea/ })).toHaveTextContent('people.hasAccess');

    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(search).toHaveAttribute('aria-activedescendant', within(listbox).getByRole('option', { name: /Alex/ }).id);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(search).toHaveAttribute('aria-activedescendant', within(listbox).getByRole('option', { name: /Carl/ }).id);
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(peopleList().getByText('Alex')).toBeInTheDocument();
    expect(search).toHaveValue('');
    expect(search).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(api.sessions.get(sessionId)!.shares.get(ALEX)?.permission).toBe('edit'));
    expect(api.requestsTo('PUT', `/sessions/${sessionId}/shares/${ALEX}`)[0].body).toEqual({ permission: 'edit' });
    await waitFor(() => expect(props.onSharingChanged).toHaveBeenLastCalledWith({ isPublic: false, hasAgendaLink: false, hasEditLink: false, shareCount: 2 }));
    expect(toast.success).toHaveBeenCalledWith('people.added Alex');
  });

  it('changes and revokes a permission', async () => {
    const { api, sessionId } = setup({ shares: { [BEA]: 'edit' } });
    renderDialog(api, { sessionId, plan: twoDays() });
    await screen.findByText('people.you Olga');

    fireEvent.click(openMenu('people.access Bea permission.edit').getByRole('menuitemradio', { name: /permission\.view/ }));
    expect(screen.getByRole('button', { name: 'people.access Bea permission.view' })).toBeInTheDocument();
    await waitFor(() => expect(api.sessions.get(sessionId)!.shares.get(BEA)?.permission).toBe('view'));

    fireEvent.click(openMenu('people.access Bea permission.view').getByRole('menuitem', { name: 'people.remove' }));
    expect(peopleList().queryByText('Bea')).toBeNull();
    expect(screen.getByText('people.empty')).toBeInTheDocument();
    await waitFor(() => expect(api.sessions.get(sessionId)!.shares.has(BEA)).toBe(false));
    expect(toast.success).toHaveBeenCalledWith('people.removed Bea');
  });

  it('undoes a change the server refused and says why', async () => {
    const { api, sessionId } = setup({ shares: { [BEA]: 'edit' } });
    const { props } = renderDialog(api, { sessionId, plan: twoDays() });
    await screen.findByText('people.you Olga');

    api.fail({ method: 'DELETE', path: `/sessions/${sessionId}/shares/${BEA}`, network: 'before', delayMs: 20 });
    fireEvent.click(openMenu('people.access Bea permission.edit').getByRole('menuitem', { name: 'people.remove' }));
    expect(peopleList().queryByText('Bea')).toBeNull();
    await waitFor(() => expect(peopleList().getByText('Bea')).toBeInTheDocument());
    expect(toast.error).toHaveBeenCalledWith('people.removeFailed Bea', { description: 'errors.network' });
    expect(props.onSharingChanged).toHaveBeenLastCalledWith({ isPublic: false, hasAgendaLink: false, hasEditLink: false, shareCount: 1 });
  });

  it('closes an open result list with Escape before the dialog', async () => {
    const { api, sessionId } = setup();
    const { props } = renderDialog(api, { sessionId, plan: twoDays() });
    const search = await screen.findByRole('combobox', { name: 'people.add' });
    fireEvent.change(search, { target: { value: 'alex' } });
    await screen.findByRole('option', { name: /Alex/ });

    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveAttribute('aria-expanded', 'false');
    expect(props.onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows profile pictures of the owner, the people and the search results, else initials', async () => {
    const { api, sessionId } = setup({ shares: { [BEA]: 'edit' } });
    const olgaPicture = api.setAvatar(OLGA)!;
    const beaPicture = api.setAvatar(BEA)!;
    const alexPicture = api.setAvatar(ALEX)!;
    // The owner row uses the logged-in account of the auth state.
    renderDialog(api, { sessionId, plan: twoDays() });

    const ownerRow = (await screen.findByText('people.you Olga')).closest('li')!;
    expect(ownerRow.querySelector('img')).toHaveAttribute('src', olgaPicture);
    expect(peopleList().getByText('Bea').closest('li')!.querySelector('img')).toHaveAttribute('src', beaPicture);

    fireEvent.change(screen.getByRole('combobox', { name: 'people.add' }), { target: { value: 'a' } });
    const alex = await screen.findByRole('option', { name: /Alex/ });
    expect(alex.querySelector('img')).toHaveAttribute('src', alexPicture);
    const carl = screen.getByRole('option', { name: /Carl/ });
    expect(carl.querySelector('img')).toBeNull();
    // Decorative: the option is still named by the person, not by an image.
    expect(carl).toHaveAccessibleName(/^Carl/);
  });

  it('says when nobody matches', async () => {
    const { api, sessionId } = setup();
    renderDialog(api, { sessionId, plan: twoDays() });
    fireEvent.change(await screen.findByRole('combobox', { name: 'people.add' }), { target: { value: 'zora' } });
    expect(await screen.findByText('search.noResults')).toBeInTheDocument();
  });

  it('shows a load error with a retry', async () => {
    const { api, sessionId } = setup();
    api.fail({ method: 'GET', path: `/sessions/${sessionId}/shares`, status: 500 });
    renderDialog(api, { sessionId, plan: twoDays() });

    expect(await screen.findByText('sharesLoadFailed')).toBeInTheDocument();
    expect(screen.getByText('errors.server')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    expect(await screen.findByText('people.you Olga')).toBeInTheDocument();
  });
});

describe('owner: links', () => {
  it('turns the public link on, copies it, makes a new one and turns it off after asking', async () => {
    const { api, sessionId } = setup();
    const { props } = renderDialog(api, { sessionId, plan: twoDays() });
    const toggle = await screen.findByRole('switch', { name: 'links.public.toggle' });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    const field = await screen.findByLabelText('links.public.label');
    const first = api.sessions.get(sessionId)!.publicToken!;
    expect(field).toHaveValue(`${window.location.origin}/p/${first}`);
    expect(api.requestsTo('POST', `/sessions/${sessionId}/public-link`)[0].body).toEqual({ enabled: true });
    await waitFor(() => expect(props.onSharingChanged).toHaveBeenLastCalledWith({ isPublic: true, hasAgendaLink: false, hasEditLink: false, shareCount: 0 }));

    fireEvent.click(screen.getByRole('button', { name: 'links.copy' }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith(`${window.location.origin}/p/${first}`));
    expect(await screen.findAllByText('links.copied')).not.toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'links.regenerate' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('links.public.regenerateConfirm.title');
    confirm('links.public.regenerateConfirm.confirm');
    await waitFor(() => expect(api.sessions.get(sessionId)!.publicToken).not.toBe(first));
    const second = api.sessions.get(sessionId)!.publicToken!;
    await waitFor(() => expect(screen.getByLabelText('links.public.label')).toHaveValue(`${window.location.origin}/p/${second}`));
    expect(toast.success).toHaveBeenCalledWith('links.public.regenerateDone');

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    confirm('links.public.disableConfirm.confirm');
    await waitFor(() => expect(api.sessions.get(sessionId)!.publicToken).toBeNull());
    expect(toggle).not.toBeChecked();
    expect(screen.queryByLabelText('links.public.label')).toBeNull();
    await waitFor(() => expect(props.onSharingChanged).toHaveBeenLastCalledWith({ isPublic: false, hasAgendaLink: false, hasEditLink: false, shareCount: 0 }));
  });

  it('keeps the link when the person cancels', async () => {
    const { api, sessionId } = setup({ publicToken: 'tok-public' });
    renderDialog(api, { sessionId, plan: twoDays() });
    fireEvent.click(await screen.findByRole('switch', { name: 'links.public.toggle' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'cancel' }));

    expect(screen.getByRole('switch', { name: 'links.public.toggle' })).toBeChecked();
    expect(screen.getByLabelText('links.public.label')).toHaveValue(`${window.location.origin}/p/tok-public`);
    expect(api.requestsTo('POST', `/sessions/${sessionId}/public-link`)).toHaveLength(0);
  });

  it('restores the link when switching it off fails', async () => {
    const { api, sessionId } = setup({ publicToken: 'tok-public' });
    renderDialog(api, { sessionId, plan: twoDays() });
    api.fail({ method: 'POST', path: `/sessions/${sessionId}/public-link`, status: 500 });
    fireEvent.click(await screen.findByRole('switch', { name: 'links.public.toggle' }));
    confirm('links.public.disableConfirm.confirm');

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('links.public.disableFailed', { description: 'errors.server' }));
    expect(screen.getByRole('switch', { name: 'links.public.toggle' })).toBeChecked();
    expect(screen.getByLabelText('links.public.label')).toHaveValue(`${window.location.origin}/p/tok-public`);
  });

  it('offers the edit link with a warning and mentions it when someone loses access', async () => {
    const { api, sessionId } = setup({ shares: { [BEA]: 'edit' } });
    const { props } = renderDialog(api, { sessionId, plan: twoDays() });
    expect(await screen.findByText('links.edit.warning')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('switch', { name: 'links.edit.toggle' }));
    const field = await screen.findByLabelText('links.edit.label');
    expect(field).toHaveValue(`${window.location.origin}/join/${api.sessions.get(sessionId)!.editToken}`);
    await waitFor(() => expect(props.onSharingChanged).toHaveBeenLastCalledWith({ isPublic: false, hasAgendaLink: false, hasEditLink: true, shareCount: 1 }));

    fireEvent.click(openMenu('people.access Bea permission.edit').getByRole('menuitem', { name: 'people.remove' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('people.removedRejoinHint Bea'));
  });
});

describe('owner: Ablauf-Link', () => {
  it('sits between the public link and the edit link and says what it shows', async () => {
    const { api, sessionId } = setup();
    renderDialog(api, { sessionId, plan: twoDays() });
    await screen.findByRole('switch', { name: 'links.agenda.toggle' });
    expect(screen.getAllByRole('switch').map((toggle) => toggle.getAttribute('aria-label') ?? toggle.textContent)).toEqual([
      'links.public.toggle',
      'links.agenda.toggle',
      'links.edit.toggle',
    ]);
    expect(screen.getByText('links.agenda.description')).toBeInTheDocument();
    expect(screen.getByText('links.agenda.audience')).toBeInTheDocument();
    // twoDays() has no start time: the agenda then only shows order and duration.
    expect(screen.getByText('links.agenda.noStartTime')).toBeInTheDocument();
  });

  it('says nothing about a missing start time when the plan has one', async () => {
    const { api, sessionId } = setup();
    const plan = twoDays();
    renderDialog(api, { sessionId, plan: { ...plan, workshop: { ...plan.workshop, startTime: '09:00' } } });
    await screen.findByRole('switch', { name: 'links.agenda.toggle' });
    expect(screen.queryByText('links.agenda.noStartTime')).toBeNull();
  });

  it('turns it on with its own token and a preview, renews it and turns it off after asking', async () => {
    const { api, sessionId } = setup({ publicToken: 'tok-public' });
    const { props } = renderDialog(api, { sessionId, plan: twoDays() });
    const toggle = await screen.findByRole('switch', { name: 'links.agenda.toggle' });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole('link', { name: /links\.previewLabel/ })).toBeNull();

    fireEvent.click(toggle);
    const field = await screen.findByLabelText('links.agenda.label');
    const first = api.sessions.get(sessionId)!.agendaToken!;
    expect(first).not.toBe('tok-public');
    expect(field).toHaveValue(`${window.location.origin}/a/${first}`);
    expect(api.requestsTo('POST', `/sessions/${sessionId}/agenda-link`)[0].body).toEqual({ enabled: true });
    expect(api.requestsTo('POST', `/sessions/${sessionId}/public-link`)).toHaveLength(0);
    await waitFor(() =>
      expect(props.onSharingChanged).toHaveBeenLastCalledWith({ isPublic: true, hasAgendaLink: true, hasEditLink: false, shareCount: 0 }),
    );

    // „Vorschau“ opens what the audience sees, in a new tab without access to this one.
    const preview = screen.getByRole('link', { name: 'links.previewLabel links.agenda.title' });
    expect(preview).toHaveAttribute('href', `${window.location.origin}/a/${first}`);
    expect(preview).toHaveAttribute('target', '_blank');
    expect(preview.getAttribute('rel')).toContain('noopener');

    fireEvent.click(within(field.closest('div')!.parentElement!).getByRole('button', { name: 'links.regenerate' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('links.agenda.regenerateConfirm.title');
    confirm('links.agenda.regenerateConfirm.confirm');
    await waitFor(() => expect(api.sessions.get(sessionId)!.agendaToken).not.toBe(first));
    const second = api.sessions.get(sessionId)!.agendaToken!;
    await waitFor(() => expect(screen.getByLabelText('links.agenda.label')).toHaveValue(`${window.location.origin}/a/${second}`));
    expect(toast.success).toHaveBeenCalledWith('links.agenda.regenerateDone');
    expect(api.sessions.get(sessionId)!.publicToken).toBe('tok-public');

    fireEvent.click(toggle);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('links.agenda.disableConfirm.description');
    confirm('links.agenda.disableConfirm.confirm');
    await waitFor(() => expect(api.sessions.get(sessionId)!.agendaToken).toBeNull());
    expect(toggle).not.toBeChecked();
    expect(screen.queryByLabelText('links.agenda.label')).toBeNull();
    expect(screen.getByLabelText('links.public.label')).toHaveValue(`${window.location.origin}/p/tok-public`);
  });
});

describe('owner: transfer', () => {
  it('hands the session over after confirmation and then shows the shared view', async () => {
    const { api, sessionId } = setup();
    const onTransferred = vi.fn();
    const { props } = renderDialog(api, { sessionId, plan: twoDays(), onTransferred });

    fireEvent.click(await screen.findByRole('button', { name: 'transfer.start' }));
    const search = screen.getByRole('combobox', { name: 'transfer.pick' });
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: 'alex' } });
    fireEvent.click(await screen.findByRole('option', { name: /Alex/ }));
    const submit = screen.getByRole('button', { name: 'transfer.submit Alex' });
    expect(submit).toHaveFocus();

    fireEvent.click(submit);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('transfer.confirm.title Retreat Alex');
    confirm('transfer.confirm.confirm');

    expect(await screen.findByText(/shared\.ownedBy Alex/)).toHaveTextContent('shared.yourPermission.edit');
    expect(api.sessions.get(sessionId)!.ownerId).toBe(ALEX);
    expect(api.requestsTo('POST', `/sessions/${sessionId}/transfer`)[0].body).toEqual({ userId: ALEX });
    expect(onTransferred).toHaveBeenCalledWith(expect.objectContaining({ id: sessionId, permission: 'edit' }));
    expect(props.onSharingChanged).toHaveBeenLastCalledWith({ isPublic: false, hasAgendaLink: false, hasEditLink: false, shareCount: 1 });
    expect(screen.queryByRole('combobox', { name: 'people.add' })).toBeNull();
    expect(screen.getByRole('button', { name: 'shared.leave' })).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('transfer.done Alex');
  });
});

describe('shared with the caller', () => {
  it('names the owner and the own permission, without the owner controls', async () => {
    const { api, sessionId } = setup({ as: ALEX, shares: { [ALEX]: 'view' } });
    renderDialog(api, { sessionId, plan: twoDays(), permission: 'view' });

    expect(await screen.findByText(/shared\.ownedBy Olga/)).toHaveTextContent('shared.yourPermission.view');
    expect(screen.getByText('shared.ownerManages Olga')).toBeInTheDocument();
    expect(screen.getByText('shared.ownerManages Olga').closest('section')!.querySelector('[data-avatar]')).toHaveTextContent('O');
    expect(screen.getByText('description.shared')).toBeInTheDocument();
    expect(screen.queryByText('people.title')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'transfer.start' })).toBeNull();
    expect(screen.getByRole('button', { name: /snapshot\.copy/ })).toBeInTheDocument();
    expect(api.requestsTo('GET', `/sessions/${sessionId}/shares`)).toHaveLength(0);
  });

  it('uses the owner it is given instead of loading the session', async () => {
    const { api, sessionId } = setup({ as: ALEX, shares: { [ALEX]: 'edit' } });
    renderDialog(api, { sessionId, plan: twoDays(), permission: 'edit', owner: { id: OLGA, name: 'Olga' } });

    expect(screen.getByText(/shared\.ownedBy Olga/)).toHaveTextContent('shared.yourPermission.edit');
    // The session is not loaded; an editor only asks who has access (wave 6: „Bei den Mitwirkenden“).
    expect(api.requests.map((request) => `${request.method} ${request.path}`)).toEqual([`GET /sessions/${sessionId}/members`]);
  });

  it('removes the session from the own list after asking', async () => {
    const { api, sessionId } = setup({ as: ALEX, shares: { [ALEX]: 'edit' } });
    const onLeft = vi.fn();
    const { props } = renderDialog(api, { sessionId, plan: twoDays(), permission: 'edit', owner: { id: OLGA, name: 'Olga' }, onLeft });

    fireEvent.click(screen.getByRole('button', { name: 'shared.leave' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('shared.leaveConfirm.description Olga');
    confirm('shared.leaveConfirm.confirm');

    await waitFor(() => expect(onLeft).toHaveBeenCalledTimes(1));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    expect(api.sessions.get(sessionId)!.shares.has(ALEX)).toBe(false);
    expect(toast.success).toHaveBeenCalledWith('shared.left');
  });

  it('goes to the overview after leaving when the caller has no handler', async () => {
    const { api, sessionId } = setup({ as: ALEX, shares: { [ALEX]: 'view' } });
    const { router } = renderDialog(api, { sessionId, plan: twoDays(), permission: 'view', owner: { id: OLGA, name: 'Olga' } });

    fireEvent.click(screen.getByRole('button', { name: 'shared.leave' }));
    confirm('shared.leaveConfirm.confirm');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });
});

describe('snapshot link and exports', () => {
  it('copies a snapshot link that opens the shown day', async () => {
    const { api, sessionId } = setup();
    const plan = twoDays();
    renderDialog(api, { sessionId, plan, activeDayId: 'day-2', onExportJson: vi.fn(), onExportCsv: vi.fn() });
    expect(screen.getByRole('dialog')).toHaveTextContent('heading Retreat');

    fireEvent.click(screen.getByRole('button', { name: /snapshot\.copy/ }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledTimes(1));
    const url = new URL(clipboard.mock.calls[0][0] as string);
    expect(url.pathname).toBe('/snapshot');
    expect(url.searchParams.get('day')).toBe('2');
    expect(url.hash).toBe(`#data=${encodeWorkshopToUrl(plan)}`);
    expect(getWorkshopFromHash(url.hash)).toEqual(plan);
    expect(await screen.findAllByText('snapshot.copied')).not.toHaveLength(0);
  });

  it('closes before printing and exports the plan of the planner', async () => {
    vi.useFakeTimers();
    const { api, sessionId } = setup();
    const onExportJson = vi.fn();
    const onExportCsv = vi.fn();
    const print = vi.fn();
    vi.stubGlobal('print', print);
    const { props } = renderDialog(api, { sessionId, plan: twoDays(), onExportJson, onExportCsv });

    fireEvent.click(screen.getByRole('button', { name: 'export.json' }));
    fireEvent.click(screen.getByRole('button', { name: 'export.csv' }));
    expect(onExportJson).toHaveBeenCalledTimes(1);
    expect(onExportCsv).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'export.print' }));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    expect(print).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('loads the plan itself when opened without it, and offers a retry', async () => {
    const { api, sessionId } = setup();
    api.fail({ method: 'GET', path: `/sessions/${sessionId}`, status: 500 });
    renderDialog(api, { sessionId });

    expect(await screen.findByText('sessionLoadFailed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    fireEvent.click(await screen.findByRole('button', { name: /snapshot\.copy/ }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledTimes(1));
    expect(getWorkshopFromHash(new URL(clipboard.mock.calls[0][0] as string).hash)).toEqual(api.sessions.get(sessionId)!.data);
    // Printing would print the overview, not this plan.
    expect(screen.queryByRole('button', { name: 'export.print' })).toBeNull();
    expect(screen.getByRole('button', { name: 'export.json' })).toBeInTheDocument();
  });

  it('is a drawer on phones', async () => {
    device.mobile = true;
    const { api, sessionId } = setup();
    renderDialog(api, { sessionId, plan: twoDays() });
    expect(await screen.findByText('description.owner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /snapshot\.copy/ })).toBeInTheDocument();
    expect(await screen.findByRole('combobox', { name: 'people.add' })).not.toHaveFocus();
  });
});
