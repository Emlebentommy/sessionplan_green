import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BlockTypesPanel } from '@/modules/sidebar/BlockTypesPanel';
import { BlockType } from '@/types/workshop';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      key === 'blockTypes.break' ? '☕ Break' : options?.count !== undefined ? `${key}:${options.count}` : key,
  }),
}));

const renderPanel = (types: BlockType[], { editingId = null, showNewTypeForm = false }: { editingId?: string | null; showNewTypeForm?: boolean } = {}) => {
  const onUpdateBlockType = vi.fn();
  const onAddBlockType = vi.fn();
  render(
    <BlockTypesPanel
      blockTypes={types}
      isOpen
      onToggle={vi.fn()}
      onAddBlock={vi.fn()}
      onAddGroup={vi.fn()}
      onAddBreakout={vi.fn()}
      onAddBlockType={onAddBlockType}
      editingBlockTypeId={editingId}
      onStartEditBlockType={vi.fn()}
      onUpdateBlockType={onUpdateBlockType}
      onDeleteBlockType={vi.fn()}
      showNewTypeForm={showNewTypeForm}
      newTypeColor="#000000"
      onShowNewTypeForm={vi.fn()}
      onHideNewTypeForm={vi.fn()}
    />,
  );
  return { onUpdateBlockType, onAddBlockType };
};

const renderEditForm = (type: BlockType) => {
  const onUpdateBlockType = vi.fn();
  render(
    <BlockTypesPanel
      blockTypes={[type]}
      isOpen
      onToggle={vi.fn()}
      onAddBlock={vi.fn()}
      onAddGroup={vi.fn()}
      onAddBreakout={vi.fn()}
      onAddBlockType={vi.fn()}
      editingBlockTypeId={type.id}
      onStartEditBlockType={vi.fn()}
      onUpdateBlockType={onUpdateBlockType}
      onDeleteBlockType={vi.fn()}
      showNewTypeForm={false}
      newTypeColor="#000000"
      onShowNewTypeForm={vi.fn()}
      onHideNewTypeForm={vi.fn()}
    />,
  );
  return {
    onUpdateBlockType,
    input: screen.getByPlaceholderText<HTMLInputElement>('sidebar.addType'),
  };
};

describe('BlockTypesPanel edit form', () => {
  it('shows the displayed name of an unchanged built-in type', () => {
    const { input } = renderEditForm({ id: 'break', name: '☕ Pause', color: '#6B7280' });
    expect(input.value).toBe('☕ Break');
  });

  it('shows a custom name on a built-in id as stored', () => {
    const { input } = renderEditForm({ id: 'break', name: '🍔 Food & Break', color: '#14B8A6' });
    expect(input.value).toBe('🍔 Food & Break');
  });

  it('stores a new name', () => {
    const { input, onUpdateBlockType } = renderEditForm({ id: 'break', name: '☕ Pause', color: '#6B7280' });
    fireEvent.change(input, { target: { value: 'Kaffee' } });
    fireEvent.click(screen.getByRole('button', { name: 'dialog.save' }));
    expect(onUpdateBlockType).toHaveBeenCalledWith('break', 'Kaffee', '#6B7280', null);
  });

  it('keeps the stored name when only the color changes', () => {
    const { onUpdateBlockType } = renderEditForm({ id: 'break', name: '☕ Pause', color: '#6B7280' });
    fireEvent.click(screen.getByRole('button', { name: 'colors.red' }));
    fireEvent.click(screen.getByRole('button', { name: 'dialog.save' }));
    expect(onUpdateBlockType).toHaveBeenCalledWith('break', '☕ Pause', '#DC2626', null);
  });
});

describe('BlockTypesPanel default duration (Standarddauer)', () => {
  const durationField = () => screen.getByLabelText<HTMLInputElement>('sidebar.defaultDuration');

  it('shows the field with 15 when the category has no default, and its hint', () => {
    renderEditForm({ id: 'break', name: '☕ Pause', color: '#6B7280' });
    expect(durationField().value).toBe('15');
    expect(durationField()).toHaveAccessibleDescription('sidebar.defaultDurationHint');
    // Unchanged: nothing to save.
    expect(screen.getByRole('button', { name: 'dialog.save' })).toBeDisabled();
  });

  it('saves a typed default with the name and colour', () => {
    const { onUpdateBlockType } = renderEditForm({ id: 'break', name: '☕ Pause', color: '#6B7280' });
    fireEvent.change(durationField(), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'dialog.save' }));
    expect(onUpdateBlockType).toHaveBeenCalledWith('break', '☕ Pause', '#6B7280', 25);
  });

  it('removes the default when the field is left empty', () => {
    const { onUpdateBlockType } = renderEditForm({ id: 'break', name: '☕ Pause', color: '#6B7280', defaultDuration: 10 });
    expect(durationField().value).toBe('10');
    fireEvent.change(durationField(), { target: { value: '' } });
    fireEvent.blur(durationField());
    expect(durationField().value).toBe('15');
    fireEvent.click(screen.getByRole('button', { name: 'dialog.save' }));
    expect(onUpdateBlockType).toHaveBeenCalledWith('break', '☕ Pause', '#6B7280', null);
  });

  it('clamps to 1–1440 and saves on Enter with the settled value', () => {
    const { onUpdateBlockType } = renderEditForm({ id: 'break', name: '☕ Pause', color: '#6B7280' });
    durationField().focus();
    fireEvent.change(durationField(), { target: { value: '2000' } });
    fireEvent.keyDown(durationField(), { key: 'Enter' });
    expect(onUpdateBlockType).toHaveBeenCalledWith('break', '☕ Pause', '#6B7280', 1440);
  });

  it('ignores an invalid stored default (shows 15)', () => {
    renderEditForm({ id: 'break', name: '☕ Pause', color: '#6B7280', defaultDuration: 2.5 });
    expect(durationField().value).toBe('15');
  });

  it('passes the default of a new category', () => {
    const { onAddBlockType } = renderPanel([], { showNewTypeForm: true });
    fireEvent.change(screen.getByPlaceholderText('sidebar.addType'), { target: { value: 'Vortrag' } });
    fireEvent.change(durationField(), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'dialog.save' }));
    expect(onAddBlockType).toHaveBeenCalledWith('Vortrag', '#000000', 45);
  });

  it('creates a new category without a default when the field stays untouched', () => {
    const { onAddBlockType } = renderPanel([], { showNewTypeForm: true });
    fireEvent.change(screen.getByPlaceholderText('sidebar.addType'), { target: { value: 'Vortrag' } });
    fireEvent.click(screen.getByRole('button', { name: 'dialog.save' }));
    expect(onAddBlockType).toHaveBeenCalledWith('Vortrag', '#000000', null);
  });

  it('shows the default in the row only when the category has one', () => {
    renderPanel([
      { id: 'talk', name: 'Vortrag', color: '#123456', defaultDuration: 25 },
      { id: 'free', name: 'Frei', color: '#654321' },
      { id: 'bad', name: 'Kaputt', color: '#111111', defaultDuration: 0 },
    ]);
    const shown = document.querySelectorAll('[data-default-duration]');
    expect([...shown].map((el) => el.textContent)).toEqual(['units.minutes:25']);
    expect(screen.getByText('Vortrag').closest('.sidebar-item')).toHaveAttribute('title', expect.stringContaining('sidebar.defaultDurationTitle:25'));
  });
});
