import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FieldsPanel } from '@/modules/sidebar/FieldsPanel';
import { MAX_FIELDS, type PlanField } from '@/types/workshop';

const FIELDS: PlanField[] = [
  { id: 'f-text', name: 'Ansprechperson', type: 'text' },
  { id: 'f-link', name: 'Unterlagen', type: 'link' },
];

const setup = (fields = FIELDS, canUploadFiles = true) => {
  const props = {
    onToggle: vi.fn(),
    onAddField: vi.fn(),
    onUpdateField: vi.fn(),
    onMoveField: vi.fn(),
    onDeleteField: vi.fn(),
  };
  render(<FieldsPanel fields={fields} isOpen canUploadFiles={canUploadFiles} {...props} />);
  return props;
};

describe('FieldsPanel', () => {
  it('lists notes and material as built-in fields before the own ones', () => {
    setup();
    const list = screen.getByRole('list', { name: 'panel.title' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('dialog.notes'),
      expect.stringContaining('dialog.material'),
      expect.stringContaining('Ansprechperson'),
      expect.stringContaining('Unterlagen'),
    ]);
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

  it('adds a field with name and type', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'panel.add' }));
    const form = screen.getByRole('group', { name: 'panel.add' });
    const name = within(form).getByRole('textbox', { name: 'form.name' });
    expect(within(form).getByRole('button', { name: 'form.add' })).toBeDisabled();
    fireEvent.change(name, { target: { value: '  Antragstext ' } });
    fireEvent.click(within(form).getByRole('radio', { name: 'types.longtext' }));
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(props.onAddField).toHaveBeenCalledWith({ name: 'Antragstext', type: 'longtext' });
  });

  it('renames a field and offers only the types its values fit', () => {
    const props = setup();
    const [editText, editLink] = screen.getAllByRole('button', { name: 'panel.edit' });
    fireEvent.click(editText);
    let form = screen.getByRole('group', { name: 'panel.edit' });
    expect(within(form).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).value)).toEqual(['text', 'longtext']);
    fireEvent.change(within(form).getByRole('textbox', { name: 'form.name' }), { target: { value: 'Kontakt' } });
    fireEvent.click(within(form).getByRole('button', { name: /dialog\.save$/ }));
    expect(props.onUpdateField).toHaveBeenCalledWith('f-text', { name: 'Kontakt', type: 'text' });

    fireEvent.click(editLink);
    form = screen.getByRole('group', { name: 'panel.edit' });
    expect(within(form).queryAllByRole('radio')).toHaveLength(0);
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

  it('shows the limit instead of the add button', () => {
    setup(Array.from({ length: MAX_FIELDS }, (_, i) => ({ id: `f${i}`, name: `F${i}`, type: 'text' as const })));
    expect(screen.queryByRole('button', { name: 'panel.add' })).toBeNull();
    expect(screen.getByText('panel.limit')).toBeInTheDocument();
  });
});
