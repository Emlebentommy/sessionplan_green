/**
 * „Verlauf und Versionen“ in the real planner against the fake API, with the
 * real German texts: who gets the entry points (header button, Einstellungen,
 * Shift+V), the sheet and its tabs (keyboard), the activity log (days,
 * names, merged entries, „Im Plan zeigen“, a version line, paging), capturing,
 * the version rows (kinds, rights, current state), the restore dialog with its
 * summary and notes, and the toast with „Rückgängig“.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import type { WorkshopData } from '@/types/workshop';
import { createHistoryI18n } from './historyI18n';
import { openMoreMenu } from './planner-tools';
import { clearAllStorage, makeBlock, makeGroup, makeWorkshop } from './test-helpers';
import { GUEST_ID, OWNER_ID, serveSession, stopServing, type ServeSessionOptions, type ServedSession } from './planner-session';

const i18n = createHistoryI18n('de', true);

const Where = () => {
  const location = useLocation();
  return <output data-testid="where">{location.pathname}</output>;
};

const renderPlanner = (served: ServedSession) =>
  render(
    <I18nextProvider i18n={i18n}>
      <AuthProvider initialState={served.api.authState()}>
        <MemoryRouter initialEntries={[`/s/${served.sessionId}`]}>
          <Toaster />
          <Routes>
            <Route path="/s/:sessionId" element={<><WorkshopPlanner source={served.source} /><Where /></>} />
            <Route path="/s/:sessionId/versions/:versionId" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </I18nextProvider>,
  );

const plan = (): WorkshopData => makeWorkshop({
  workshop: { ...makeWorkshop().workshop, title: 'Parteitag' },
  items: [
    makeBlock({ id: 'b1', title: 'Begrüßung', duration: 15 }),
    makeGroup([makeBlock({ id: 'b2', title: 'Antrag A1', duration: 10 })], { id: 'g1', title: 'Anträge' }),
  ],
});

let served: ServedSession;
const open = async (options?: ServeSessionOptions, data: WorkshopData = plan(), setup?: (served: ServedSession) => void) => {
  served = serveSession(data, options);
  setup?.(served);
  renderPlanner(served);
  // Viewers see titles as text, editors as inputs.
  if (options?.as === 'view') await screen.findByText('Begrüßung');
  else await screen.findByDisplayValue('Begrüßung');
  return served;
};
/** The header's „…“ (it holds „Verlauf und Versionen“ for editors). */
const moreButton = () => screen.getByRole('button', { name: 'Weitere Aktionen' });
/** „Verlauf und Versionen“ in the open „…“, or null. */
const historyItem = () => {
  const menu = openMoreMenu('Weitere Aktionen');
  const item = within(menu).queryByRole('menuitem', { name: /^Verlauf und Versionen/ });
  if (!item) fireEvent.keyDown(menu, { key: 'Escape' });
  return item;
};
const openSheet = async () => {
  // A real click focuses the trigger first (jsdom's does not).
  moreButton().focus();
  const item = historyItem()!;
  fireEvent.click(item);
  return screen.findByRole('dialog', { name: 'Verlauf' });
};
const versionsTab = () => screen.getByRole('tab', { name: 'Versionen' });

beforeEach(() => {
  clearAllStorage();
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  stopServing();
});

describe('who gets „Verlauf und Versionen“', () => {
  it('the owner and editors get it first in „…“ (no button of its own); viewers do not', async () => {
    await open();
    const item = historyItem();
    expect(item).toHaveAttribute('data-history-trigger');
    expect(item?.parentElement?.querySelector('[role="menuitem"]')).toBe(item);
    fireEvent.keyDown(item!, { key: 'Escape' });
    stopServing();
    await open({ as: 'edit' });
    expect(historyItem()).toBeInTheDocument();
    stopServing();
    await open({ as: 'view' });
    expect(historyItem()).toBeNull();
    // A viewer's API answers 403 anyway.
    const response = await fetch(`/api/sessions/${served.sessionId}/activity`, { headers: { 'X-Requested-With': 'sessionplan' } });
    expect(response.status).toBe(403);
  });

  it('not on a server without the feature', async () => {
    served = serveSession(plan());
    served.api.historyEnabled = false;
    renderPlanner(served);
    await screen.findByDisplayValue('Begrüßung');
    expect(historyItem()).toBeNull();
  });

  it('„…“ is its one home on every screen size; Shift+V opens it too, and Escape never leaves the session', async () => {
    await open();
    expect(await openSheet()).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Verlauf' })).toBeNull());
    await waitFor(() => expect(moreButton()).toHaveFocus());
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.getByDisplayValue('Begrüßung')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'V', code: 'KeyV', shiftKey: true });
    expect(await screen.findByRole('dialog', { name: 'Verlauf' })).toBeInTheDocument();
  });

  it('Shift+V does nothing for a viewer', async () => {
    await open({ as: 'view' });
    fireEvent.keyDown(window, { key: 'V', code: 'KeyV', shiftKey: true });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByRole('dialog', { name: 'Verlauf' })).toBeNull();
  });
});

describe('the sheet', () => {
  it('starts on „Aktivität“ with the focus on the tab; arrows switch tabs; Esc closes and the focus goes back', async () => {
    await open();
    const dialog = await openSheet();
    const activity = within(dialog).getByRole('tab', { name: 'Aktivität' });
    await waitFor(() => expect(activity).toHaveFocus());
    expect(activity).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByRole('tablist', { name: 'Verlauf' })).toBeInTheDocument();
    fireEvent.keyDown(activity, { key: 'ArrowRight' });
    expect(versionsTab()).toHaveAttribute('aria-selected', 'true');
    expect(versionsTab()).toHaveFocus();
    expect(screen.getByRole('tabpanel', { name: 'Versionen' })).toBeInTheDocument();
    fireEvent.keyDown(versionsTab(), { key: 'Home' });
    expect(activity).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(activity, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Verlauf' })).toBeNull());
    await waitFor(() => expect(moreButton()).toHaveFocus());
  });
});

describe('Aktivität', () => {
  const seed = (s: ServedSession) => {
    const now = new Date();
    const today = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
    s.api.addActivity(s.sessionId, {
      actorId: GUEST_ID,
      startedAt: '2026-11-02T10:00:00Z',
      endedAt: '2026-11-02T10:05:00Z',
      changes: [{ type: 'session.title', from: 'Alt', to: 'Parteitag' }],
    });
    s.api.addActivity(s.sessionId, {
      actorId: OWNER_ID,
      startedAt: today(9),
      endedAt: today(5),
      changes: [
        { type: 'item.added', itemId: 'b1', itemType: 'block', title: 'Begrüßung' },
        { type: 'item.duration', itemId: 'b2', title: 'Antrag A1', from: 10, to: 15 },
        { type: 'item.removed', itemId: 'gone', itemType: 'block', title: 'Pause' },
        { type: 'item.notes', itemId: 'b1', title: 'Begrüßung' },
        { type: 'category.added', name: 'Rede' },
      ],
      extraCount: 2,
    });
  };

  it('groups by day, names the person, folds long entries', async () => {
    await open(undefined, plan(), seed);
    const dialog = await openSheet();
    expect(await within(dialog).findByRole('heading', { name: 'Heute' })).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: '2. November 2026' })).toBeInTheDocument();
    expect(within(dialog).getByText('Olga (du)')).toBeInTheDocument();
    expect(within(dialog).getByText('Alex')).toBeInTheDocument();
    expect(within(dialog).getByText('vor 5 Minuten')).toBeInTheDocument();
    // The first three changes, then a toggle for the rest.
    expect(within(dialog).getByText('Block „Begrüßung“ hinzugefügt')).toBeInTheDocument();
    expect(within(dialog).queryByText('Notizen von „Begrüßung“ geändert')).toBeNull();
    const toggle = within(dialog).getByRole('button', { name: '+ 4 weitere Änderungen' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(within(dialog).getByText('Notizen von „Begrüßung“ geändert')).toBeInTheDocument();
    expect(within(dialog).getByText('… und 2 weitere Änderungen')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Weniger anzeigen' })).toHaveAttribute('aria-expanded', 'true');
    // The person filter (two people in the log).
    expect(within(dialog).getByText('Person')).toBeInTheDocument();
    // The end of the log.
    expect(within(dialog).getByText(/^Aufgezeichnet seit 2\. November 2026\.$/)).toBeInTheDocument();
  });

  it('a line of an existing block shows it in the plan; a removed one is plain text', async () => {
    await open(undefined, plan(), seed);
    const dialog = await openSheet();
    const line = await within(dialog).findByRole('button', { name: /Dauer von „Antrag A1“: 10 auf 15 Min\..*im Plan zeigen/ });
    expect(within(dialog).queryByRole('button', { name: /Block „Pause“ gelöscht/ })).toBeNull();
    expect(within(dialog).getByText('Block „Pause“ gelöscht')).toBeInTheDocument();
    fireEvent.click(line);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Verlauf' })).toBeNull());
    await waitFor(() => expect(document.querySelector('[data-item-id="b2"]')).toHaveClass('item-reveal-flash'));
  });

  it('a version line switches to „Versionen“ on that version', async () => {
    await open(undefined, plan(), (s) => {
      const version = s.api.addVersion(s.sessionId, { name: 'Stand A' });
      s.api.addActivity(s.sessionId, { kind: 'version', changes: [{ type: 'version.created', version: { id: version.id, name: 'Stand A', kind: 'manual', createdAt: version.createdAt } }] });
    });
    const dialog = await openSheet();
    fireEvent.click(await within(dialog).findByRole('button', { name: /Version „Stand A“ festgehalten.*Version anzeigen/ }));
    expect(versionsTab()).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Stand A' })).toHaveFocus());
  });

  it('pages older entries with the button', async () => {
    await open(undefined, plan(), (s) => {
      for (let i = 0; i < 35; i += 1) {
        s.api.addActivity(s.sessionId, { changes: [{ type: 'category.added', name: `Kategorie ${i}` }], endedAt: `2026-12-01T10:${String(i).padStart(2, '0')}:00Z` });
      }
    });
    const dialog = await openSheet();
    expect(await within(dialog).findByText('Kategorie „Kategorie 34“ angelegt')).toBeInTheDocument();
    expect(within(dialog).queryByText('Kategorie „Kategorie 0“ angelegt')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ältere Einträge laden' }));
    expect(await within(dialog).findByText('Kategorie „Kategorie 0“ angelegt')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Ältere Einträge laden' })).toBeNull();
  });

  it('refreshes after own saves while open', async () => {
    const s = await open();
    await openSheet();
    await screen.findByText('Noch keine Änderungen aufgezeichnet.');
    const before = s.api.requestsTo('GET', `/sessions/${s.sessionId}/activity`).length;
    // A change saved meanwhile (by the server's own record of it).
    s.api.addActivity(s.sessionId, { actorId: GUEST_ID, changes: [{ type: 'item.title', itemId: 'b1', from: 'A', to: 'B' }] });
    s.api.editSessionAs(s.sessionId, GUEST_ID, plan());
    await waitFor(() => expect(s.api.requestsTo('GET', `/sessions/${s.sessionId}/activity`).length).toBeGreaterThan(before), { timeout: 15_000 });
    expect(await screen.findByText('„A“ umbenannt in „B“', undefined, { timeout: 5000 })).toBeInTheDocument();
  }, 20_000);
});

describe('Versionen', () => {
  it('captures the saved state with an optional name', async () => {
    const s = await open();
    await openSheet();
    fireEvent.click(versionsTab());
    expect(await screen.findByText(/Noch keine Versionen/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name (optional)'), { target: { value: '  Vor der Abstimmung ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Version festhalten' }));
    expect(await screen.findByRole('heading', { name: 'Vor der Abstimmung' })).toBeInTheDocument();
    expect(s.api.requestsTo('POST', `/sessions/${s.sessionId}/versions`)[0].body).toEqual({ name: 'Vor der Abstimmung' });
    expect(await screen.findByText('Version „Vor der Abstimmung“ festgehalten.')).toBeInTheDocument();
    expect(screen.getByLabelText('Name (optional)')).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: 'Version festhalten' }));
    await waitFor(() => expect(s.api.requestsTo('POST', `/sessions/${s.sessionId}/versions`)).toHaveLength(2));
    expect(s.api.requestsTo('POST', `/sessions/${s.sessionId}/versions`)[1].body).toEqual({ name: null });
    expect(await screen.findByRole('heading', { name: /^Version vom / })).toBeInTheDocument();
  });

  it('shows the server message under the name, and the limit', async () => {
    const s = await open();
    await openSheet();
    fireEvent.click(versionsTab());
    s.api.fail({ method: 'POST', path: `/sessions/${s.sessionId}/versions`, status: 422, fields: { name: 'Der Name enthält unzulässige Zeichen.' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Version festhalten' }));
    expect(await screen.findByText('Der Name enthält unzulässige Zeichen.')).toBeInTheDocument();
    expect(screen.getByLabelText('Name (optional)')).toHaveAttribute('aria-invalid', 'true');
    s.api.fail({ method: 'POST', path: `/sessions/${s.sessionId}/versions`, status: 409, code: 'version_limit' });
    fireEvent.click(screen.getByRole('button', { name: 'Version festhalten' }));
    expect(await screen.findByText(/bereits 50 festgehaltene Versionen/)).toBeInTheDocument();
  });

  it('rows: kinds, who and when, before-restore origin, current state, actions by rights', async () => {
    await open({ as: 'edit' }, plan(), (s) => {
      const mine = s.api.addVersion(s.sessionId, { name: 'Meine', createdBy: GUEST_ID, data: { ...plan(), items: [] } });
      s.api.addVersion(s.sessionId, { kind: 'auto', name: null, createdBy: null, data: { ...plan(), items: [] } });
      s.api.addVersion(s.sessionId, { kind: 'before_restore', name: null, createdBy: OWNER_ID, restoredFrom: mine.id, data: { ...plan(), items: [] } });
      s.api.addVersion(s.sessionId, { name: 'Von Olga', createdBy: OWNER_ID });
    });
    await openSheet();
    fireEvent.click(versionsTab());
    const list = await screen.findByRole('list', { name: 'Versionen' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    // Newest first: Olga's (equal to the current state), before-restore, auto, own.
    expect(within(rows[0]).getByRole('heading', { name: 'Von Olga' })).toBeInTheDocument();
    expect(within(rows[0]).getByText('Manuell')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Aktueller Stand')).toBeInTheDocument();
    expect(within(rows[0]).getByRole('button', { name: 'Von Olga wiederherstellen' })).toBeDisabled();
    // An editor may not rename or delete someone else's version: no menu at all.
    expect(within(rows[0]).queryByRole('button', { name: /Weitere Aktionen/ })).toBeNull();
    expect(within(rows[1]).getByText('Vor Wiederherstellung')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Gesichert, bevor die Version „Meine“ wiederhergestellt wurde')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Automatisch')).toBeInTheDocument();
    expect(within(rows[2]).getByText(/^Stand: /)).toBeInTheDocument();
    // Unnamed automatic versions carry their date: headings and button names stay unique.
    expect(within(rows[2]).getByRole('heading', { name: /^Automatische Version vom \d\d\.\d\d\.\d{4}, \d\d:\d\d$/ })).toBeInTheDocument();
    expect(within(rows[3]).getByText('Alex')).toBeInTheDocument();
    expect(within(rows[3]).getByText('0 Blöcke · 0 Min.')).toBeInTheDocument();
    expect(within(rows[3]).getByRole('link', { name: 'Vorschau: Meine' })).toHaveAttribute('href', expect.stringMatching(/\/versions\/1$/));

    // Keep an automatic one: anyone with edit rights.
    fireEvent.keyDown(within(rows[2]).getByRole('button', { name: /^Weitere Aktionen: Automatische Version vom / }), { key: 'Enter' });
    expect(await screen.findByRole('menuitem', { name: 'Dauerhaft behalten …' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Löschen' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Dauerhaft behalten …' }));
    const keepDialog = await screen.findByRole('dialog', { name: 'Version dauerhaft behalten' });
    fireEvent.change(within(keepDialog).getByLabelText('Name (optional)'), { target: { value: 'Behalten' } });
    fireEvent.click(within(keepDialog).getByRole('button', { name: 'Behalten' }));
    expect(await screen.findByRole('heading', { name: 'Behalten' })).toBeInTheDocument();

    // Own manual version: rename and delete.
    fireEvent.keyDown(within(rows[3]).getByRole('button', { name: 'Weitere Aktionen: Meine' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Löschen' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Version „Meine“ löschen?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Meine' })).toBeNull());
    expect(served.api.versionsOf(served.sessionId).map((v) => v.name)).not.toContain('Meine');
  });

  it('opens the preview route', async () => {
    await open(undefined, plan(), (s) => { s.api.addVersion(s.sessionId, { name: 'Stand A' }); });
    await openSheet();
    fireEvent.click(versionsTab());
    fireEvent.click(await screen.findByRole('link', { name: 'Vorschau: Stand A' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(`/s/${served.sessionId}/versions/1`));
  });
});

describe('Wiederherstellen', () => {
  const setup = (s: ServedSession) => {
    s.api.addVersion(s.sessionId, { name: 'Stand A', data: { ...plan(), items: [makeBlock({ id: 'b1', title: 'Begrüßung alt' })] } });
  };

  it('asks with what would change, restores, and offers „Rückgängig“', async () => {
    const s = await open(undefined, plan(), setup);
    await openSheet();
    fireEvent.click(versionsTab());
    fireEvent.click(await screen.findByRole('button', { name: 'Stand A wiederherstellen' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Version „Stand A“ wiederherstellen?' });
    expect(within(dialog).getByText(/als Version „Vor Wiederherstellung“ gespeichert/)).toBeInTheDocument();
    expect(await within(dialog).findByText('2 Änderungen gegenüber dem aktuellen Stand')).toBeInTheDocument();
    expect(within(dialog).getByText('„Begrüßung“ umbenannt in „Begrüßung alt“')).toBeInTheDocument();
    expect(within(dialog).getByText('Gruppe „Anträge“ gelöscht')).toBeInTheDocument();
    expect(within(dialog).queryByText(/Felder, die du nicht sehen kannst/)).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Wiederherstellen' }));
    const done = await screen.findByText('Version „Stand A“ wiederhergestellt.');
    // The side sheet stays open on the right: the toast goes bottom left, not over its tabs.
    expect(done.closest('[data-sonner-toaster]')).toHaveAttribute('data-y-position', 'bottom');
    expect(done.closest('[data-sonner-toaster]')).toHaveAttribute('data-x-position', 'left');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByDisplayValue('Begrüßung alt')).toBeInTheDocument();
    expect(s.api.sessions.get(s.sessionId)!.data.items).toHaveLength(1);
    // The list shows the new before-restore version on top.
    expect(await screen.findByText('Vor Wiederherstellung')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Rückgängig/ })).not.toBeNull();

    // „Rückgängig“ restores the state before (another server restore).
    fireEvent.click(screen.getByRole('button', { name: 'Rückgängig' }));
    expect(await screen.findByText('Wiederherstellung rückgängig gemacht.')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('Begrüßung')).toBeInTheDocument();
    expect(s.api.requestsTo('POST', /\/restore$/)).toHaveLength(2);
  });

  it('notes hidden fields and Live Mode; says who may restore when only the owner may', async () => {
    const data = {
      ...plan(),
      fields: [{ id: 'f1', name: 'Geheim', type: 'longtext', visibleTo: { personIds: [] } }],
    } as WorkshopData;
    const s = await open({ as: 'edit' }, data, setup);
    s.api.on('GET', /\/compare$/, () => new Response(JSON.stringify({
      changes: [], changeCount: 1, restore: { allowed: false, reason: 'visibility_owner_only' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await openSheet();
    fireEvent.click(versionsTab());
    fireEvent.click(await screen.findByRole('button', { name: 'Stand A wiederherstellen' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Felder, die du nicht sehen kannst, und ihre Werte bleiben, wie sie sind.')).toBeInTheDocument();
    expect(await within(dialog).findByText('Diese Version kann nur Olga wiederherstellen, weil sie ändern würde, wer eingeschränkte Felder sieht.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Wiederherstellen' })).toBeDisabled();
  });
});
