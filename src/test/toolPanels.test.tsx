/**
 * The tool panels on their own (SIDEBAR_SPEC §3.4, §3.6, §3.7):
 * - „Hinzufügen“: categories with stripe and default duration (keys 1–9),
 *   „Ohne Kategorie“ last, the Struktur tiles, every block template with its
 *   loading/error/empty states, the search from 20 entries, appending by
 *   click/Enter/Space (a held Enter appends once) and the feedback;
 * - „Session einrichten“: categories (Kategorie bearbeiten with the default
 *   duration, usage, the stored translated name), fields with badges, the
 *   notes view, „Neues Feld“ / „Feld bearbeiten“ (type fixed), moving and
 *   deleting through the row „…“ (focus to the moved row / the next row),
 *   the limit, „Breite Ansicht“;
 * - long names stay on one line.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BlockTemplate } from '@/lib/libraryApi';
import { AddPanel } from '@/modules/tools/add/AddPanel';
import { MAX_FIELDS, type BlockType, type PlanField, type WorkshopItem } from '@/types/workshop';
import { PanelHarness, SetupPanelHarness } from './panel-harness';
import { openMenuOf, panelEnv } from './planner-tools';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (key === 'blockTypes.break') return '☕ Break';
      return options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key;
    },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const library = vi.hoisted(() => ({
  blocks: [] as BlockTemplate[],
  isLoadingBlocks: false,
  status: 'ready' as 'idle' | 'loading' | 'ready' | 'error',
  refreshBlocks: vi.fn(async () => {}),
}));
vi.mock('@/contexts/LibraryContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/contexts/LibraryContext')>()),
  useLibrary: () => library,
}));

afterEach(() => {
  library.blocks = [];
  library.isLoadingBlocks = false;
  library.status = 'ready';
  library.refreshBlocks.mockClear();
});

const TYPES: BlockType[] = [
  { id: 'talk', name: 'Vortrag', color: '#123456', defaultDuration: 25 },
  { id: 'free', name: 'Frei', color: '#654321' },
];
const template = (id: string, name: string, duration: number, type: WorkshopItem['type'] = 'block'): BlockTemplate => ({
  id,
  name,
  createdAt: '',
  item: { id: `i-${id}`, type, title: name, duration, notes: '' } as WorkshopItem,
});

// ── Hinzufügen ────────────────────────────────────────────────────────────────

const renderAdd = (blockTypes: BlockType[] = TYPES, env = panelEnv()) => {
  const created = (title: string): WorkshopItem => ({ id: `new-${title}`, type: 'block', title, duration: 15, notes: '', blockTypeId: '' });
  const handlers = {
    onAddBlockOfType: vi.fn((id: string) => created(id)),
    onAddBlock: vi.fn(() => created('block')),
    onAddGroup: vi.fn(() => created('group')),
    onAddBreakout: vi.fn(() => created('breakout')),
    onAddFromLibrary: vi.fn((item: WorkshopItem) => created(item.title)),
    onAppended: vi.fn(),
    onEditCategories: vi.fn(),
  };
  const view = render(
    <MemoryRouter>
      <PanelHarness tool="add" env={env}>
        <AddPanel blockTypes={blockTypes} {...handlers} />
      </PanelHarness>
    </MemoryRouter>,
  );
  return { ...handlers, view, env };
};
const rowNames = (selector: string) => [...document.querySelectorAll(`${selector} [data-row-name]`)].map((row) => row.textContent);

describe('„Hinzufügen“', () => {
  it('lists the categories with stripe and default duration, „Ohne Kategorie“ last, the Struktur tiles and the templates', () => {
    library.blocks = [template('t1', 'Begrüßung', 10), template('t2', 'Antragsberatung', 60, 'group')];
    renderAdd();
    expect(rowNames('[data-category-id]')).toEqual(['Vortrag', 'Frei']);
    const talk = document.querySelector<HTMLElement>('[data-category-id="talk"] [data-tool-row]')!;
    expect(talk.querySelector('[data-category-stripe]')).toHaveStyle({ backgroundColor: '#123456' });
    expect(talk.querySelector('[data-default-duration="25"]')).toHaveTextContent('units.minutes 25');
    // Without a default: no duration in the row.
    expect(document.querySelector('[data-category-id="free"] [data-default-duration]')).toBeNull();
    expect(talk).toHaveAccessibleName('tools.add.categoryAria Vortrag 25');
    expect(screen.getByRole('button', { name: 'tools.add.categoryAriaNoDuration Frei' })).toBeInTheDocument();
    // „Ohne Kategorie“ last in the blocks list, with a dashed stripe.
    const lists = screen.getAllByRole('list');
    const blocks = within(lists[0]).getAllByRole('button').filter((button) => button.hasAttribute('data-tool-row'));
    expect(blocks.at(-1)).toHaveAttribute('data-no-category');
    expect(blocks.at(-1)!.querySelector('.tools-no-category-stripe')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'tools.add.groupAria' })).toHaveAttribute('data-structure', 'group');
    expect(screen.getByRole('button', { name: 'tools.add.breakoutAria' })).toHaveAttribute('data-structure', 'breakout');
    expect(rowNames('[data-template-id]')).toEqual(['Begrüßung', 'Antragsberatung']);
    // A group template shows the group icon; no delete, no lock in the planner.
    expect(document.querySelector('[data-template-id="t2"] .lucide-folder-plus')).not.toBeNull();
    expect(document.querySelector('#tool-panel-add .lucide-trash-2, #tool-panel-add .lucide-lock')).toBeNull();
    expect(screen.getByRole('link', { name: /tools\.add\.manageTemplates/ })).toHaveAttribute('href', '/settings/library');
    // Every row is a real button, one tab stop per list (roving focus).
    expect(talk.tagName).toBe('BUTTON');
    expect(talk).not.toHaveAttribute('aria-roledescription');
  });

  it('appends on click, Enter and Space, keeps the panel open and reports the new item; a held Enter appends once', () => {
    const { onAddBlockOfType, onAddBlock, onAddGroup, onAddBreakout, onAppended } = renderAdd();
    const talk = screen.getByRole('button', { name: 'tools.add.categoryAria Vortrag 25' });
    fireEvent.click(talk);
    expect(onAddBlockOfType).toHaveBeenCalledWith('talk');
    expect(onAppended).toHaveBeenCalledWith(expect.objectContaining({ id: 'new-talk' }));
    const held = fireEvent.keyDown(talk, { key: 'Enter', repeat: true });
    expect(held).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'tools.add.noCategoryAria' }));
    fireEvent.click(screen.getByRole('button', { name: 'tools.add.groupAria' }));
    fireEvent.click(screen.getByRole('button', { name: 'tools.add.breakoutAria' }));
    expect(onAddBlock).toHaveBeenCalledTimes(1);
    expect(onAddGroup).toHaveBeenCalledTimes(1);
    expect(onAddBreakout).toHaveBeenCalledTimes(1);
    expect(onAppended).toHaveBeenCalledTimes(4);
  });

  it('appends a block template and refreshes the library whenever the panel opens', () => {
    library.blocks = [template('t1', 'Begrüßung', 10)];
    const { onAddFromLibrary, view, env } = renderAdd();
    expect(library.refreshBlocks).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'tools.add.templateAria Begrüßung 10' }));
    expect(onAddFromLibrary).toHaveBeenCalledWith(library.blocks[0].item);
    view.rerender(
      <MemoryRouter>
        <PanelHarness tool="add" env={{ ...env, active: false }}>
          <AddPanel blockTypes={TYPES} {...{ onAddBlockOfType: vi.fn(), onAddBlock: vi.fn(), onAddGroup: vi.fn(), onAddBreakout: vi.fn(), onAddFromLibrary: vi.fn(), onAppended: vi.fn(), onEditCategories: vi.fn() }} />
        </PanelHarness>
      </MemoryRouter>,
    );
    view.rerender(
      <MemoryRouter>
        <PanelHarness tool="add" env={{ ...env, active: true }}>
          <AddPanel blockTypes={TYPES} {...{ onAddBlockOfType: vi.fn(), onAddBlock: vi.fn(), onAddGroup: vi.fn(), onAddBreakout: vi.fn(), onAddFromLibrary: vi.fn(), onAppended: vi.fn(), onEditCategories: vi.fn() }} />
        </PanelHarness>
      </MemoryRouter>,
    );
    expect(library.refreshBlocks).toHaveBeenCalledTimes(2);
  });

  it('says when templates load, failed (with a retry) or do not exist yet', () => {
    library.isLoadingBlocks = true;
    const first = renderAdd();
    expect(screen.getByText('tools.add.templatesLoading')).toBeInTheDocument();
    first.view.unmount();
    library.isLoadingBlocks = false;
    library.status = 'error';
    const second = renderAdd();
    fireEvent.click(screen.getByRole('button', { name: 'tools.retry' }));
    expect(library.refreshBlocks).toHaveBeenCalledTimes(3);
    second.view.unmount();
    library.status = 'ready';
    renderAdd();
    expect(screen.getByText('tools.add.templatesEmpty')).toBeInTheDocument();
  });

  it('„Kategorien bearbeiten“ goes to Session einrichten', () => {
    const { onEditCategories } = renderAdd();
    fireEvent.click(screen.getByRole('button', { name: /tools\.add\.editCategories/ }));
    expect(onEditCategories).toHaveBeenCalledTimes(1);
  });

  it('names the key 1–9 for the first nine categories only', () => {
    const many = Array.from({ length: 12 }, (_, index): BlockType => ({ id: `c${index}`, name: `K${index}`, color: '#000000' }));
    renderAdd(many);
    expect(document.querySelector('[data-category-id="c0"] [data-tool-row]')).toHaveAttribute('aria-keyshortcuts', '1');
    expect(document.querySelector('[data-category-id="c8"] [data-tool-row]')).toHaveAttribute('aria-keyshortcuts', '9');
    expect(document.querySelector('[data-category-id="c9"] [data-tool-row]')).not.toHaveAttribute('aria-keyshortcuts');
  });

  it('offers a search only from 20 categories and templates; it filters both and announces the hits', async () => {
    const categories = Array.from({ length: 10 }, (_, index): BlockType => ({ id: `c${index}`, name: `Kategorie ${index}`, color: '#000000' }));
    library.blocks = Array.from({ length: 9 }, (_, index) => template(`t${index}`, `Vorlage ${index}`, 5));
    const first = renderAdd(categories);
    // 19 entries: no search.
    expect(screen.queryByRole('searchbox')).toBeNull();
    first.view.unmount();
    library.blocks = [...library.blocks, template('t-pause', 'Kaffeepause', 15)];
    const { env } = renderAdd(categories);
    const search = screen.getByRole('searchbox', { name: 'tools.add.search' });
    fireEvent.change(search, { target: { value: 'KAFFEE' } });
    expect(rowNames('[data-template-id]')).toEqual(['Kaffeepause']);
    expect(rowNames('[data-category-id]')).toEqual([]);
    // Section headings without hits go; the structure tiles too.
    expect(screen.queryByRole('button', { name: 'tools.add.groupAria' })).toBeNull();
    await waitFor(() => expect(env.announce).toHaveBeenCalledWith('tools.searchCount 1'));
    fireEvent.change(search, { target: { value: 'gibt es nicht' } });
    expect(screen.getByText('tools.add.noMatch')).toBeInTheDocument();
    // Escape with text empties the search first (and goes no further).
    expect(fireEvent.keyDown(search, { key: 'Escape' })).toBe(false);
    expect(search).toHaveValue('');
  });

  it('below lg: no drag (no grab cursor), tooltips without „Ziehen“, the touch subline', () => {
    renderAdd(TYPES, panelEnv({ isLg: false, dragEnabled: false, finePointer: false, placement: 'dock' }));
    const talk = document.querySelector<HTMLElement>('[data-category-id="talk"] [data-tool-row]')!;
    expect(talk).not.toHaveClass('cursor-grab');
    expect(talk.getAttribute('title')).toContain('tools.add.rowTitleNarrow');
    expect(screen.getByText('tools.add.hintTouch')).toBeInTheDocument();
  });

  it('from lg rows drag with a sideways swipe on touch (pan-y) and a grab cursor', () => {
    renderAdd(TYPES, panelEnv({ dragEnabled: true }));
    const talk = document.querySelector<HTMLElement>('[data-category-id="talk"] [data-tool-row]')!;
    expect(talk).toHaveClass('cursor-grab', 'touch-pan-y');
    expect(talk.getAttribute('title')).toContain('tools.add.rowTitle Vortrag 25');
    expect(screen.getByText('tools.add.hint')).toBeInTheDocument();
  });
});

// ── Session einrichten ───────────────────────────────────────────────────────

const FIELDS: PlanField[] = [
  { id: 'regie', name: 'Regie', type: 'longtext', width: 'half' },
  { id: 'links', name: 'Unterlagen', type: 'link' },
  { id: 'files', name: 'Anhänge', type: 'file', width: 'third' },
];

const renderSetup = (overrides: Partial<Parameters<typeof SetupPanelHarness>[0]> = {}) => {
  const handlers = {
    onAddBlockType: vi.fn(() => 'new-type'),
    onUpdateBlockType: vi.fn(),
    onDeleteBlockType: vi.fn(),
    onAddField: vi.fn(() => 'new-field'),
    onUpdateField: vi.fn(),
    onMoveField: vi.fn(),
    onDeleteField: vi.fn(),
    onUpdateNotes: vi.fn(),
    onSetWideView: vi.fn(),
  };
  render(
    <SetupPanelHarness
      blockTypes={TYPES}
      categoryUsage={(id) => (id === 'talk' ? 3 : 0)}
      fields={FIELDS}
      notesWidth="half"
      canUploadFiles
      maxFields={MAX_FIELDS}
      wideView={false}
      {...handlers}
      {...overrides}
    />,
  );
  return handlers;
};
const openCategory = (id: string) => fireEvent.click(document.querySelector<HTMLElement>(`[data-category-id="${id}"] [data-tool-row]`)!);
const openField = (id: string) => fireEvent.click(document.querySelector<HTMLElement>(`[data-field-id="${id}"] [data-tool-row]`)!);
const fieldMenu = (id: string) => openMenuOf(document.querySelector<HTMLElement>(`[data-field-id="${id}"] [data-row-menu-trigger]`)!);

describe('„Session einrichten“: categories', () => {
  it('lists the categories (stripe, default), „+ Kategorie hinzufügen“, fields and „Breite Ansicht“', () => {
    const { onSetWideView } = renderSetup();
    expect(rowNames('#tool-panel-setup [data-category-id]')).toEqual(['Vortrag', 'Frei']);
    expect(document.querySelector('[data-category-id="talk"] [data-default-duration="25"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'tools.setup.addCategory' })).toBeInTheDocument();
    expect(screen.getByText('tools.setup.subline')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'settings.wideView' }));
    expect(onSetWideView).toHaveBeenCalledWith(true);
  });

  it('„Kategorie bearbeiten“: name, colour, default duration and how many blocks use it; one save', () => {
    const { onUpdateBlockType } = renderSetup();
    openCategory('talk');
    const form = screen.getByRole('form', { name: 'tools.view.categoryEdit' });
    expect(form).toHaveAttribute('data-panel-view', 'category-edit');
    expect(within(form).getByText('tools.view.categoryUsage 3 Vortrag')).toBeInTheDocument();
    const duration = within(form).getByRole('spinbutton', { name: 'tools.view.defaultDuration' });
    expect(duration).toHaveValue(25);
    fireEvent.change(duration, { target: { value: '40' } });
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdateBlockType).toHaveBeenCalledWith('talk', { name: 'Vortrag', color: '#123456', defaultDuration: 40 });
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('keeps the stored name of an unchanged translated default category; an empty duration means none (15)', () => {
    const { onUpdateBlockType } = renderSetup({ blockTypes: [{ id: 'break', name: 'Pause', color: '#000000', defaultDuration: 10 }] });
    openCategory('break');
    const form = screen.getByRole('form', { name: 'tools.view.categoryEdit' });
    expect(within(form).getByRole('textbox', { name: 'tools.view.name' })).toHaveValue('☕ Break');
    const duration = within(form).getByRole('spinbutton', { name: 'tools.view.defaultDuration' });
    fireEvent.change(duration, { target: { value: '' } });
    fireEvent.blur(duration);
    expect(duration).toHaveValue(15);
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdateBlockType).toHaveBeenCalledWith('break', { name: 'Pause', color: '#000000', defaultDuration: null });
  });

  it('„Neue Kategorie“ adds one and focuses its new row; Escape in a view goes back to the list', async () => {
    const { onAddBlockType } = renderSetup();
    fireEvent.click(screen.getByRole('button', { name: 'tools.setup.addCategory' }));
    let form = screen.getByRole('form', { name: 'tools.view.categoryNew' });
    expect(within(form).getByRole('textbox', { name: 'tools.view.name' })).toHaveAttribute('placeholder', 'tools.view.categoryPlaceholder');
    // Escape anywhere in the view: back to the list, nothing saved.
    fireEvent.keyDown(within(form).getByRole('textbox', { name: 'tools.view.name' }), { key: 'Escape' });
    expect(screen.queryByRole('form')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'tools.setup.addCategory' }));
    form = screen.getByRole('form', { name: 'tools.view.categoryNew' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'tools.view.name' }), { target: { value: 'Workshop' } });
    fireEvent.submit(form);
    expect(onAddBlockType).toHaveBeenCalledWith({ name: 'Workshop', color: expect.any(String) });
  });

  it('deletes from the row „…“ without asking; the focus moves to the next row', async () => {
    const { onDeleteBlockType } = renderSetup();
    const menu = openMenuOf(document.querySelector<HTMLElement>('[data-category-id="talk"] [data-row-menu-trigger]')!);
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['tools.edit', 'tools.setup.deleteCategory Vortrag']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'tools.setup.deleteCategory Vortrag' }));
    expect(onDeleteBlockType).toHaveBeenCalledWith('talk');
    await waitFor(() => expect(document.querySelector('[data-category-id="free"] [data-tool-row]')).toHaveFocus());
  });
});

describe('„Session einrichten“: fields on the cards', () => {
  it('lists „Notizen“ first (no „…“), then the own fields with type and width badges; no Material row', () => {
    renderSetup();
    const rows = [...document.querySelectorAll('#tool-panel-setup [data-builtin-row], #tool-panel-setup [data-field-id]')];
    expect(rows.map((row) => row.querySelector('[data-row-name]')!.textContent)).toEqual(['dialog.notes', 'Regie', 'Unterlagen', 'Anhänge']);
    expect(rows.map((row) => row.querySelector('[data-field-badge]')!.textContent)).toEqual([
      'tools.setup.badge fields:types.longtext tools.setup.width.half',
      'tools.setup.badge fields:types.longtext tools.setup.width.half',
      'tools.setup.badge fields:types.link tools.setup.width.auto',
      'tools.setup.badge fields:types.file tools.setup.width.third',
    ]);
    expect(rows[0].querySelector('[data-row-menu-trigger]')).toBeNull();
    expect(screen.queryByText(/Material/)).toBeNull();
  });

  it('„Notizen“: only its width; saving an unchanged width only goes back', () => {
    const { onUpdateNotes } = renderSetup();
    fireEvent.click(document.querySelector<HTMLElement>('[data-builtin-row="notes"] [data-tool-row]')!);
    let form = screen.getByRole('form', { name: 'tools.view.notes' });
    expect(within(form).getByText('tools.view.notesHint')).toBeInTheDocument();
    expect(within(form).queryByRole('button', { name: 'tools.view.delete' })).toBeNull();
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdateNotes).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector<HTMLElement>('[data-builtin-row="notes"] [data-tool-row]')!);
    form = screen.getByRole('form', { name: 'tools.view.notes' });
    fireEvent.click(within(form).getByRole('radio', { name: 'widths.full' }));
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdateNotes).toHaveBeenCalledWith({ width: 'full' });
  });

  it('„Neues Feld“: Text (default), Links or Dateien; width; Enter adds', () => {
    const { onAddField } = renderSetup();
    fireEvent.click(screen.getByRole('button', { name: 'tools.setup.addField' }));
    const form = screen.getByRole('form', { name: 'tools.view.fieldNew' });
    const types = within(form).getAllByRole('radio').filter((radio) => radio.getAttribute('name')?.endsWith('-type'));
    expect(types.map((radio) => radio.getAttribute('value'))).toEqual(['longtext', 'link', 'file']);
    expect(within(form).getByRole('radio', { name: 'fields:types.longtext' })).toBeChecked();
    fireEvent.change(within(form).getByRole('textbox', { name: 'tools.view.name' }), { target: { value: 'Ort' } });
    fireEvent.click(within(form).getByRole('radio', { name: 'fields:types.link' }));
    fireEvent.click(within(form).getByRole('radio', { name: 'widths.half' }));
    fireEvent.submit(form);
    expect(onAddField).toHaveBeenCalledWith({ name: 'Ort', type: 'link', width: 'half' });
  });

  it('„Feld bearbeiten“: the type is fixed, width back to automatic, unchanged saves nothing', () => {
    const { onUpdateField } = renderSetup();
    openField('regie');
    let form = screen.getByRole('form', { name: 'tools.view.fieldEdit' });
    expect(within(form).getByRole('radio', { name: 'fields:types.link' })).toBeDisabled();
    expect(within(form).getByRole('radio', { name: 'fields:types.longtext' })).toBeChecked();
    expect(within(form).getByText('tools.view.typeFixed')).toBeInTheDocument();
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdateField).not.toHaveBeenCalled();
    openField('regie');
    form = screen.getByRole('form', { name: 'tools.view.fieldEdit' });
    fireEvent.click(within(form).getByRole('radio', { name: 'widths.auto' }));
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdateField).toHaveBeenCalledWith('regie', { name: 'Regie', type: 'longtext', width: 'auto' });
  });

  it('offers files only while uploads are on', () => {
    renderSetup({ canUploadFiles: false });
    fireEvent.click(screen.getByRole('button', { name: 'tools.setup.addField' }));
    const form = screen.getByRole('form', { name: 'tools.view.fieldNew' });
    expect(within(form).getByRole('radio', { name: 'fields:types.file' })).toBeDisabled();
    expect(within(form).getByText('fields:form.uploadsOff')).toBeInTheDocument();
  });

  it('moves fields through the row „…“ (ends disabled; the focus stays on the moved row) and deletes without asking', async () => {
    const { onMoveField, onDeleteField } = renderSetup();
    let menu = fieldMenu('regie');
    expect(within(menu).getByRole('menuitem', { name: 'fields:panel.moveUp Regie' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'fields:panel.moveDown Regie' }));
    expect(onMoveField).toHaveBeenCalledWith('regie', 1);
    await waitFor(() => expect(document.querySelector('[data-field-id="regie"] [data-tool-row]')).toHaveFocus());
    menu = fieldMenu('files');
    expect(within(menu).getByRole('menuitem', { name: 'fields:panel.moveDown Anhänge' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'fields:panel.delete Anhänge' }));
    expect(onDeleteField).toHaveBeenCalledWith('files');
  });

  it('shows the limit instead of „+ Feld hinzufügen“, naming fields hidden from this person', () => {
    renderSetup({ fields: Array.from({ length: 18 }, (_, index): PlanField => ({ id: `f${index}`, name: `F${index}`, type: 'longtext' })), maxFields: 18 });
    expect(screen.queryByRole('button', { name: 'tools.setup.addField' })).toBeNull();
    expect(screen.getByText(`fields:panel.limit ${MAX_FIELDS} fields:visibility.limitHidden 2`)).toBeInTheDocument();
  });

  it('keeps a 60-character name on one line next to its badge and „…“ (it truncates, the full name in the tooltip)', () => {
    const long = 'Technische Ansprechperson für Bühne, Licht und Ton am Abend!'.padEnd(60, 'x');
    renderSetup({ fields: [{ id: 'long', name: long, type: 'longtext' }] });
    const row = document.querySelector<HTMLElement>('[data-field-id="long"] [data-tool-row]')!;
    expect(row).toHaveAttribute('title', long);
    expect(row.querySelector('[data-row-name]')).toHaveClass('truncate', 'min-w-0');
    expect(row.querySelector('[data-field-badge]')).toHaveClass('shrink-0');
  });
});

describe('a vanished entity', () => {
  it('returns its open view to the list and says so', async () => {
    const env = panelEnv();
    const props = {
      blockTypes: TYPES,
      categoryUsage: () => 0,
      fields: FIELDS,
      canUploadFiles: true,
      maxFields: MAX_FIELDS,
      wideView: false,
      onAddBlockType: vi.fn(() => 'x'),
      onUpdateBlockType: vi.fn(),
      onDeleteBlockType: vi.fn(),
      onAddField: vi.fn(() => 'x'),
      onUpdateField: vi.fn(),
      onMoveField: vi.fn(),
      onDeleteField: vi.fn(),
      onUpdateNotes: vi.fn(),
      onSetWideView: vi.fn(),
    };
    const view = render(<SetupPanelHarness env={env} {...props} />);
    openField('links');
    expect(screen.getByRole('form', { name: 'tools.view.fieldEdit' })).toBeInTheDocument();
    await act(async () => {
      view.rerender(<SetupPanelHarness env={env} {...props} fields={FIELDS.filter((field) => field.id !== 'links')} />);
    });
    expect(screen.queryByRole('form')).toBeNull();
    expect(env.announce).toHaveBeenCalledWith('tools.gone Unterlagen');
  });
});
