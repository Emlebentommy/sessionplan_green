/**
 * Text length limit in the block dialog (FieldEditor) and its helpers: a
 * stored text that is longer than MAX_LONGTEXT_LENGTH (e.g. old material
 * moved into a field) is never cut by a plain focus and blur, deleting never
 * cuts it, typing into it adds nothing, and a new text is cut at the limit.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FieldEditor } from '@/modules/timeline/fields/FieldEditor';
import { committedTypedText, limitTypedText, MAX_LONGTEXT_LENGTH } from '@/lib/plan-fields';
import type { PlanField } from '@/types/workshop';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'de' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

const FIELD: PlanField = { id: 'f1', name: 'Material', type: 'longtext' };
const uploads = { canUpload: false, pending: {}, pickFiles: vi.fn(), uploadFiles: vi.fn(), input: null } as never;

const renderEditor = (value: string) => {
  const onDraft = vi.fn();
  const onCommit = vi.fn();
  render(<FieldEditor field={FIELD} values={{ f1: value }} onDraft={onDraft} onCommit={onCommit} uploads={uploads} />);
  return { onDraft, onCommit, textarea: screen.getByRole('textbox') as HTMLTextAreaElement };
};

describe('text length limit helpers', () => {
  it('limitTypedText cuts new text but never a longer stored one', () => {
    const max = 'a'.repeat(MAX_LONGTEXT_LENGTH);
    expect(limitTypedText(`${max}b`, '')).toBe(max);
    expect(limitTypedText('kurz', '')).toBe('kurz');
    const stored = 'x'.repeat(MAX_LONGTEXT_LENGTH + 10);
    // Deleting a character keeps the rest; typing into it adds nothing.
    expect(limitTypedText(stored.slice(1), stored)).toBe(stored.slice(1));
    expect(limitTypedText(`${stored}y`, stored)).toBe(stored);
  });

  it('committedTypedText links URLs unless that makes the text too long', () => {
    const link = (value: string) => value.replace('example.org', '[example.org](https://example.org)');
    expect(committedTypedText('siehe example.org', link)).toBe('siehe [example.org](https://example.org)');
    const near = `${'a'.repeat(MAX_LONGTEXT_LENGTH - 12)} example.org`;
    expect(near).toHaveLength(MAX_LONGTEXT_LENGTH);
    expect(committedTypedText(near, link) === near).toBe(true);
    expect(committedTypedText('b'.repeat(MAX_LONGTEXT_LENGTH + 5), (v) => v)).toHaveLength(MAX_LONGTEXT_LENGTH);
  });
});

describe('FieldEditor (block dialog)', () => {
  it('commits nothing on a plain focus and blur of a stored text above the limit', () => {
    const stored = 'x'.repeat(MAX_LONGTEXT_LENGTH + 10);
    const { onCommit, onDraft, textarea } = renderEditor(stored);
    fireEvent.focus(textarea);
    fireEvent.blur(textarea);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onDraft).not.toHaveBeenCalled();
  });

  it('commits an actual edit (deleting keeps the long text whole otherwise)', () => {
    const stored = 'x'.repeat(MAX_LONGTEXT_LENGTH + 10);
    const { onCommit, onDraft, textarea } = renderEditor(stored);
    fireEvent.focus(textarea);
    fireEvent.change(textarea, { target: { value: stored.slice(1) } });
    expect(onDraft).toHaveBeenLastCalledWith('f1', stored.slice(1));
    fireEvent.blur(textarea, { target: { value: stored.slice(1) } });
    // The server takes no changed text above the limit: the commit is cut.
    expect(onCommit).toHaveBeenCalledWith('f1', stored.slice(1, MAX_LONGTEXT_LENGTH + 1));
  });

  it('commits typed text with links made from URLs', () => {
    const { onCommit, textarea } = renderEditor('');
    // „<Feldname> …“ like the notes and the cards.
    expect(textarea).toHaveAttribute('placeholder', 'inline.placeholder');
    fireEvent.focus(textarea);
    fireEvent.change(textarea, { target: { value: 'siehe https://example.org' } });
    fireEvent.blur(textarea, { target: { value: 'siehe https://example.org' } });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0][1]).toContain('https://example.org');
  });
});
