/**
 * Own fields in the real planner: „Session einrichten“ › „Felder auf den
 * Karten“ adds and deletes fields (Undo brings values back), every card offers the new field
 * in its slot row (hover scope `group/item`), the details dialog adds fields
 * for all blocks, the upload limit comes from the auth state, and
 * "Als Kopie speichern" copies the files on the server while taking over a
 * snapshot drops them.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import type { WorkshopSource } from '@/lib/workshopServer';
import type { PlanField, WorkshopData } from '@/types/workshop';
import { clearAllStorage, makeBlock, makeGroup, makeWorkshop } from './test-helpers';
import { serveSession, stopServing, type ServeSessionOptions, type ServedSession } from './planner-session';
import { openRowMenu, openTool, resetScreen, setScreen } from './planner-tools';

const TEXT: PlanField = { id: 'f-text', name: 'Ansprechperson', type: 'longtext' };
const FILE: PlanField = { id: 'f-file', name: 'Anhänge', type: 'file' };

const renderPlanner = (served: ServedSession, source: WorkshopSource = served.source) =>
  render(
    <AuthProvider initialState={served.api.authState()}>
      <MemoryRouter initialEntries={['/s']}>
        <Toaster />
        <Routes>
          <Route path="/s" element={<WorkshopPlanner source={source} />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );

const open = (data: WorkshopData, options?: ServeSessionOptions, prepare?: (served: ServedSession) => void) => {
  const served = serveSession(data, options);
  prepare?.(served);
  renderPlanner(served);
  return served;
};

const card = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`);
const sidebar = () => document.getElementById('tool-panel-setup')!;
const openFieldsSection = () => openTool('setup');

describe('own fields in the planner', () => {
  beforeEach(() => {
    clearAllStorage();
    window.history.replaceState(null, '', '/');
    setScreen({ width: 1440 });
  });
  afterEach(() => {
    stopServing();
    resetScreen();
  });

  it('adds a field in „Session einrichten“ that every card offers in its slot row', async () => {
    open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Wahlgang' }), makeGroup([], { id: 'g1', title: 'TOP 1' })] }));
    await screen.findByDisplayValue('Wahlgang');
    openFieldsSection();

    fireEvent.click(within(sidebar()).getByRole('button', { name: 'tools.setup.addField' }));
    const form = within(sidebar()).getByRole('form', { name: 'tools.view.fieldNew' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'tools.view.name' }), { target: { value: 'Unterlagen' } });
    fireEvent.click(within(form).getByRole('radio', { name: /types\.link$/ }));
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.add' }));

    expect(await within(sidebar()).findByText('Unterlagen')).toBeInTheDocument();
    // The block row and the group's title card are hover scopes with the new slot.
    const groupTitleArea = screen.getByDisplayValue('TOP 1').closest<HTMLElement>('.group-title-area')!;
    for (const scope of [card('b1')!, groupTitleArea]) {
      expect(scope).toHaveClass('group/item');
      const slot = [...scope.querySelectorAll('[data-field-slot]')].find((el) => el.textContent === 'Unterlagen…');
      expect(slot).toBeTruthy();
    }
  });

  it('deletes a field with its values on all days and brings them back with Undo', async () => {
    const served = open(makeWorkshop({
      fields: [TEXT],
      items: [makeBlock({ id: 'b1', title: 'Wahlgang', fieldValues: { [TEXT.id]: 'Alex' } })],
      days: [{ id: 'day-1' }, { id: 'day-2', items: [makeBlock({ id: 'b2', title: 'Tag 2', fieldValues: { [TEXT.id]: 'Kim' } })] }],
    }));
    expect(await screen.findByText('Alex')).toBeInTheDocument();
    openFieldsSection();

    const menu = openRowMenu(sidebar().querySelector<HTMLElement>('[data-field-id="f-text"]')!, 'tools.rowActions');
    fireEvent.click(within(menu).getByRole('menuitem', { name: /panel\.delete$/ }));
    await waitFor(() => expect(screen.queryByText('Alex')).toBeNull());
    expect(within(sidebar()).queryByText('Ansprechperson')).toBeNull();
    // Saved without the field and without the values of the other day.
    await waitFor(() => {
      const saved = served.api.sessions.get(served.sessionId)!.data;
      expect(saved).not.toHaveProperty('fields');
      expect(saved.days![1].items![0]).not.toHaveProperty('fieldValues');
    }, { timeout: 4000 });

    expect(await screen.findByText('deleted')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'actions.undo' }));
    expect(await screen.findByText('Alex')).toBeInTheDocument();
  });

  it('adds a field for all blocks from the details dialog', async () => {
    open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }));
    await screen.findByDisplayValue('Wahlgang');
    fireEvent.click(card('b1')!.querySelector('.block-card')!);

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'dialog.addForAll' }));
    const form = within(dialog).getByRole('group', { name: 'dialog.addForAll' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'form.name' }), { target: { value: 'Ansprechperson' } });
    fireEvent.keyDown(within(form).getByRole('textbox', { name: 'form.name' }), { key: 'Enter' });

    // The dialog stays open (Enter in the form does not save it) and shows the new field's editor.
    expect(await within(dialog).findByLabelText('Ansprechperson')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBe(dialog);
  });

  it('takes the upload limit from the auth state', async () => {
    const served = open(makeWorkshop({ fields: [FILE], items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }));
    await screen.findByDisplayValue('Wahlgang');
    expect(served.api.authState().limits?.attachmentMaxBytes).toBeGreaterThan(0);
    expect(card('b1')!.querySelector(`[data-field-slot="${FILE.id}"]`)).not.toBeNull();
  });

  it('offers no file fields or file slots while uploads are off', async () => {
    open(
      makeWorkshop({ fields: [FILE], items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }),
      undefined,
      (served) => { served.api.attachmentMaxBytes = 0; },
    );
    await screen.findByDisplayValue('Wahlgang');
    expect(card('b1')!.querySelector(`[data-field-slot="${FILE.id}"]`)).toBeNull();

    openFieldsSection();
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'tools.setup.addField' }));
    expect(within(sidebar()).getByRole('radio', { name: /types\.file$/ })).toBeDisabled();
  });

  it('saves a copy with its files copied on the server', async () => {
    let attachmentId = '';
    const served = open(
      makeWorkshop({ fields: [FILE], items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }),
      { as: 'view' },
      ({ api, sessionId }) => {
        const ref = api.addAttachment(sessionId, { name: 'Antrag.pdf', content: '%PDF' });
        attachmentId = ref.attachmentId;
        api.sessions.get(sessionId)!.data.items[0].fieldValues = { [FILE.id]: [ref] };
      },
    );
    expect(await screen.findByRole('link', { name: 'file.download' })).toHaveAttribute(
      'href',
      `/api/sessions/${served.sessionId}/attachments/${attachmentId}`,
    );

    fireEvent.click(screen.getByRole('button', { name: 'planner.saveAsCopy' }));
    await waitFor(() => expect(served.api.requestsTo('POST', '/sessions')).toHaveLength(1));
    const body = served.api.requestsTo('POST', '/sessions')[0].body as { attachmentsFrom?: unknown; data: WorkshopData };
    expect(body.attachmentsFrom).toEqual({ sessionId: served.sessionId });
    expect(body).toMatchObject({ origin: 'copy' });
    expect(body.data.items[0].fieldValues).toEqual({ [FILE.id]: [expect.objectContaining({ attachmentId })] });
    const copyId = [...served.api.sessions.keys()].find((id) => id !== served.sessionId)!;
    expect(served.api.attachments.get(copyId)?.map((a) => a.attachmentId)).toEqual([attachmentId]);
  });

  it('offers the copy without files when the server cannot copy them', async () => {
    const served = open(
      makeWorkshop({ fields: [FILE], items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }),
      { as: 'view' },
      ({ api, sessionId }) => {
        const ref = api.addAttachment(sessionId, { name: 'Antrag.pdf', content: '%PDF' });
        api.sessions.get(sessionId)!.data.items[0].fieldValues = { [FILE.id]: [ref] };
        api.fail({ method: 'POST', path: '/sessions', status: 422, fields: { attachmentsFrom: 'Kein Speicherplatz mehr.' } });
      },
    );
    await screen.findByRole('link', { name: 'file.download' });

    fireEvent.click(screen.getByRole('button', { name: 'planner.saveAsCopy' }));
    expect(await screen.findByText('copy.attachmentsFailed')).toBeInTheDocument();
    expect(screen.getByText('Kein Speicherplatz mehr.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'copy.withoutAttachments' }));

    await waitFor(() => expect(served.api.requestsTo('POST', '/sessions')).toHaveLength(2));
    const retry = served.api.requestsTo('POST', '/sessions')[1].body as { attachmentsFrom?: unknown; data: WorkshopData };
    expect(retry).not.toHaveProperty('attachmentsFrom');
    expect(retry).toMatchObject({ origin: 'copy' }); // still a copy, only without its files
    expect(retry.data.items[0]).not.toHaveProperty('fieldValues');
  });

  it('takes over a snapshot without its files and without attachmentsFrom', async () => {
    const served = serveSession(makeWorkshop());
    const pdf = { attachmentId: 'a1B2c3D4e5F6g7H8', name: 'Antrag.pdf', size: 4, mime: 'application/pdf' };
    const data = makeWorkshop({
      fields: [TEXT, FILE],
      items: [makeBlock({ id: 'b1', title: 'Wahlgang', fieldValues: { [TEXT.id]: 'Alex', [FILE.id]: [pdf] } })],
    });
    renderPlanner(served, { kind: 'snapshot', data });

    // Snapshot: the file name without a download.
    expect(await screen.findByText('Antrag.pdf')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'file.download' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'planner.takeOverSnapshot' }));
    await waitFor(() => expect(served.api.requestsTo('POST', '/sessions')).toHaveLength(1));
    const body = served.api.requestsTo('POST', '/sessions')[0].body as { attachmentsFrom?: unknown; data: WorkshopData };
    expect(body).not.toHaveProperty('attachmentsFrom');
    expect(body).toMatchObject({ origin: 'copy' });
    expect(body.data.items[0].fieldValues).toEqual({ [TEXT.id]: 'Alex' });
  });
});
