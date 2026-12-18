/**
 * The session overview against the fake API: listing with indicators,
 * search/filter/order, the row actions (optimistic, with rollback),
 * favourites and the archive (per person), the ways
 * to start a session, sharing, and taking over sessions earlier versions kept
 * in the browser. Texts are the real German strings, so missing keys fail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { toast } from 'sonner';
import deDashboard from '../../public/locales/de/dashboard.json';
import deCommon from '../../public/locales/de/common.json';
import deAccount from '../../public/locales/de/account.json';
import deAi from '../../public/locales/de/ai.json';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import DashboardPage from '@/pages/DashboardPage';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { KEYS } from '@/lib/workshopLocalStorage';
import { encodeWorkshopToUrl } from '@/lib/workshopUrl';
import { SORT_STORAGE_KEY } from '@/components/dashboard/useListView';
import type { WorkshopData } from '@/types/workshop';
import { createFakeApi, type FakeApi, type FakeSessionSeed } from './fake-api';
import { makeBlock, makeWorkshop } from './test-helpers';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

/** Stand-in for the share dialog (built separately): shows its props and can report changes. */
const shareDialog = vi.hoisted(() => ({ props: null as null | Record<string, unknown>, transferred: null as unknown }));
vi.mock('@/modules/planner/ShareDialog', async () => {
  const { createElement } = await import('react');
  return {
    ShareDialog: (props: {
      open: boolean;
      title: string;
      permission: string;
      onOpenChange(open: boolean): void;
      onSharingChanged?(state: { isPublic: boolean; hasEditLink: boolean; shareCount: number }): void;
      onLeft?(): void;
      onTransferred?(session: unknown): void;
    }) => {
      shareDialog.props = props;
      if (!props.open) return null;
      return createElement(
        'div',
        { role: 'dialog', 'aria-label': `Teilen: ${props.title} (${props.permission})` },
        createElement('button', { onClick: () => props.onSharingChanged?.({ isPublic: true, hasEditLink: true, shareCount: 3 }) }, 'Freigabe ändern'),
        createElement('button', { onClick: () => props.onOpenChange(false) }, 'Schließen'),
        createElement('button', { onClick: () => props.onLeft?.() }, 'Verlassen'),
        createElement('button', { onClick: () => props.onTransferred?.(shareDialog.transferred) }, 'Übertragen'),
      );
    },
  };
});

// Radix checkboxes measure themselves; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const i18n = i18next.createInstance();
void i18n.use(initReactI18next).init({
  lng: 'de',
  fallbackLng: 'de',
  defaultNS: 'common',
  resources: { de: { dashboard: deDashboard, common: deCommon, account: deAccount, ai: deAi } },
  interpolation: { escapeValue: false },
});

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

const plan = (title: string, { blocks = 1, date = null as string | null } = {}): WorkshopData =>
  makeWorkshop({
    workshop: { ...makeWorkshop().workshop, title, date },
    items: Array.from({ length: blocks }, (_, index) => makeBlock({ title: `${title} ${index + 1}`, duration: 30 })),
  });

const EMPTY_LIBRARY = { v: 1, seededLocale: 'de', blocks: [], templates: [] };

/** Alex (1) is logged in; Bea (2) and Chris (3) own or share sessions. */
const setup = (sessions: FakeSessionSeed[] = [], library: Record<string, unknown> = EMPTY_LIBRARY) => {
  const api = createFakeApi({
    users: [
      { id: 1, name: 'Alex', library },
      { id: 2, name: 'Bea' },
      { id: 3, name: 'Chris' },
    ],
    sessions,
  });
  api.loginAs(1);
  api.install();
  return api;
};

function Planner() {
  const location = useLocation();
  return <output data-testid="planner">{`${location.pathname} ${JSON.stringify(location.state)}`}</output>;
}

const renderDashboard = (api: FakeApi, entry = '/') => {
  const router = createMemoryRouter(
    [
      { path: '/', element: <DashboardPage /> },
      { path: '/s/:sessionId', element: <Planner /> },
      { path: '/settings/:tab?', element: <p>Einstellungen</p> },
    ],
    { initialEntries: [entry] },
  );
  render(
    <I18nextProvider i18n={i18n}>
      <AuthProvider initialState={api.authState()}>
        <LibraryProvider>
          <RouterProvider router={router} />
        </LibraryProvider>
      </AuthProvider>
    </I18nextProvider>,
  );
  return router;
};

const list = () => within(screen.getByRole('list', { name: 'Deine Sessions' }));
const rowTitles = () => list().getAllByRole('link').map((link) => link.textContent);
const rowOf = (title: string) => within(list().getByRole('link', { name: title }).closest('li')!);

const openMenu = (name: string) => {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });
  return within(screen.getByRole('menu'));
};
const rowAction = (title: string, action: string) =>
  fireEvent.click(openMenu(`Aktionen für „${title}“`).getByRole('menuitem', { name: action }));

beforeEach(() => {
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  shareDialog.props = null;
  shareDialog.transferred = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCsrfToken(null);
  resetPrefs();
});

describe('DashboardPage list', () => {
  it('shows own and shared sessions with permission, sharing and last change', async () => {
    const api = setup([
      { id: 'own000000001', ownerId: 1, data: plan('Klausurtagung', { blocks: 3, date: '2027-01-20' }), updatedAt: minutesAgo(5), publicToken: 'pub', shares: { 2: 'edit', 3: 'view' } },
      { id: 'shared000001', ownerId: 2, data: plan('Teamtag'), updatedAt: minutesAgo(90), updatedBy: 3, editToken: 'edit', shares: { 1: 'edit' } },
      { id: 'shared000002', ownerId: 3, data: plan('Leseprobe'), updatedAt: minutesAgo(60 * 24 * 30), shares: { 1: 'view' } },
      { id: 'foreign00001', ownerId: 2, data: plan('Geheim') },
    ]);
    renderDashboard(api);

    expect(await screen.findByRole('link', { name: 'Klausurtagung' })).toHaveAttribute('href', '/s/own000000001');
    expect(rowTitles()).toEqual(['Klausurtagung', 'Teamtag', 'Leseprobe']);
    expect(screen.queryByText('Geheim')).toBeNull();

    const own = rowOf('Klausurtagung');
    expect(own.getByText('3 Blöcke')).toBeInTheDocument();
    expect(own.getByText('1 Std. 30 Min.')).toBeInTheDocument();
    expect(own.getByText(/20\. Jan\.? 2027/)).toBeInTheDocument();
    expect(own.getByText('Geändert vor 5 Minuten von dir')).toBeInTheDocument();
    expect(own.getByText('Öffentlicher Link')).toBeInTheDocument();
    expect(own.getByText('Mit 2 Personen geteilt')).toBeInTheDocument();
    expect(own.queryByText(/^Gehört/)).toBeNull();

    const edit = rowOf('Teamtag');
    expect(edit.getByText('Kann bearbeiten')).toBeInTheDocument();
    expect(edit.getByText('Bearbeiten per Link')).toBeInTheDocument();
    expect(edit.getByText(/Gehört Bea/)).toBeInTheDocument();
    expect(edit.getByText('Geändert vor 1 Stunde von Chris')).toBeInTheDocument();
    expect(edit.queryByText(/geteilt$/)).toBeNull();

    const view = rowOf('Leseprobe');
    expect(view.getByText('Nur lesen')).toBeInTheDocument();
    expect(view.getByText(/^Geändert am \d{2}\.\d{2}\.\d{4} von Chris$/)).toBeInTheDocument();
  });

  it('shows the profile picture of the person a session belongs to, else the initials', async () => {
    const api = setup([
      { id: 'shared000001', ownerId: 2, data: plan('Teamtag'), shares: { 1: 'edit' } },
      { id: 'shared000002', ownerId: 3, data: plan('Leseprobe'), shares: { 1: 'view' } },
    ]);
    const beaPicture = api.setAvatar(2)!;
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Teamtag' });

    const withPicture = rowOf('Teamtag').getByText(/Gehört Bea/).closest('p')!;
    expect(withPicture.querySelector('img')).toHaveAttribute('src', beaPicture);
    const withoutPicture = rowOf('Leseprobe').getByText(/Gehört Chris/).closest('p')!;
    expect(withoutPicture.querySelector('img')).toBeNull();
    expect(withoutPicture.querySelector('[data-avatar="initials"]')).toHaveTextContent('C');
  });

  it('shows a skeleton while loading and a retry after a failed load', async () => {
    const api = setup([{ ownerId: 1, data: plan('Retro') }]);
    api.fail({ method: 'GET', path: '/sessions', status: 500 });
    renderDashboard(api);

    expect(screen.getByRole('status')).toHaveTextContent('Sessions werden geladen …');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Die Sessions konnten nicht geladen werden.');
    expect(alert).toHaveTextContent('Auf dem Server ist ein Fehler aufgetreten.');

    fireEvent.click(within(alert).getByRole('button', { name: 'Erneut versuchen' }));
    expect(await screen.findByRole('link', { name: 'Retro' })).toBeInTheDocument();
  });

  it('greets a person without sessions with the ways to start', async () => {
    const api = setup();
    renderDashboard(api);
    expect(await screen.findByRole('heading', { name: 'Noch keine Sessions' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Neue Session' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Aus Vorlage …' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'JSON-Datei importieren …' })).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('searches, filters and orders the list and keeps search and filter in the URL', async () => {
    const api = setup([
      { ownerId: 1, data: plan('Zukunftswerkstatt', { date: '2099-05-01' }), updatedAt: minutesAgo(1) },
      { ownerId: 1, data: plan('Auftakt', { date: '2099-01-10' }), updatedAt: minutesAgo(10) },
      { ownerId: 2, data: plan('Mitgliederversammlung'), updatedAt: minutesAgo(5), shares: { 1: 'view' } },
    ]);
    const router = renderDashboard(api);
    await screen.findByRole('link', { name: 'Auftakt' });
    expect(rowTitles()).toEqual(['Zukunftswerkstatt', 'Mitgliederversammlung', 'Auftakt']);

    const filter = screen.getByRole('group', { name: 'Anzeigen' });
    expect(within(filter).getByRole('radio', { name: 'Alle 3' })).toBeChecked();
    fireEvent.click(within(filter).getByRole('radio', { name: 'Mit mir geteilt 1' }));
    expect(rowTitles()).toEqual(['Mitgliederversammlung']);
    expect(router.state.location.search).toBe('?filter=shared');
    expect(screen.getByText('1 Session gefunden')).toBeInTheDocument();

    fireEvent.click(within(filter).getByRole('radio', { name: 'Meine 2' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Sessions durchsuchen' }), { target: { value: 'bea' } });
    expect(await screen.findByRole('heading', { name: 'Keine passenden Sessions' })).toBeInTheDocument();
    expect(screen.getByText('Für „bea“ wurde nichts gefunden.')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?filter=mine&q=bea');

    fireEvent.click(screen.getByRole('button', { name: 'Suche und Filter zurücksetzen' }));
    expect(rowTitles()).toHaveLength(3);
    expect(router.state.location.search).toBe('');

    // Search covers the owner's name.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'bea' } });
    expect(rowTitles()).toEqual(['Mitgliederversammlung']);
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    expect(rowTitles()).toHaveLength(3);

    fireEvent.click(openMenu('Sortieren nach: Zuletzt geändert').getByRole('menuitemradio', { name: 'Veranstaltungsdatum' }));
    expect(rowTitles()).toEqual(['Auftakt', 'Zukunftswerkstatt', 'Mitgliederversammlung']);
    expect(localStorage.getItem(SORT_STORAGE_KEY)).toBe('date');
    fireEvent.click(openMenu('Sortieren nach: Veranstaltungsdatum').getByRole('menuitemradio', { name: 'Titel' }));
    expect(rowTitles()).toEqual(['Auftakt', 'Mitgliederversammlung', 'Zukunftswerkstatt']);
  });

  it('opens with the search and filter of the URL and the stored order', async () => {
    localStorage.setItem(SORT_STORAGE_KEY, 'title');
    const api = setup([
      { ownerId: 1, data: plan('Beta') },
      { ownerId: 1, data: plan('Alpha') },
      { ownerId: 1, data: plan('Gamma') },
    ]);
    renderDashboard(api, '/?q=a&filter=mine');
    await screen.findByRole('link', { name: 'Alpha' });
    expect(screen.getByRole('searchbox')).toHaveValue('a');
    expect(rowTitles()).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('translates the built-in default title', async () => {
    const api = setup([{ ownerId: 1, data: plan('Neuer Workshop') }]);
    void i18n.changeLanguage('de');
    renderDashboard(api);
    expect(await screen.findByRole('link', { name: deCommon.planner.defaultWorkshopTitle })).toBeInTheDocument();
  });
});

describe('DashboardPage row actions', () => {
  it('renames optimistically and rolls back when the server refuses', async () => {
    const api = setup([{ id: 'own000000001', ownerId: 1, data: plan('Entwurf') }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Entwurf' });

    rowAction('Entwurf', 'Umbenennen …');
    const dialog = within(screen.getByRole('dialog', { name: 'Session umbenennen' }));
    const input = dialog.getByLabelText('Titel');
    expect(input).toHaveValue('Entwurf');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Umbenennen' }));
    expect(dialog.getByText('Bitte gib einen Titel ein.')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '  Strategietag  ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Umbenennen' }));
    expect(screen.getByRole('link', { name: 'Strategietag' })).toBeInTheDocument();
    await waitFor(() => expect(api.sessions.get('own000000001')!.data.workshop.title).toBe('Strategietag'));
    expect(api.requestsTo('PATCH', '/sessions/own000000001').at(-1)?.body).toEqual({ title: 'Strategietag' });

    api.fail({ method: 'PATCH', path: '/sessions/own000000001', status: 403 });
    rowAction('Strategietag', 'Umbenennen …');
    fireEvent.change(screen.getByLabelText('Titel'), { target: { value: 'Abgelehnt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Umbenennen' }));
    expect(screen.getByRole('link', { name: 'Abgelehnt' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Strategietag' })).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith('Die Session konnte nicht umbenannt werden.', {
      description: 'Dafür fehlen dir die Rechte – vielleicht wurde die Freigabe geändert.',
    });
  });

  it('offers renaming only with edit permission and leaving instead of deleting for shared sessions', async () => {
    const api = setup([{ ownerId: 2, data: plan('Nur Ansicht'), shares: { 1: 'view' } }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Nur Ansicht' });
    const menu = openMenu('Aktionen für „Nur Ansicht“');
    expect(menu.queryByRole('menuitem', { name: 'Umbenennen …' })).toBeNull();
    expect(menu.queryByRole('menuitem', { name: 'Löschen …' })).toBeNull();
    expect(menu.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();
    expect(menu.getByRole('menuitem', { name: 'Aus meiner Liste entfernen …' })).toBeInTheDocument();
  });

  it('deletes an own session after confirmation and restores it when deleting fails', async () => {
    const api = setup([
      { id: 'keep00000001', ownerId: 1, data: plan('Bleibt') },
      { id: 'gone00000001', ownerId: 1, data: plan('Weg damit'), shares: { 2: 'view' } },
    ]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Weg damit' });

    api.fail({ method: 'DELETE', path: '/sessions/gone00000001', network: 'before' });
    rowAction('Weg damit', 'Löschen …');
    const confirm = within(screen.getByRole('alertdialog'));
    expect(confirm.getByText(/auch für alle, mit denen du sie teilst/)).toBeInTheDocument();
    fireEvent.click(confirm.getByRole('button', { name: 'Löschen' }));
    expect(screen.queryByRole('link', { name: 'Weg damit' })).toBeNull();
    expect(await screen.findByRole('link', { name: 'Weg damit' })).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith('Die Session konnte nicht gelöscht werden.', expect.anything());
    expect(api.sessions.has('gone00000001')).toBe(true);

    rowAction('Weg damit', 'Löschen …');
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(api.sessions.has('gone00000001')).toBe(false));
    expect(screen.queryByRole('link', { name: 'Weg damit' })).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('„Weg damit“ gelöscht');
    expect(rowTitles()).toEqual(['Bleibt']);
  });

  it('removes a shared session from the list without deleting it', async () => {
    const api = setup([{ id: 'shared000001', ownerId: 2, data: plan('Teamtag'), shares: { 1: 'edit' } }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Teamtag' });

    rowAction('Teamtag', 'Aus meiner Liste entfernen …');
    const confirm = within(screen.getByRole('alertdialog', { name: 'Aus deiner Liste entfernen?' }));
    expect(confirm.getByText(/bis Bea sie wieder mit dir teilt/)).toBeInTheDocument();
    fireEvent.click(confirm.getByRole('button', { name: 'Entfernen' }));

    expect(await screen.findByRole('heading', { name: 'Noch keine Sessions' })).toBeInTheDocument();
    await waitFor(() => expect(api.sessions.get('shared000001')!.shares.has(1)).toBe(false));
    expect(api.sessions.has('shared000001')).toBe(true);
    expect(api.requestsTo('DELETE', '/sessions/shared000001/shares/me')).toHaveLength(1);
  });

  it('treats a session that is already gone as removed', async () => {
    const api = setup([{ id: 'gone00000001', ownerId: 1, data: plan('Schon weg') }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Schon weg' });
    api.sessions.delete('gone00000001');
    rowAction('Schon weg', 'Löschen …');
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('„Schon weg“ gelöscht'));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('duplicates a session as own copy at the top of the list', async () => {
    const api = setup([
      // Older than the fake server's clock, so the copy is the most recent change.
      { id: 'shared000001', ownerId: 2, data: plan('Vorlage Bea', { blocks: 2 }), updatedAt: '2026-12-01T09:00:00Z', shares: { 1: 'view' } },
      { ownerId: 1, data: plan('Eigene'), updatedAt: '2026-12-01T10:00:00Z' },
    ]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Vorlage Bea' });

    rowAction('Vorlage Bea', 'Duplizieren');
    expect(await screen.findByRole('link', { name: 'Vorlage Bea (Kopie)' })).toBeInTheDocument();
    expect(rowTitles()[0]).toBe('Vorlage Bea (Kopie)');
    expect(api.requestsTo('POST', '/sessions/shared000001/duplicate').at(-1)?.body).toEqual({ title: 'Vorlage Bea (Kopie)' });
    const copy = [...api.sessions.values()].find((session) => session.data.workshop.title === 'Vorlage Bea (Kopie)')!;
    expect(copy.ownerId).toBe(1);
    expect(copy.data.items).toHaveLength(2);
    expect(toast.success).toHaveBeenCalledWith('„Vorlage Bea (Kopie)“ angelegt', expect.objectContaining({ action: expect.anything() }));
  });

  it('reports the session limit when duplicating', async () => {
    const api = setup([{ ownerId: 1, data: plan('Voll') }]);
    api.fail({ method: 'POST', path: /\/duplicate$/, status: 422 });
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Voll' });
    rowAction('Voll', 'Duplizieren');
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Die Session konnte nicht dupliziert werden.', {
        description: 'Du hast die Höchstzahl an Sessions erreicht. Lösche Sessions, die du nicht mehr brauchst.',
      }),
    );
    expect(rowTitles()).toEqual(['Voll']);
  });

  it('opens the share dialog for an entry and follows its sharing changes', async () => {
    const api = setup([{ id: 'own000000001', ownerId: 1, data: plan('Klausur') }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Klausur' });

    rowAction('Klausur', 'Teilen …');
    const dialog = await screen.findByRole('dialog', { name: 'Teilen: Klausur (owner)' });
    expect(shareDialog.props).toMatchObject({ sessionId: 'own000000001', open: true });
    expect(shareDialog.props).not.toHaveProperty('plan');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Freigabe ändern' }));
    expect(rowOf('Klausur').getByText('Öffentlicher Link')).toBeInTheDocument();
    expect(rowOf('Klausur').getByText('Mit 3 Personen geteilt')).toBeInTheDocument();

    const listCalls = api.requestsTo('GET', '/sessions').length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Schließen' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Closing reloads the list (e.g. after an ownership transfer); the server state wins.
    await waitFor(() => expect(api.requestsTo('GET', '/sessions').length).toBe(listCalls + 1));
    await waitFor(() => expect(rowOf('Klausur').queryByText('Öffentlicher Link')).toBeNull());
  });

  it('drops an entry left in the share dialog at once', async () => {
    const api = setup([
      { id: 'shared000001', ownerId: 2, data: plan('Teamtag'), shares: { 1: 'view' } },
      { id: 'own000000001', ownerId: 1, data: plan('Klausur') },
    ]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Teamtag' });

    rowAction('Teamtag', 'Teilen …');
    const dialog = await screen.findByRole('dialog', { name: 'Teilen: Teamtag (view)' });
    expect(shareDialog.props).toMatchObject({ owner: { id: 2, name: 'Bea' } });
    // The dialog itself sends the request; the overview only follows.
    api.sessions.get('shared000001')!.shares.delete(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Verlassen' }));
    expect(rowTitles()).toEqual(['Klausur']);
  });

  it('shows a handed-over session as shared with edit permission', async () => {
    const api = setup([{ id: 'own000000001', ownerId: 1, data: plan('Klausur') }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Klausur' });

    rowAction('Klausur', 'Teilen …');
    const dialog = await screen.findByRole('dialog', { name: 'Teilen: Klausur (owner)' });
    shareDialog.transferred = { ...api.sessionDetail('own000000001', 1), permission: 'edit', owner: { id: 2, name: 'Bea' } };
    fireEvent.click(within(dialog).getByRole('button', { name: 'Übertragen' }));
    expect(rowOf('Klausur').getByText('Kann bearbeiten')).toBeInTheDocument();
    expect(rowOf('Klausur').getByText(/Gehört Bea/)).toBeInTheDocument();
  });
});

describe('DashboardPage favourites and archive', () => {
  const rowIn = (title: string) => within(screen.getByRole('link', { name: title }).closest('li')!);
  const titlesIn = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('link').map((link) => link.textContent);
  const star = (title: string) => screen.getByRole('button', { name: `„${title}“ als Favorit` });
  const filterChip = (name: string | RegExp) => within(screen.getByRole('group', { name: 'Anzeigen' })).getByRole('radio', { name });
  const marksOf = (api: FakeApi, id: string, userId = 1) => api.sessions.get(id)!.prefs.get(userId) ?? null;
  const lastToast = () => vi.mocked(toast.success).mock.calls.at(-1) as unknown as [string, { action: { label: string; onClick(): void } }];

  it('pins a starred session under „Favoriten“, keeps it after a reload and changes nothing for others', async () => {
    const api = setup([
      { id: 'aaaaaaaaaaa1', ownerId: 1, data: plan('Auftakt'), updatedAt: minutesAgo(1) },
      { id: 'bbbbbbbbbbb1', ownerId: 1, data: plan('Bilanz'), updatedAt: minutesAgo(2) },
      { id: 'ccccccccccc1', ownerId: 2, data: plan('Chronik'), updatedAt: minutesAgo(3), shares: { 1: 'view', 3: 'edit' } },
    ]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Chronik' });
    expect(screen.queryByRole('heading', { name: 'Favoriten' })).toBeNull();
    expect(star('Chronik')).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(star('Chronik'));
    // At once, before the server answered.
    expect(star('Chronik')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Favoriten' })).toBeInTheDocument();
    expect(titlesIn('Favoriten')).toEqual(['Chronik']);
    expect(titlesIn('Weitere Sessions')).toEqual(['Auftakt', 'Bilanz']);
    await waitFor(() => expect(marksOf(api, 'ccccccccccc1')?.favoriteAt).toEqual(expect.any(String)));
    expect(api.requestsTo('PATCH', '/sessions/ccccccccccc1/prefs').map((request) => request.body)).toEqual([{ favorite: true }]);
    // Per person: Chris (3) is not affected, and the session itself did not change.
    expect(marksOf(api, 'ccccccccccc1', 3)).toBeNull();
    expect(api.sessions.get('ccccccccccc1')!.version).toBe(1);
    expect(toast.success).not.toHaveBeenCalled();

    cleanup();
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Chronik' });
    expect(titlesIn('Favoriten')).toEqual(['Chronik']);
    expect(star('Chronik')).toHaveAttribute('aria-pressed', 'true');

    // The menu offers the same, and removing the last favourite ends the sections.
    fireEvent.click(openMenu('Aktionen für „Chronik“').getByRole('menuitem', { name: 'Aus Favoriten entfernen' }));
    expect(screen.queryByRole('heading', { name: 'Favoriten' })).toBeNull();
    expect(rowTitles()).toEqual(['Auftakt', 'Bilanz', 'Chronik']);
    await waitFor(() => expect(marksOf(api, 'ccccccccccc1')).toBeNull());
  });

  it('keeps the focus on the star when the row moves between the lists, and says what changed', async () => {
    const api = setup([
      { id: 'aaaaaaaaaaa1', ownerId: 1, data: plan('Auftakt'), updatedAt: minutesAgo(1) },
      { id: 'bbbbbbbbbbb1', ownerId: 1, data: plan('Bilanz'), updatedAt: minutesAgo(2) },
    ]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Bilanz' });
    const before = star('Bilanz');
    before.focus();
    fireEvent.click(before);
    // The row now lives in „Favoriten“ (a new element); the focus follows it.
    await waitFor(() => expect(document.activeElement).toBe(star('Bilanz')));
    expect(star('Bilanz')).not.toBe(before);
    expect(document.querySelector('[data-favorite-announcement]')).toHaveTextContent('„Bilanz“ ist jetzt ein Favorit.');

    star('Bilanz').focus();
    fireEvent.click(star('Bilanz'));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Favoriten' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(star('Bilanz')));
    expect(document.querySelector('[data-favorite-announcement]')).toHaveTextContent('„Bilanz“ ist kein Favorit mehr.');
  });

  it('rolls the star back with an error toast when saving fails', async () => {
    const api = setup([{ id: 'aaaaaaaaaaa1', ownerId: 1, data: plan('Auftakt') }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Auftakt' });
    api.fail({ method: 'PATCH', path: '/sessions/aaaaaaaaaaa1/prefs', status: 500 });

    fireEvent.click(star('Auftakt'));
    expect(star('Auftakt')).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(star('Auftakt')).toHaveAttribute('aria-pressed', 'false'));
    expect(toast.error).toHaveBeenCalledWith('Der Favorit konnte nicht gespeichert werden.', {
      description: 'Auf dem Server ist ein Fehler aufgetreten. Bitte versuche es später noch einmal.',
    });
    expect(marksOf(api, 'aaaaaaaaaaa1')).toBeNull();
  });

  it('drops a session that is gone when marking it', async () => {
    const api = setup([
      { id: 'aaaaaaaaaaa1', ownerId: 2, data: plan('Weg'), shares: { 1: 'view' } },
      { id: 'bbbbbbbbbbb1', ownerId: 1, data: plan('Bleibt') },
    ]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Weg' });
    api.sessions.get('aaaaaaaaaaa1')!.shares.delete(1);

    fireEvent.click(star('Weg'));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Weg' })).toBeNull());
    expect(rowTitles()).toEqual(['Bleibt']);
    expect(toast.error).toHaveBeenCalledWith('Der Favorit konnte nicht gespeichert werden.', { description: 'Diese Session gibt es nicht mehr.' });
  });

  it('keeps the star when a list load that started earlier answers later', async () => {
    const api = setup([
      { id: 'aaaaaaaaaaa1', ownerId: 1, data: plan('Auftakt'), updatedAt: minutesAgo(1) },
      { id: 'bbbbbbbbbbb1', ownerId: 1, data: plan('Bilanz'), updatedAt: minutesAgo(2) },
    ]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Bilanz' });

    // Closing the share dialog reloads the list; this load answers late with the old marks.
    rowAction('Auftakt', 'Teilen …');
    const dialog = await screen.findByRole('dialog', { name: 'Teilen: Auftakt (owner)' });
    api.fail({ method: 'GET', path: '/sessions', delayMs: 60 });
    const loads = api.requestsTo('GET', '/sessions').length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(api.requestsTo('GET', '/sessions')).toHaveLength(loads + 1));

    fireEvent.click(star('Bilanz'));
    await waitFor(() => expect(marksOf(api, 'bbbbbbbbbbb1')?.favoriteAt).toEqual(expect.any(String)));
    await act(() => new Promise((resolve) => setTimeout(resolve, 120)));
    expect(star('Bilanz')).toHaveAttribute('aria-pressed', 'true');
    expect(titlesIn('Favoriten')).toEqual(['Bilanz']);
  });

  it('ends a quick double click in the state of the last click, on the screen and on the server', async () => {
    const api = setup([{ id: 'aaaaaaaaaaa1', ownerId: 1, data: plan('Auftakt') }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Auftakt' });
    api.fail({ method: 'PATCH', path: '/sessions/aaaaaaaaaaa1/prefs', delayMs: 30 });

    fireEvent.click(star('Auftakt'));
    fireEvent.click(star('Auftakt'));
    expect(star('Auftakt')).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(api.requestsTo('PATCH', '/sessions/aaaaaaaaaaa1/prefs')).toHaveLength(2));
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(api.requestsTo('PATCH', '/sessions/aaaaaaaaaaa1/prefs').map((request) => request.body)).toEqual([
      { favorite: true },
      { favorite: false },
    ]);
    expect(marksOf(api, 'aaaaaaaaaaa1')).toBeNull();
    expect(star('Auftakt')).toHaveAttribute('aria-pressed', 'false');
  });

  it('archives from the menu with undo, then lists and restores it in the archive', async () => {
    const api = setup([
      { id: 'aaaaaaaaaaa1', ownerId: 1, data: plan('Auftakt'), updatedAt: minutesAgo(1) },
      { id: 'bbbbbbbbbbb1', ownerId: 1, data: plan('Bilanz'), updatedAt: minutesAgo(2), prefs: { 1: { favoriteAt: minutesAgo(10) } } },
    ]);
    const router = renderDashboard(api);
    await screen.findByRole('link', { name: 'Bilanz' });
    expect(screen.queryByRole('radio', { name: /Archiv/ })).toBeNull();

    rowAction('Bilanz', 'Archivieren');
    expect(screen.queryByRole('link', { name: 'Bilanz' })).toBeNull();
    expect(filterChip('Archiv 1')).toBeInTheDocument();
    expect(filterChip('Alle 1')).toBeChecked();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('„Bilanz“ archiviert', expect.anything()));
    expect(marksOf(api, 'bbbbbbbbbbb1')).toMatchObject({ favoriteAt: expect.any(String), archivedAt: expect.any(String) });
    expect(api.sessions.get('bbbbbbbbbbb1')!.version).toBe(1);

    // „Rückgängig“ brings it back – still a favourite.
    const [, undo] = lastToast();
    expect(undo.action.label).toBe('Rückgängig');
    act(() => undo.action.onClick());
    expect(await screen.findByRole('link', { name: 'Bilanz' })).toBeInTheDocument();
    expect(titlesIn('Favoriten')).toEqual(['Bilanz']);
    await waitFor(() => expect(marksOf(api, 'bbbbbbbbbbb1')?.archivedAt).toBeNull());
    expect(screen.queryByRole('radio', { name: /Archiv/ })).toBeNull();

    rowAction('Bilanz', 'Archivieren');
    await waitFor(() => expect(marksOf(api, 'bbbbbbbbbbb1')?.archivedAt).toEqual(expect.any(String)));
    fireEvent.click(filterChip('Archiv 1'));
    expect(router.state.location.search).toBe('?filter=archived');
    expect(screen.getByText(/Das Archiv gilt nur für dich/)).toBeInTheDocument();
    expect(rowTitles()).toEqual(['Bilanz']);
    // Not pinned in the archive, no star there: a restore button instead.
    expect(screen.queryByRole('heading', { name: 'Favoriten' })).toBeNull();
    expect(screen.queryByRole('button', { name: '„Bilanz“ als Favorit' })).toBeNull();
    // The fake server's clock decides the phrase („gerade eben“, „vorgestern“, …).
    expect(rowOf('Bilanz').getByText(/^Archiviert \S/)).toBeInTheDocument();
    expect(openMenu('Aktionen für „Bilanz“').queryByRole('menuitem', { name: /Favorit/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: '„Bilanz“ aus dem Archiv holen' }));
    expect(await screen.findByRole('heading', { name: 'Keine archivierten Sessions' })).toBeInTheDocument();
    // The chip stays while the archive is shown.
    expect(filterChip('Archiv 0')).toBeChecked();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('„Bilanz“ ist wieder in deiner Übersicht', expect.anything()));
    expect(lastToast()[1].action.label).toBe('Öffnen');
    await waitFor(() => expect(marksOf(api, 'bbbbbbbbbbb1')?.archivedAt).toBeNull());

    fireEvent.click(filterChip('Alle 2'));
    expect(titlesIn('Favoriten')).toEqual(['Bilanz']);
  });

  it('rolls an archived session back into the list when archiving fails', async () => {
    const api = setup([{ id: 'aaaaaaaaaaa1', ownerId: 1, data: plan('Auftakt') }, { ownerId: 1, data: plan('Bilanz') }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Auftakt' });
    api.fail({ method: 'PATCH', path: '/sessions/aaaaaaaaaaa1/prefs', status: 0, network: 'before' });

    rowAction('Auftakt', 'Archivieren');
    expect(screen.queryByRole('link', { name: 'Auftakt' })).toBeNull();
    expect(await screen.findByRole('link', { name: 'Auftakt' })).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith('Die Session konnte nicht archiviert werden.', expect.anything());
    expect(screen.queryByRole('radio', { name: /Archiv/ })).toBeNull();
  });

  it('offers favourite, archive and remove-from-list for a shared session', async () => {
    const api = setup([{ ownerId: 2, data: plan('Teamtag'), shares: { 1: 'edit' } }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Teamtag' });
    const menu = openMenu('Aktionen für „Teamtag“');
    expect(menu.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Umbenennen …',
      'Duplizieren',
      'Teilen …',
      'Als Favorit markieren',
      'Archivieren',
      'Aus meiner Liste entfernen …',
    ]);
  });

  it('says when everything is archived and points to archived matches while searching', async () => {
    const api = setup([
      { id: 'aaaaaaaaaaa1', ownerId: 1, data: plan('Klausur alt'), prefs: { 1: { archivedAt: minutesAgo(60) } } },
      { id: 'bbbbbbbbbbb1', ownerId: 2, data: plan('Teamtag'), shares: { 1: 'view' }, prefs: { 1: { archivedAt: minutesAgo(30) } } },
    ]);
    const router = renderDashboard(api);
    expect(await screen.findByRole('heading', { name: 'Alle Sessions sind archiviert' })).toBeInTheDocument();
    expect(filterChip('Archiv 2')).toBeInTheDocument();
    // „Neue Session“ in the header and in the empty state.
    expect(screen.getAllByRole('button', { name: 'Neue Session' })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Archiv anzeigen' }));
    expect(router.state.location.search).toBe('?filter=archived');
    expect(rowTitles()).toEqual(['Teamtag', 'Klausur alt']);

    // Restore one; outside the archive a search also counts archived matches.
    fireEvent.click(screen.getByRole('button', { name: '„Teamtag“ aus dem Archiv holen' }));
    await waitFor(() => expect(marksOf(api, 'bbbbbbbbbbb1')).toBeNull());
    fireEvent.click(filterChip('Alle 1'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'klausur' } });
    expect(await screen.findByRole('heading', { name: 'Keine passenden Sessions' })).toBeInTheDocument();
    expect(screen.getByText('1 passende Session im Archiv')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    fireEvent.click(rowOf('Teamtag').getByRole('button', { name: '„Teamtag“ als Favorit' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'a' } });
    // A match outside the archive: the list, and the hint below it.
    expect(rowTitles()).toEqual(['Teamtag']);
    expect(screen.getByText('1 passende Session im Archiv')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Im Archiv anzeigen' }));
    expect(router.state.location.search).toBe('?q=a&filter=archived');
    expect(rowTitles()).toEqual(['Klausur alt']);
  });

  it('moves the focus to the next row after archiving, else to the previous one, else to the heading', async () => {
    const api = setup([
      { ownerId: 1, data: plan('Auftakt'), updatedAt: minutesAgo(1) },
      { ownerId: 1, data: plan('Bilanz'), updatedAt: minutesAgo(2) },
      { ownerId: 1, data: plan('Chronik'), updatedAt: minutesAgo(3) },
    ]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Chronik' });

    rowAction('Bilanz', 'Archivieren');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Aktionen für „Chronik“' })).toHaveFocus());
    rowAction('Chronik', 'Archivieren');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Aktionen für „Auftakt“' })).toHaveFocus());
    rowAction('Auftakt', 'Archivieren');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sessions', level: 1 })).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'Alle Sessions sind archiviert' })).toBeInTheDocument();
  });

  it('shows the Ablauf-Link indicator and warns about it when deleting', async () => {
    const api = setup([{ id: 'own000000001', ownerId: 1, data: plan('Parteitag'), agendaToken: 'agenda-token-1' }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Parteitag' });
    expect(rowOf('Parteitag').getByText('Ablauf-Link')).toBeInTheDocument();
    expect(rowOf('Parteitag').queryByText('Öffentlicher Link')).toBeNull();
    rowAction('Parteitag', 'Löschen …');
    expect(within(screen.getByRole('alertdialog')).getByText(/auch für alle, mit denen du sie teilst/)).toBeInTheDocument();
  });
});

describe('DashboardPage new sessions', () => {
  it('creates an empty session and opens it with the first block', async () => {
    const api = setup([{ ownerId: 1, data: plan('Alt') }]);
    const router = renderDashboard(api);
    await screen.findByRole('link', { name: 'Alt' });

    fireEvent.click(screen.getByRole('button', { name: 'Neue Session' }));
    const planner = await screen.findByTestId('planner');
    const created = [...api.sessions.values()].find((session) => session.data.workshop.title !== 'Alt')!;
    expect(planner).toHaveTextContent(`/s/${created.id} {"startPlan":true}`);
    expect(created.ownerId).toBe(1);
    expect(created.data.items).toEqual([]);
    expect(created.data.blockTypes.length).toBeGreaterThan(0);
    // Wave 6: a new session starts with „Notizen“ and the own text field „Regie“, side by side.
    expect(created.data.fields).toEqual([{ id: 'text-field', name: 'Regie', type: 'longtext', width: 'half' }]);
    expect(created.data.builtinFields).toEqual({ notes: { width: 'half' } });
    expect(api.requestsTo('POST', '/sessions').at(-1)?.body).toMatchObject({ stats: { itemCount: 0, totalDuration: 0, dayCount: null } });
    expect(router.state.location.pathname).toBe(`/s/${created.id}`);
  });

  it('stays on the overview with an error toast when creating fails', async () => {
    const api = setup();
    api.fail({ method: 'POST', path: '/sessions', status: 0, network: 'before' });
    renderDashboard(api);
    await screen.findByRole('heading', { name: 'Noch keine Sessions' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Neue Session' })[0]);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Die Session konnte nicht angelegt werden.', expect.anything()));
    expect(screen.queryByTestId('planner')).toBeNull();
  });

  it('creates a session from a library template', async () => {
    const template = { id: 'tpl1', name: 'Retro-Vorlage', createdAt: '2026-12-01T10:00:00Z', data: plan('Retrospektive', { blocks: 4 }) };
    const api = setup([{ ownerId: 1, data: plan('Alt') }], { ...EMPTY_LIBRARY, templates: [template] });
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Alt' });

    fireEvent.click(openMenu('Weitere Möglichkeiten, eine Session anzulegen').getByRole('menuitem', { name: 'Aus Vorlage …' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Session aus Vorlage' }));
    const option = await dialog.findByRole('button', { name: /Retro-Vorlage/ });
    expect(option).toHaveTextContent('4 Blöcke · 2 Std.');
    fireEvent.click(option);

    expect(await screen.findByTestId('planner')).toHaveTextContent('/s/');
    const created = [...api.sessions.values()].find((session) => session.data.workshop.title === 'Retrospektive')!;
    expect(created.data.items).toHaveLength(4);
  });

  it('explains an empty template library', async () => {
    const api = setup([{ ownerId: 1, data: plan('Alt') }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Alt' });
    fireEvent.click(openMenu('Weitere Möglichkeiten, eine Session anzulegen').getByRole('menuitem', { name: 'Aus Vorlage …' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Session aus Vorlage' }));
    expect(await dialog.findByText(/enthält noch keine Vorlagen/)).toBeInTheDocument();
    expect(dialog.getByRole('link', { name: 'Bibliothek verwalten' })).toHaveAttribute('href', '/settings/library');
  });

  const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const jsonFile = (content: unknown, name = 'plan.json') =>
    new File([typeof content === 'string' ? content : JSON.stringify(content)], name, { type: 'application/json' });

  it('imports a picked JSON file as a new session', async () => {
    const api = setup();
    renderDashboard(api);
    await screen.findByRole('heading', { name: 'Noch keine Sessions' });

    fireEvent.change(fileInput(), { target: { files: [jsonFile('kein json', 'kaputt.json')] } });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('„kaputt.json“ ist keine gültige Sessionplan-JSON-Datei.'));
    expect(api.sessions.size).toBe(0);

    fireEvent.change(fileInput(), { target: { files: [jsonFile(plan('Importiert', { blocks: 2 }))] } });
    expect(await screen.findByTestId('planner')).toHaveTextContent('/s/');
    const [created] = [...api.sessions.values()];
    expect(created.data.workshop.title).toBe('Importiert');
    // An import keeps its own fields: no default fields of a new session.
    expect(created.data).not.toHaveProperty('fields');
    expect(created.data).not.toHaveProperty('builtinFields');
    expect(toast.success).toHaveBeenCalledWith('Session importiert');
    // For the activity log: „Session aus einer Datei angelegt“.
    expect(api.requestsTo('POST', '/sessions').at(-1)!.body).toMatchObject({ origin: 'import' });
    expect(created.activity[0].changes).toEqual([{ type: 'session.imported' }]);
  });

  it('imports a JSON file dropped onto the page', async () => {
    const api = setup([{ ownerId: 1, data: plan('Alt') }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Alt' });

    const file = jsonFile(plan('Abgelegt'));
    const drag = { types: ['Files'], items: [{ kind: 'file', type: file.type }], files: [file] };
    const fire = (type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: drag });
      act(() => {
        document.body.dispatchEvent(event);
      });
    };
    fire('dragenter');
    expect(screen.getByText('JSON-Datei loslassen, um sie als neue Session zu importieren')).toBeInTheDocument();
    fire('drop');

    expect(await screen.findByTestId('planner')).toHaveTextContent('/s/');
    expect([...api.sessions.values()].some((session) => session.data.workshop.title === 'Abgelegt')).toBe(true);
  });

  it('explains how to connect an AI assistant (MCP) instead of importing pasted JSON', async () => {
    const api = setup([{ ownerId: 1, data: plan('Alt') }]);
    api.mcpEnabled = true;
    api.mcpServerUrl = 'https://plan.example.org/api/mcp';
    const router = renderDashboard(api);
    await screen.findByRole('link', { name: 'Alt' });

    fireEvent.click(openMenu('Weitere Möglichkeiten, eine Session anzulegen').getByRole('menuitem', { name: 'Mit KI erstellen …' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Mit KI verbinden (MCP)' }));
    expect(await dialog.findByLabelText('Server-Adresse (MCP)')).toHaveValue('https://plan.example.org/api/mcp');
    expect(dialog.getByText(/Vorstandsklausur/)).toBeInTheDocument();
    expect(dialog.getByRole('tab', { name: 'Claude' })).toHaveAttribute('aria-selected', 'true');
    expect(dialog.queryByLabelText(/JSON/)).toBeNull();

    fireEvent.click(dialog.getByRole('link', { name: 'Verbindungen & Tokens verwalten' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/ai'));
    expect(api.sessions.size).toBe(1);
  });

  it('offers no AI connection while MCP is off on the server', async () => {
    const api = setup([{ ownerId: 1, data: plan('Alt') }]);
    renderDashboard(api);
    await screen.findByRole('link', { name: 'Alt' });

    const menu = openMenu('Weitere Möglichkeiten, eine Session anzulegen');
    expect(menu.getByRole('menuitem', { name: 'JSON-Datei importieren …' })).toBeInTheDocument();
    expect(menu.queryByRole('menuitem', { name: 'Mit KI erstellen …' })).toBeNull();
  });
});

describe('DashboardPage sessions of earlier versions', () => {
  const storeLegacy = () => {
    localStorage.setItem(
      KEYS.sessions,
      JSON.stringify([
        { id: 'l1', type: 'local', title: 'Alt 1', updatedAt: Date.UTC(2026, 5, 1), urlHash: encodeWorkshopToUrl(plan('Sommerfest', { blocks: 2 })) },
        { id: 'l2', type: 'local', title: 'Alt 2', updatedAt: Date.UTC(2026, 6, 1), urlHash: encodeWorkshopToUrl(plan('Herbstklausur')) },
        { id: 'd1', type: 'dynamic', title: 'Server', updatedAt: Date.UTC(2026, 7, 1), serverKey: 'abcdef123456' },
      ]),
    );
  };

  it('takes over the chosen sessions and keeps the others on the device', async () => {
    storeLegacy();
    const api = setup();
    renderDashboard(api);

    const banner = within(await screen.findByRole('region', { name: 'Sessions aus der früheren Version' }));
    expect(banner.getByText(/sind noch 2 Sessions gespeichert/)).toBeInTheDocument();
    fireEvent.click(banner.getByRole('button', { name: 'Auswählen und übernehmen' }));

    const dialog = within(screen.getByRole('dialog', { name: 'Sessions übernehmen' }));
    expect(dialog.getByText('2 von 2 ausgewählt')).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('checkbox', { name: /Sommerfest/ }));
    expect(dialog.getByText('1 von 2 ausgewählt')).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: '1 Session übernehmen' }));

    expect(await screen.findByRole('link', { name: 'Herbstklausur' })).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('1 Session übernommen');
    expect([...api.sessions.values()].map((session) => session.data.workshop.title)).toEqual(['Herbstklausur']);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/ist noch 1 Session gespeichert/)).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(KEYS.sessions)!).map((entry: { id: string }) => entry.id)).toEqual(['l1']);
  });

  it('keeps failed sessions on the device and says why', async () => {
    storeLegacy();
    const api = setup();
    api.fail({ method: 'POST', path: '/sessions', status: 413 });
    renderDashboard(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Auswählen und übernehmen' }));
    fireEvent.click(screen.getByRole('button', { name: '2 Sessions übernehmen' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('1 Session konnte nicht übernommen werden.', { description: 'Der Plan ist zu groß.' }),
    );
    expect(toast.success).toHaveBeenCalledWith('1 Session übernommen');
    const dialog = within(screen.getByRole('dialog', { name: 'Sessions übernehmen' }));
    expect(dialog.getAllByRole('checkbox')).toHaveLength(1);
    expect(localStorage.getItem(KEYS.sessions)).not.toBeNull();
  });

  it('discards the sessions after a confirmation', async () => {
    storeLegacy();
    const api = setup();
    renderDashboard(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Verwerfen' }));
    const confirm = within(screen.getByRole('alertdialog', { name: 'Sessions aus diesem Browser löschen?' }));
    fireEvent.click(confirm.getByRole('button', { name: 'Löschen' }));
    expect(screen.queryByRole('region', { name: 'Sessions aus der früheren Version' })).toBeNull();
    expect(localStorage.getItem(KEYS.sessions)).toBeNull();
    expect(api.sessions.size).toBe(0);
  });

  it('shows nothing when the browser holds no readable plan', async () => {
    localStorage.setItem(KEYS.sessions, JSON.stringify([{ id: 'd1', type: 'dynamic', serverKey: 'abc' }]));
    const api = setup();
    renderDashboard(api);
    await screen.findByRole('heading', { name: 'Noch keine Sessions' });
    expect(screen.queryByRole('region', { name: 'Sessions aus der früheren Version' })).toBeNull();
  });
});
