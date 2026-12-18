/**
 * Field visibility in the UI (components): the owner's "Sichtbar für" in
 * „Session einrichten“ › „Feld bearbeiten“, lock badges with the audience, the field limit counting hidden
 * fields, the team hint in the persons form, the rejected-save banner with the
 * server's reason and the notes of the share dialog.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PeoplePanelHarness, SetupPanelHarness } from './panel-harness';
import { CustomFieldValue } from '@/modules/timeline/fields/CustomFieldValue';
import { FieldEditor } from '@/modules/timeline/fields/FieldEditor';
import { FieldVisibilityPicker } from '@/modules/timeline/fields/FieldVisibilityPicker';
import { SyncRejectedBanner } from '@/modules/planner/SessionBanners';
import { ShareDialog } from '@/modules/planner/ShareDialog';
import { DEFAULT_PLAN_FIELDS, PlanFieldsContext, type PlanFieldsContextValue } from '@/modules/planner/planFields';
import { AuthProvider } from '@/contexts/AuthContext';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { MAX_FIELDS, type Person, type PlanField, type Team, type WorkshopData } from '@/types/workshop';
import { createFakeApi } from './fake-api';
import { makeBlock, makeWorkshop } from './test-helpers';

const i18n = vi.hoisted(() => {
  const t = (key: string, options?: Record<string, unknown>) =>
    options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key;
  return { t, i18n: { language: 'de' } };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => i18n,
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

beforeAll(() => {
  // Radix Select and Switch need these in jsdom.
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

const teams: Team[] = [{ id: 't-tech', name: 'Technik', color: '#0891B2' }];
const persons: Person[] = [
  { id: 'p-anna', name: 'Anna', color: '#111111', teamId: 't-tech', userId: 2 },
  { id: 'p-cleo', name: 'Cleo', color: '#333333' },
];
const FIELDS: PlanField[] = [
  { id: 'f-pub', name: 'Raum', type: 'longtext' },
  { id: 'f-tech', name: 'Regie', type: 'longtext', visibleTo: { teamIds: ['t-tech'] } },
];

const withFields = (value: Partial<PlanFieldsContextValue>, children: ReactNode) => (
  <PlanFieldsContext.Provider value={{ ...DEFAULT_PLAN_FIELDS, ...value }}>{children}</PlanFieldsContext.Provider>
);
const audienceText = (field: PlanField) => (field.visibleTo ? `Sichtbar für ${field.visibleTo.teamIds?.join(', ') ?? ''}` : null);

const renderPanel = (props: Partial<Parameters<typeof SetupPanelHarness>[0]> = {}) => {
  const handlers = {
    onAddField: vi.fn(() => 'f-new'),
    onUpdateField: vi.fn(),
    onMoveField: vi.fn(),
    onDeleteField: vi.fn(),
  };
  render(withFields({ fieldAudience: audienceText }, (
    <SetupPanelHarness
      blockTypes={[]}
      categoryUsage={() => 0}
      fields={FIELDS}
      onAddBlockType={vi.fn(() => 'bt')}
      onUpdateBlockType={vi.fn()}
      onDeleteBlockType={vi.fn()}
      onUpdateNotes={vi.fn()}
      canUploadFiles
      maxFields={MAX_FIELDS}
      fieldAudience={audienceText}
      wideView={false}
      onSetWideView={vi.fn()}
      {...handlers}
      {...props}
    />
  )));
  return handlers;
};

/** A field's row opens „Feld bearbeiten“. */
const editForm = (name: string) => {
  const id = FIELDS.find((field) => field.name === name)!.id;
  fireEvent.click(document.querySelector<HTMLElement>(`[data-field-id="${id}"] [data-tool-row]`)!);
  return screen.getByRole('form', { name: 'tools.view.fieldEdit' });
};

describe('"Sichtbar für" in „Feld bearbeiten“', () => {
  it('lets the owner restrict a field to a team', () => {
    const handlers = renderPanel({ visibility: { persons, teams } });
    const form = editForm('Raum');
    const picker = within(form).getByRole('group', { name: 'visibility.legend' });
    expect(within(picker).getByRole('radio', { name: 'visibility.everyone' })).toBeChecked();
    fireEvent.click(within(picker).getByRole('radio', { name: 'visibility.selected' }));
    // Nothing chosen yet: only the owner.
    expect(within(form).getByText('visibility.onlyOwner')).toBeInTheDocument();
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'visibility.teamOption Technik 1' }));
    expect(within(form).queryByText('visibility.onlyOwner')).toBeNull();
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(handlers.onUpdateField).toHaveBeenCalledWith('f-pub', { name: 'Raum', type: 'longtext', width: 'auto', visibleTo: { teamIds: ['t-tech'] } });
  });

  it('lets the owner lift a restriction ("everyone" = null); saving an unchanged one changes nothing', () => {
    const handlers = renderPanel({ visibility: { persons, teams } });
    let form = editForm('Regie');
    expect(within(form).getByRole('radio', { name: 'visibility.selected' })).toBeChecked();
    expect(within(form).getByRole('checkbox', { name: 'visibility.teamOption Technik 1' })).toBeChecked();
    // Unchanged: „Speichern“ only goes back.
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(handlers.onUpdateField).not.toHaveBeenCalled();
    form = editForm('Regie');
    fireEvent.click(within(form).getByRole('radio', { name: 'visibility.everyone' }));
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(handlers.onUpdateField).toHaveBeenLastCalledWith('f-tech', { name: 'Regie', type: 'longtext', width: 'auto', visibleTo: null });

    form = editForm('Regie');
    fireEvent.change(within(form).getByRole('textbox', { name: 'tools.view.name' }), { target: { value: 'Technik-Regie' } });
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(handlers.onUpdateField).toHaveBeenLastCalledWith('f-tech', {
      name: 'Technik-Regie', type: 'longtext', width: 'auto', visibleTo: { teamIds: ['t-tech'] },
    });
  });

  it('adds a restricted field and names entries without an account', () => {
    const handlers = renderPanel({ visibility: { persons, teams } });
    fireEvent.click(screen.getByRole('button', { name: 'tools.setup.addField' }));
    const form = screen.getByRole('form', { name: 'tools.view.fieldNew' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'tools.view.name' }), { target: { value: 'Honorar' } });
    fireEvent.click(within(form).getByRole('radio', { name: 'visibility.selected' }));
    const cleo = within(form).getByRole('checkbox', { name: /Cleo/ });
    expect(cleo.closest('label')).toHaveTextContent('visibility.noAccount');
    fireEvent.click(cleo);
    expect(within(form).getByText('visibility.noAccountHint Cleo')).toBeInTheDocument();
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.add' }));
    expect(handlers.onAddField).toHaveBeenCalledWith({ name: 'Honorar', type: 'longtext', visibleTo: { personIds: ['p-cleo'] } });
  });

  it('shows anyone else who sees a field (read-only); restricted fields show their lock', () => {
    const handlers = renderPanel();
    const row = document.querySelector('[data-field-id="f-tech"]')!;
    const lock = row.querySelector('[data-field-lock]')!;
    expect(lock).toHaveAttribute('title', 'Sichtbar für t-tech');
    expect(document.querySelector('[data-field-id="f-pub"] [data-field-lock]')).toBeNull();

    let form = editForm('Regie');
    expect(within(form).queryByRole('group', { name: 'visibility.legend' })).toBeNull();
    const readOnly = form.querySelector('[data-visibility-readonly]')!;
    expect(readOnly).toHaveTextContent('Sichtbar für t-tech');
    expect(readOnly).toHaveTextContent('tools.view.visibilityOwnerOnly');
    fireEvent.change(within(form).getByRole('textbox', { name: 'tools.view.name' }), { target: { value: 'Regie 2' } });
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    // No visibleTo key at all: the restriction stays as stored.
    expect(handlers.onUpdateField).toHaveBeenCalledWith('f-tech', { name: 'Regie 2', type: 'longtext', width: 'auto' });

    form = editForm('Raum');
    expect(form.querySelector('[data-visibility-readonly]')).toHaveTextContent('visibility.everyone');
  });

  it('counts fields hidden from this person towards the limit', () => {
    renderPanel({ maxFields: 2 });
    expect(screen.queryByRole('button', { name: 'tools.setup.addField' })).toBeNull();
    expect(screen.getByText(`fields:panel.limit ${MAX_FIELDS} fields:visibility.limitHidden ${MAX_FIELDS - 2}`)).toBeInTheDocument();
  });
});

describe('lock badges', () => {
  it('marks restricted values on the cards and names the audience in the details', () => {
    const item = makeBlock({ fieldValues: { 'f-tech': 'Licht aus', 'f-pub': 'Saal 1' } });
    render(withFields({ fields: FIELDS, fieldAudience: audienceText }, (
      <>
        <CustomFieldValue field={FIELDS[1]} item={item} showFullText={false} />
        <CustomFieldValue field={FIELDS[0]} item={item} showFullText={false} />
        <FieldEditor
          field={FIELDS[1]}
          values={item.fieldValues}
          onDraft={vi.fn()}
          onCommit={vi.fn()}
          uploads={{ canUpload: false, pending: {}, pickFiles: vi.fn(), uploadFiles: vi.fn(), input: null } as never}
        />
      </>
    )));
    const [cardLock, dialogLock] = document.querySelectorAll('[data-field-lock]');
    expect(document.querySelectorAll('[data-field-lock]')).toHaveLength(2);
    expect(cardLock.closest('[data-field-id]')).toHaveAttribute('data-field-id', 'f-tech');
    expect(cardLock).toHaveTextContent('Sichtbar für t-tech'); // screen-reader text
    // In the details dialog the audience is visible text (no tooltips on touch devices).
    expect(dialogLock.querySelector('.sr-only')).toBeNull();
    expect(dialogLock).toHaveTextContent('Sichtbar für t-tech');
    // Never cut off in half and third width fields: its own line, wrapped.
    const text = dialogLock.querySelector('[data-field-lock-text]')!;
    expect(text.className).not.toContain('truncate');
    expect(text.className).toContain('break-words');
    expect(dialogLock.className).toContain('basis-full');
  });

  it('shows no lock outside a planner', () => {
    render(<CustomFieldValue field={FIELDS[1]} item={makeBlock({ fieldValues: { 'f-tech': 'x' } })} showFullText={false} />);
    expect(document.querySelector('[data-field-lock]')).toBeNull();
  });
});

describe('moving a person into a team (not the owner)', () => {
  it('shows the hint and cannot be saved with a team the server would refuse', () => {
    const onUpdatePerson = vi.fn();
    const twoTeams: Team[] = [...teams, { id: 't-press', name: 'Presse', color: '#6B7280' }];
    render(
      <PeoplePanelHarness
        persons={[{ id: 'p-ben', name: 'Ben', color: '#222222', userId: 3 }]}
        teams={twoTeams}
        onAddPerson={vi.fn(() => 'p')}
        onUpdatePerson={onUpdatePerson}
        onDeletePerson={vi.fn()}
        onAddTeam={vi.fn(() => 't')}
        onUpdateTeam={vi.fn()}
        onDeleteTeam={vi.fn()}
        personTeamWarning={(_person, teamId) => (teamId === 't-tech' ? 'blocked' : null)}
        mergeEnv={null}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^tools\.people\.rowEdit Ben/ }));
    const form = screen.getByRole('form', { name: 'tools.view.personEdit' });
    const choose = (option: string) => {
      fireEvent.keyDown(within(form).getByRole('combobox', { name: 'tools.view.team' }), { key: 'Enter' });
      fireEvent.click(screen.getByRole('option', { name: option }));
    };
    choose('Technik');
    expect(within(form).getByText('blocked')).toBeInTheDocument();
    expect(within(form).getByRole('combobox', { name: 'tools.view.team' })).toHaveAccessibleDescription('blocked');
    expect(within(form).getByRole('button', { name: 'tools.view.save' })).toBeDisabled();
    fireEvent.submit(form);
    expect(onUpdatePerson).not.toHaveBeenCalled();

    choose('Presse');
    expect(within(form).queryByText('blocked')).toBeNull();
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdatePerson).toHaveBeenCalledWith('p-ben', { name: 'Ben', color: '#222222', teamId: 't-press' });
  });
});

describe('touch targets of the visibility choice', () => {
  it('makes the options, team and person rows at least 40 px high on touch screens', () => {
    render(
      <FieldVisibilityPicker
        value={{ teamIds: ['t-tech'] }}
        onChange={vi.fn()}
        persons={[{ id: 'p-anna', name: 'Anna', color: '#111111', teamId: 't-tech' }]}
        teams={[{ id: 't-tech', name: 'Technik', color: '#0891B2' }]}
      />,
    );
    const coarse = '[@media(pointer:coarse)]:min-h-10';
    for (const radio of screen.getAllByRole('radio')) expect(radio.closest('label')!.className).toContain(coarse);
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
      expect(box.closest('label')!.className).toContain(coarse);
      expect(box.className).toContain('[@media(pointer:coarse)]:h-5');
    }
  });
});

describe('the rejected-save banner', () => {
  it('names the visibility rule, the server message of other refusals, or the general hint', () => {
    const { rerender } = render(<SyncRejectedBanner onDownload={vi.fn()} detail={{ code: 'visibility_owner_only', message: 'Nur die Eigentümer*in …' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('planner.syncRejectedReasonHint planner.syncRejectedVisibility');
    rerender(<SyncRejectedBanner onDownload={vi.fn()} detail={{ code: 'validation', message: 'Höchstens 20 Felder.' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('planner.syncRejectedReasonHint Höchstens 20 Felder.');
    rerender(<SyncRejectedBanner onDownload={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('planner.syncRejectedHint');
  });

  it('names a refused visibility change in its title and offers Undo and the saved state', () => {
    const onUndo = vi.fn();
    const onReload = vi.fn();
    const detail = { code: 'visibility_owner_only', message: 'Nur die Eigentümer*in …' };
    const { rerender } = render(<SyncRejectedBanner onDownload={vi.fn()} detail={detail} onUndo={onUndo} onReloadServerState={onReload} />);
    const banner = screen.getByRole('alert');
    expect(within(banner).getByText('planner.syncRejectedChangeTitle')).toBeInTheDocument();
    expect(within(banner).queryByText('planner.syncRejectedBanner')).toBeNull();
    fireEvent.click(within(banner).getByRole('button', { name: 'actions.undo' }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    // The saved state replaces the local one only after a confirmation.
    fireEvent.click(within(banner).getByRole('button', { name: 'planner.syncRejectedReload' }));
    expect(onReload).not.toHaveBeenCalled();
    const confirm = screen.getByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'planner.syncRejectedReloadCancel' }));
    expect(onReload).not.toHaveBeenCalled();
    fireEvent.click(within(banner).getByRole('button', { name: 'planner.syncRejectedReload' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'planner.syncRejectedReload' }));
    expect(onReload).toHaveBeenCalledTimes(1);
    // Without anything to undo, no Undo button; other refusals keep the general title.
    rerender(<SyncRejectedBanner onDownload={vi.fn()} detail={{ code: 'validation', message: 'Zu groß.' }} onReloadServerState={onReload} />);
    expect(within(screen.getByRole('alert')).queryByRole('button', { name: 'actions.undo' })).toBeNull();
    expect(within(screen.getByRole('alert')).getByText('planner.syncRejectedBanner')).toBeInTheDocument();
  });
});

describe('share dialog notes', () => {
  const renderDialog = (data: WorkshopData) => {
    const api = createFakeApi({ users: [{ id: 1, name: 'Olga' }] });
    const session = api.addSession({ ownerId: 1, data });
    setCsrfToken(api.loginAs(1));
    api.install();
    const router = createMemoryRouter(
      [{ path: '/s/:id', element: <ShareDialog open onOpenChange={vi.fn()} sessionId={session.id} title="T" permission="owner" plan={data} /> }],
      { initialEntries: [`/s/${session.id}`] },
    );
    render(<AuthProvider initialState={api.authState()}><RouterProvider router={router} /></AuthProvider>);
  };

  it('say that restricted fields stay out of the snapshot and the public link', async () => {
    renderDialog(makeWorkshop({ fields: FIELDS, items: [makeBlock()] }));
    expect(await screen.findByText('share.snapshotRestricted')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('share.publicLinkRestricted')).toBeInTheDocument());
    expect(screen.getByText('share.editLinkRestricted')).toBeInTheDocument();
  });

  it('say nothing without restricted fields', async () => {
    renderDialog(makeWorkshop({ fields: [FIELDS[0]], items: [makeBlock()] }));
    await screen.findByText('snapshot.description');
    await waitFor(() => expect(screen.queryByText('people.listLabel')).toBeNull());
    expect(screen.queryByText('share.snapshotRestricted')).toBeNull();
    expect(screen.queryByText('share.publicLinkRestricted')).toBeNull();
  });
});
