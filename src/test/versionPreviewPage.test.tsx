/**
 * The preview of a saved version (`/s/:id/versions/:vid`, VersionPreviewPage)
 * against the fake API: a read-only planner of the version with the banner
 * „Vorschau.“, no Live Mode, the export menu with „Als neue Session
 * speichern“, the hidden-fields hint, the way back to the current version
 * (reopening „Versionen“ on that row), restoring from here (the session then
 * says so), and the not-found and forbidden pages.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import SessionPage from '@/pages/SessionPage';
import VersionPreviewPage from '@/pages/VersionPreviewPage';
import type { WorkshopData } from '@/types/workshop';
import { createHistoryI18n } from './historyI18n';
import { openMoreMenu } from './planner-tools';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { serveSession, stopServing, type ServeSessionOptions, type ServedSession } from './planner-session';

const i18n = createHistoryI18n('de', true);

const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

/** Scheduled for now: a planner would start Live Mode by itself. */
const current = (): WorkshopData => makeWorkshop({
  workshop: { ...makeWorkshop().workshop, title: 'Parteitag', date: today(), startTime: '00:00' },
  items: [makeBlock({ id: 'b1', title: 'Neuer Titel', duration: 1440 })],
});
const then = (): WorkshopData => ({ ...current(), items: [makeBlock({ id: 'b1', title: 'Alter Titel', duration: 1440 })] });

let served: ServedSession;
let versionId: number;

const renderAt = (path: string) =>
  render(
    <I18nextProvider i18n={i18n}>
      <AuthProvider initialState={served.api.authState()}>
        <MemoryRouter initialEntries={[path]}>
          <Toaster />
          <Routes>
            <Route path="/s/:sessionId" element={<SessionPage />} />
            <Route path="/s/:sessionId/versions/:versionId" element={<VersionPreviewPage />} />
            <Route path="/" element={<p>Übersicht</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </I18nextProvider>,
  );

const openPreview = async (options?: ServeSessionOptions, versionData: WorkshopData = then()) => {
  served = serveSession(current(), options);
  versionId = served.api.addVersion(served.sessionId, { name: 'Stand A', data: versionData }).id;
  renderAt(`/s/${served.sessionId}/versions/${versionId}`);
  await screen.findByText('Alter Titel');
};

beforeEach(() => {
  clearAllStorage();
  window.history.replaceState(null, '', '/');
});
afterEach(stopServing);

describe('the version preview', () => {
  it('shows the version read-only with its banner, without Live Mode', async () => {
    await openPreview();
    expect(screen.getByText('Vorschau.')).toBeInTheDocument();
    expect(screen.getByText(/^Du siehst die Version „Stand A“ vom .+\. Hier lässt sich nichts ändern\.$/)).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Alter Titel')).toBeNull();
    expect(document.querySelector('[data-play-mode-trigger]')).toBeNull();
    expect(document.querySelector('[data-history-trigger]')).toBeNull();
    // Today's plan, inside its window: still no implicit run in a preview.
    expect(document.querySelector('[data-live-anchor], [data-play-state="current"]')).toBeNull();
    expect(screen.queryByText(/Felder, die du nicht sehen kannst/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Diese Version wiederherstellen' })).toBeInTheDocument();
    expect(document.title).toContain('Vorschau: Parteitag');
  });

  it('offers print, the downloads and „Als neue Session speichern“ in „…“ (⇧C opens it)', async () => {
    await openPreview();
    expect(screen.getByRole('button', { name: 'Weitere Aktionen' })).toHaveAttribute('data-share-trigger');
    const menu = openMoreMenu('Weitere Aktionen');
    expect(within(menu).getByRole('menuitem', { name: 'Drucken / PDF' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Daten sichern (JSON)' })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Als neue Session speichern' }));
    await waitFor(() => expect(served.api.requestsTo('POST', '/sessions')).toHaveLength(1));
    expect((served.api.requestsTo('POST', '/sessions')[0].body as { data: WorkshopData }).data.items[0].title).toBe('Alter Titel');
  });

  it('says that fields hidden from this person are left out', async () => {
    const restricted = { ...then(), fields: [{ id: 'f1', name: 'Geheim', type: 'longtext', visibleTo: { personIds: [] } }] } as WorkshopData;
    await openPreview({ as: 'edit' }, restricted);
    expect(screen.getByText('Felder, die du nicht sehen kannst, fehlen in der Vorschau.')).toBeInTheDocument();
  });

  it('„Zur aktuellen Fassung“ goes back and reopens „Versionen“ on that version', async () => {
    await openPreview();
    // In the banner and as the close button of the header (Escape no longer leaves).
    const buttons = screen.getAllByRole('button', { name: 'Zur aktuellen Fassung' });
    expect(buttons).toHaveLength(2);
    expect(buttons.some((button) => button.hasAttribute('data-reset-trigger'))).toBe(true);
    fireEvent.click(buttons.find((button) => !button.hasAttribute('data-reset-trigger'))!);
    expect(await screen.findByDisplayValue('Neuer Titel')).toBeInTheDocument();
    const dialog = await screen.findByRole('dialog', { name: 'Verlauf' });
    expect(within(dialog).getByRole('tab', { name: 'Versionen' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(within(dialog).getByRole('heading', { name: 'Stand A' })).toHaveFocus());
  });

  it('restores from here; the session then says so and offers „Rückgängig“', async () => {
    await openPreview();
    fireEvent.click(screen.getByRole('button', { name: 'Diese Version wiederherstellen' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Version „Stand A“ wiederherstellen?' });
    expect(await within(dialog).findByText('„Neuer Titel“ umbenannt in „Alter Titel“')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Wiederherstellen' }));
    expect(await screen.findByDisplayValue('Alter Titel')).toBeInTheDocument();
    expect(await screen.findByText('Version „Stand A“ wiederhergestellt.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rückgängig' })).toBeInTheDocument();
    expect(served.api.versionsOf(served.sessionId).map((v) => v.kind)).toEqual(['manual', 'before_restore']);
  });

  it('a missing version and a viewer get their pages', async () => {
    served = serveSession(current());
    renderAt(`/s/${served.sessionId}/versions/999`);
    expect(await screen.findByRole('heading', { name: 'Diese Version gibt es nicht' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Zur Session/ })).toHaveAttribute('href', `/s/${served.sessionId}`);
    stopServing();

    served = serveSession(current(), { as: 'view' });
    versionId = served.api.addVersion(served.sessionId, { name: 'Stand A' }).id;
    renderAt(`/s/${served.sessionId}/versions/${versionId}`);
    expect(await screen.findByRole('heading', { name: 'Kein Zugriff auf die Versionen' })).toBeInTheDocument();
    expect(screen.getByText('Nur wer die Session bearbeiten kann, sieht ihren Verlauf und ihre Versionen.')).toBeInTheDocument();
  });
});

describe('a version from before wave 6', () => {
  it('shows its material as the own field „Material“ (upgraded when read, the stored version stays)', async () => {
    const legacy = {
      ...then(),
      builtinFields: { material: { enabled: true } },
      items: [{ ...makeBlock({ id: 'b1', title: 'Alter Titel', duration: 1440 }), material: 'Stimmkarten' }],
    } as unknown as WorkshopData;
    await openPreview(undefined, legacy);
    expect(await screen.findByText('Stimmkarten')).toBeInTheDocument();
    expect(document.querySelector('[data-field-id="material-field"]')).not.toBeNull();
    expect(document.querySelector('[data-builtin-field="material"]')).toBeNull();
    // Never rewritten: the fake API still holds the old shape.
    const stored = served.api.sessions.get(served.sessionId)!.versions.find((v) => v.id === versionId)!.data;
    expect((stored.items[0] as unknown as Record<string, unknown>).material).toBe('Stimmkarten');
  });
});
