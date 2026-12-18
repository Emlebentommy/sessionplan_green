import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FieldsPanel } from '@/modules/sidebar/FieldsPanel';
import { MAX_FIELDS, type PlanField } from '@/types/workshop';
import { DEFAULT_PLAN_BUILTINS, type PlanBuiltinFields } from '@/modules/planner/planFields';

const FIELDS: PlanField[] = [
  { id: 'f-text', name: 'Ansprechperson', type: 'longtext' },
  { id: 'f-link', name: 'Unterlagen', type: 'link' },
];

const setup = (
  fields = FIELDS,
  canUploadFiles = true,
  { builtinFields = DEFAULT_PLAN_BUILTINS }: { builtinFields?: PlanBuiltinFields } = {},
) => {
  const props = {
    onToggle: vi.fn(),
    onAddField: vi.fn(),
    onUpdateField: vi.fn(),
    onMoveField: vi.fn(),
    onDeleteField: vi.fn(),
    onUpdateBuiltinField: vi.fn(),
  };
  render(
    <FieldsPanel
      fields={fields}
      isOpen
      canUploadFiles={canUploadFiles}
      builtinFields={builtinFields}
      {...props}
    />,
  );
  return props;
};

const typeRadios = (form: HTMLElement) =>
  within(within(form).getByRole('group', { name: 'form.type' })).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).value);

describe('FieldsPanel', () => {
  it('lists the notes as the only built-in field before the own ones (no „Material“ any more)', () => {
    setup();
    const list = screen.getByRole('list', { name: 'panel.title' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('dialog.notes'),
      expect.stringContaining('Ansprechperson'),
      expect.stringContaining('Unterlagen'),
    ]);
    expect(document.querySelector('[data-builtin-row="material"]')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('moves fields up and down', () => {
    const props = setup();
    const [firstUp, secondUp] = screen.getAllByRole('button', { name: 'panel.moveUp' });
    const [firstDown, secondDown] = screen.getAllByRole('button', { name: 'panel.moveDown' });
    expect(firstUp).toBeDisabled();
    expect(secondDown).toBeDisabled();
    fireEvent.click(firstDown);
    expect(props.onMoveField).toHaveBeenCalledWith('f-text', 1);
    fireEvent.click(secondUp);
    expect(props.onMoveField).toHaveBeenCalledWith('f-link', 0);
  });

  it('adds a field with name and type: Text (the default), Links or Dateien', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'panel.add' }));
    const form = screen.getByRole('group', { name: 'panel.add' });
    // The former one-line type is gone; "Text" (longtext) is preselected.
    expect(typeRadios(form)).toEqual(['longtext', 'link', 'file']);
    expect(within(form).getByRole('radio', { name: 'types.longtext' })).toBeChecked();
    const name = within(form).getByRole('textbox', { name: 'form.name' });
    expect(within(form).getByRole('button', { name: 'form.add' })).toBeDisabled();
    fireEvent.change(name, { target: { value: '  Antragstext ' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    // "Automatisch" (the default) stores no width.
    expect(props.onAddField).toHaveBeenCalledWith({ name: 'Antragstext', type: 'longtext' });
  });

  it('adds a links field', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'panel.add' }));
    const form = screen.getByRole('group', { name: 'panel.add' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'form.name' }), { target: { value: 'Unterlagen' } });
    fireEvent.click(within(form).getByRole('radio', { name: 'types.link' }));
    fireEvent.click(within(form).getByRole('button', { name: 'form.add' }));
    expect(props.onAddField).toHaveBeenCalledWith({ name: 'Unterlagen', type: 'link' });
  });

  it('adds a field with a width chosen in the form', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'panel.add' }));
    const form = screen.getByRole('group', { name: 'panel.add' });
    const widths = within(form).getByRole('group', { name: 'form.width' });
    expect(within(widths).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).value)).toEqual(['auto', 'full', 'half', 'third']);
    expect(within(widths).getByRole('radio', { name: 'widths.auto' })).toBeChecked();
    expect(within(widths).getByText('form.widthHint')).toBeInTheDocument();
    fireEvent.change(within(form).getByRole('textbox', { name: 'form.name' }), { target: { value: 'Redner*in' } });
    fireEvent.click(within(widths).getByRole('radio', { name: 'widths.half' }));
    fireEvent.click(within(form).getByRole('button', { name: 'form.add' }));
    expect(props.onAddField).toHaveBeenCalledWith({ name: 'Redner*in', type: 'longtext', width: 'half' });
  });

  it('changes the width of a field and back to automatic', () => {
    const props = setup([{ id: 'f-text', name: 'Ansprechperson', type: 'longtext', width: 'third' }]);
    fireEvent.click(screen.getByRole('button', { name: 'panel.edit' }));
    const form = screen.getByRole('group', { name: 'panel.edit' });
    expect(within(form).getByRole('radio', { name: 'widths.third' })).toBeChecked();
    // Unchanged: nothing to save.
    expect(within(form).getByRole('button', { name: /dialog\.save$/ })).toBeDisabled();
    fireEvent.click(within(form).getByRole('radio', { name: 'widths.auto' }));
    fireEvent.click(within(form).getByRole('button', { name: /dialog\.save$/ }));
    expect(props.onUpdateField).toHaveBeenCalledWith('f-text', { name: 'Ansprechperson', type: 'longtext', width: 'auto' });
  });

  it('renames a field; a field keeps its type (no type choice)', () => {
    const props = setup();
    const [editText, editLink] = screen.getAllByRole('button', { name: 'panel.edit' });
    fireEvent.click(editText);
    let form = screen.getByRole('group', { name: 'panel.edit' });
    expect(within(form).queryByRole('group', { name: 'form.type' })).toBeNull();
    fireEvent.change(within(form).getByRole('textbox', { name: 'form.name' }), { target: { value: 'Kontakt' } });
    fireEvent.click(within(form).getByRole('button', { name: /dialog\.save$/ }));
    expect(props.onUpdateField).toHaveBeenCalledWith('f-text', { name: 'Kontakt', type: 'longtext', width: 'auto' });

    fireEvent.click(editLink);
    form = screen.getByRole('group', { name: 'panel.edit' });
    // A link field keeps its type: no type choice, only the width.
    expect(within(form).queryByRole('group', { name: 'form.type' })).toBeNull();
    expect(within(form).getAllByRole('radio')).toHaveLength(4);
    fireEvent.keyDown(form, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'panel.edit' })).toBeNull();
  });

  it('keeps the names wide: actions lie over the row end, on touch screens in one menu', async () => {
    const props = setup();
    const row = document.querySelector('[data-field-id="f-link"]')!;
    // Mouse: the icons lie over the end of the row (absolutely positioned), not beside the name.
    expect(row.querySelector('[data-sidebar-row-actions]')).toHaveClass('absolute');
    expect(within(row as HTMLElement).getByText('Unterlagen')).toHaveClass('min-w-0', 'flex-1', 'truncate');
    // Touch: one "…" button with the same actions.
    const trigger = within(row as HTMLElement).getByRole('button', { name: 'common:sidebar.rowActions' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'panel.moveUp', 'panel.moveDown', 'panel.edit', 'panel.delete',
    ]);
    expect(within(menu).getAllByRole('menuitem')[1]).toHaveAttribute('data-disabled');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'panel.delete' }));
    expect(props.onDeleteField).toHaveBeenCalledWith('f-link');
  });

  it('deletes without asking (the planner offers Undo)', () => {
    const props = setup();
    fireEvent.click(screen.getAllByRole('button', { name: 'panel.delete' })[1]);
    expect(props.onDeleteField).toHaveBeenCalledWith('f-link');
  });

  it('offers files only while uploads are on, and no new field at the limit', () => {
    setup(FIELDS, false);
    fireEvent.click(screen.getByRole('button', { name: 'panel.add' }));
    expect(screen.getByRole('radio', { name: 'types.file' })).toBeDisabled();
    expect(screen.getByText('form.uploadsOff')).toBeInTheDocument();
  });

  it('gives the notes a width (they are always shown, no switch)', () => {
    const props = setup(FIELDS, true, { builtinFields: { notes: { width: 'third' } } });
    const notes = document.querySelector<HTMLElement>('[data-builtin-row="notes"]')!;
    expect(within(notes).queryByRole('switch')).toBeNull();
    expect(notes).toHaveTextContent('panel.builtin');
    fireEvent.click(within(notes).getByRole('button', { name: 'panel.editWidth' }));
    const form = screen.getByRole('group', { name: 'panel.editWidth' });
    expect(within(form).getByRole('radio', { name: 'widths.third' })).toBeChecked();
    fireEvent.keyDown(form, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'panel.editWidth' })).toBeNull();
    expect(props.onUpdateBuiltinField).not.toHaveBeenCalled();
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-builtin-row="notes"]')!).getByRole('button', { name: 'panel.editWidth' }));
    fireEvent.click(screen.getByRole('radio', { name: 'widths.auto' }));
    fireEvent.click(screen.getByRole('button', { name: /dialog\.save$/ }));
    expect(props.onUpdateBuiltinField).toHaveBeenCalledWith('notes', { width: 'auto' });
  });

  it('shows the built-in rows without controls when they cannot be changed', () => {
    render(
      <FieldsPanel
        fields={[]}
        isOpen
        canUploadFiles
        onToggle={vi.fn()}
        onAddField={vi.fn()}
        onUpdateField={vi.fn()}
        onMoveField={vi.fn()}
        onDeleteField={vi.fn()}
      />,
    );
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'panel.editWidth' })).toBeNull();
    expect(document.querySelector('[data-builtin-row="notes"]')).toHaveTextContent('panel.builtin');
  });

  it('shows the limit instead of the add button', () => {
    setup(Array.from({ length: MAX_FIELDS }, (_, i) => ({ id: `f${i}`, name: `F${i}`, type: 'longtext' as const })));
    expect(screen.queryByRole('button', { name: 'panel.add' })).toBeNull();
    expect(screen.getByText('panel.limit')).toBeInTheDocument();
  });
});
