/**
 * BlockPreview — the fields on a card: text fields written to in place
 * (CardTextField: empty ones as hidden editors that keep their space, filled
 * ones as focusable previews, labels, keyboard, undo bursts), the slot row of
 * empty link and file fields, link and file values, and uploads through the
 * (fake) API with their checks.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { BlockPreview } from '@/modules/timeline/BlockPreview';
import { LinkFieldValue } from '@/modules/timeline/fields/LinkFieldValue';
import {
  DEFAULT_PLAN_BUILTINS,
  DEFAULT_PLAN_FIELDS,
  PlanFieldsContext,
  type PlanFieldsContextValue,
} from '@/modules/planner/planFields';
import { PlannerReadOnlyContext } from '@/modules/planner/plannerReadOnly';
import { PlannerTextBurstContext } from '@/modules/planner/plannerTextBurst';
import { MAX_LONGTEXT_LENGTH } from '@/lib/plan-fields';
import { setCsrfToken } from '@/lib/api/client';
import { sessionAttachmentUrl, uploadAttachment } from '@/lib/api/attachments';
import type { AttachmentRef, PlanField, WorkshopItem } from '@/types/workshop';
import { createFakeApi, type FakeApi } from './fake-api';
import { makeBlock } from './test-helpers';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }) }));
const device = vi.hoisted(() => ({ mobile: false }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => device.mobile }));
const burst = vi.hoisted(() => ({ begin: vi.fn(), end: vi.fn() }));

const TEXT: PlanField = { id: 'f-text', name: 'Ansprechperson', type: 'longtext' };
const LINK: PlanField = { id: 'f-link', name: 'Unterlagen', type: 'link' };
const FILE: PlanField = { id: 'f-file', name: 'Anhänge', type: 'file' };
const PDF: AttachmentRef = { attachmentId: 'a1B2c3D4e5F6g7H8', name: 'Antrag.pdf', size: 48213, mime: 'application/pdf' };

const fakeUpload = vi.fn(async (file: File): Promise<AttachmentRef> => ({
  attachmentId: 'z9Y8x7W6v5U4t3S2',
  name: file.name,
  size: file.size,
  mime: 'application/pdf',
}));

interface HarnessProps {
  item?: WorkshopItem;
  fields?: PlanField[];
  readOnly?: boolean;
  context?: Partial<PlanFieldsContextValue>;
  onUpdate?: (updates: Partial<WorkshopItem>) => void;
  onCardClick?: () => void;
  editable?: boolean;
  stackFields?: boolean;
}

/** A card around the preview that keeps the item in state, like the planner does. */
const Harness = ({ item: initial = makeBlock({ id: 'b1' }), fields = [TEXT, LINK, FILE], readOnly = false, context, onUpdate, onCardClick, editable = true, stackFields = false }: HarnessProps) => {
  const [item, setItem] = useState(initial);
  return (
    <PlannerTextBurstContext.Provider value={burst}>
    <PlannerReadOnlyContext.Provider value={readOnly}>
      <PlanFieldsContext.Provider
        value={{
          ...DEFAULT_PLAN_FIELDS,
          fields,
          builtins: DEFAULT_PLAN_BUILTINS,
          attachmentHref: (ref) => `/api/sessions/s1/attachments/${ref.attachmentId}`,
          upload: fakeUpload,
          maxUploadBytes: 10 * 1024 * 1024,
          ...context,
        }}
      >
        <div className="group/item" data-testid="card" onClick={onCardClick}>
          <BlockPreview
            item={item}
            stackFields={stackFields}
            onUpdate={editable ? (updates) => {
              // Like useWorkshop: a function is applied to the item as it is then.
              setItem((prev) => {
                const resolved = typeof updates === 'function' ? updates(prev) : updates;
                onUpdate?.(resolved);
                return { ...prev, ...resolved };
              });
            } : undefined}
          />
        </div>
      </PlanFieldsContext.Provider>
    </PlannerReadOnlyContext.Provider>
    </PlannerTextBurstContext.Provider>
  );
};

const slotRow = () => document.querySelector<HTMLElement>('[data-field-slots]');
const slot = (key: string) => document.querySelector<HTMLButtonElement>(`[data-field-slot="${key}"]`);
const slotKeys = () => [...document.querySelectorAll('[data-field-slot]')].map((el) => el.getAttribute('data-field-slot'));

const pickFile = (file: File) => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  fireEvent.change(input);
};

/** The text field cells of the card (notes and own text fields) with their state. */
const textCells = () => [...document.querySelectorAll<HTMLElement>('[data-field-state]')];
const textCell = (key: string) =>
  document.querySelector<HTMLElement>(key === 'notes' ? '[data-builtin-field="notes"]' : `[data-field-id="${key}"]`)!;
const editorOf = (key: string) => textCell(key).querySelector('textarea')!;

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  fakeUpload.mockClear();
  burst.begin.mockClear();
  burst.end.mockClear();
  device.mobile = false;
});

describe('BlockPreview — empty text fields in place', () => {
  it('gives editors an empty editor per empty text field, in panel order at its width, and slots only for links and files', () => {
    render(<Harness fields={[{ ...TEXT, width: 'half' }, LINK, FILE]} context={{ builtins: { notes: { width: 'half' } } }} />);
    expect(textCells().map((el) => [el.getAttribute('data-builtin-field') ?? el.getAttribute('data-field-id'), el.getAttribute('data-field-state'), el.getAttribute('data-width')])).toEqual([
      ['notes', 'ghost', 'half'],
      [TEXT.id, 'ghost', 'half'],
    ]);
    // The real editor with the placeholder („<Feldname> …“), named like the field.
    expect(editorOf('notes')).toHaveAttribute('placeholder', 'inline.placeholder');
    // With the block's title: „Notizen – „Begrüßung““ (a list of form fields tells the cards apart).
    expect(editorOf('notes')).toHaveAccessibleName('inline.fieldLabel');
    expect(editorOf(TEXT.id)).toHaveAccessibleName('inline.fieldLabel');
    // Hidden by CSS until the card is hovered or focused, keeping its space (index.css).
    expect(textCell(TEXT.id)).toHaveClass('card-text-field');
    expect(slotKeys()).toEqual([LINK.id, FILE.id]);
  });

  it('types into the empty editor without replacing it, without a label while typing and without opening the details', () => {
    const onUpdate = vi.fn();
    const onCardClick = vi.fn();
    render(<Harness onUpdate={onUpdate} onCardClick={onCardClick} />);
    const editor = editorOf(TEXT.id);

    fireEvent.click(editor);
    fireEvent.focus(editor);
    expect(textCell(TEXT.id)).toHaveAttribute('data-field-state', 'editing');
    expect(burst.begin).toHaveBeenLastCalledWith('b1', TEXT.id);
    fireEvent.change(editor, { target: { value: 'A' } });
    expect(onUpdate).toHaveBeenLastCalledWith({ fieldValues: { [TEXT.id]: 'A' } });
    fireEvent.change(editor, { target: { value: 'Alex' } });
    // Same textarea from the first click on; no label appears under the caret.
    expect(editorOf(TEXT.id)).toBe(editor);
    expect(within(textCell(TEXT.id)).queryByText('Ansprechperson')).toBeNull();
    expect(onCardClick).not.toHaveBeenCalled();

    fireEvent.blur(editor);
    expect(burst.end).toHaveBeenCalled();
    expect(textCell(TEXT.id)).toHaveAttribute('data-field-state', 'preview');
    expect(within(textCell(TEXT.id)).getByText('Ansprechperson')).toBeInTheDocument();
    expect(within(textCell(TEXT.id)).getByText('Alex')).toBeInTheDocument();
  });

  it('opens the card details from its body, never from a field', () => {
    const onCardClick = vi.fn();
    render(<Harness onCardClick={onCardClick} item={makeBlock({ id: 'b1', notes: 'Begrüßung' })} />);
    fireEvent.click(screen.getByText('Begrüßung'));
    fireEvent.click(editorOf(TEXT.id));
    expect(onCardClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('card'));
    expect(onCardClick).toHaveBeenCalledTimes(1);
  });

  it('stores only spaces as empty when the field is left, and shows its placeholder again', () => {
    const onUpdate = vi.fn();
    render(<Harness onUpdate={onUpdate} />);
    const editor = editorOf('notes');
    fireEvent.focus(editor);
    fireEvent.change(editor, { target: { value: '  \n ' } });
    fireEvent.blur(editor);
    expect(onUpdate).toHaveBeenLastCalledWith({ notes: '' });
    expect(textCell('notes')).toHaveAttribute('data-field-state', 'ghost');
    expect(editorOf('notes')).toBe(editor);
  });

  it('keeps the editor while a filled field is emptied, then becomes the empty editor again', () => {
    const onUpdate = vi.fn();
    render(<Harness onUpdate={onUpdate} item={makeBlock({ fieldValues: { [TEXT.id]: 'Alex' } })} />);

    fireEvent.click(screen.getByText('Alex'));
    const editor = editorOf(TEXT.id);
    expect(editor).toHaveFocus();
    // Opened from a value: the label stays.
    expect(within(textCell(TEXT.id)).getByText('Ansprechperson')).toBeInTheDocument();
    fireEvent.change(editor, { target: { value: '' } });
    expect(onUpdate).toHaveBeenLastCalledWith({ fieldValues: undefined });
    expect(editorOf(TEXT.id)).toBe(editor);

    fireEvent.blur(editor);
    expect(textCell(TEXT.id)).toHaveAttribute('data-field-state', 'ghost');
    expect(editorOf(TEXT.id)).toBe(editor);
  });

  it('limits own text fields to 100 000 characters, not the notes', () => {
    render(<Harness />);
    expect(editorOf(TEXT.id)).toHaveAttribute('maxlength', String(MAX_LONGTEXT_LENGTH));
    expect(editorOf('notes')).not.toHaveAttribute('maxlength');
  });

  it('marks a restricted field with its lock and describes its audience', () => {
    const RESTRICTED: PlanField = { ...TEXT, visibleTo: { personIds: ['p1'], teamIds: [] } };
    render(<Harness fields={[RESTRICTED]} context={{ fieldAudience: (field) => (field.visibleTo ? 'Sichtbar für Technik' : null) }} />);
    const cellEl = textCell(TEXT.id);
    expect(cellEl.querySelector('[data-field-lock]')).not.toBeNull();
    expect(editorOf(TEXT.id)).toHaveAccessibleDescription('Sichtbar für Technik');
    expect(textCell('notes').querySelector('[data-field-lock]')).toBeNull();
  });

  it('marks a focused field as untouched until something is typed (Ctrl+Z then undoes the planner)', () => {
    render(<Harness />);
    const editor = editorOf('notes');
    fireEvent.focus(editor);
    expect(editor).toHaveAttribute('data-untouched');
    fireEvent.change(editor, { target: { value: 'x' } });
    expect(editor).not.toHaveAttribute('data-untouched');
    fireEvent.change(editor, { target: { value: '' } });
    expect(editor).not.toHaveAttribute('data-untouched');
    fireEvent.blur(editor);
    expect(editor).not.toHaveAttribute('data-untouched');
    fireEvent.focus(editor);
    expect(editor).toHaveAttribute('data-untouched');
  });
});

describe('BlockPreview — accessible names of the text fields', () => {
  it('names a field after itself and the block („{{field}} – „{{title}}““), after itself alone without a title', () => {
    const { unmount } = render(<Harness fields={[TEXT]} item={makeBlock({ title: '' })} />);
    expect(editorOf('notes')).toHaveAccessibleName(/dialog\.notes$/);
    expect(editorOf(TEXT.id)).toHaveAccessibleName('Ansprechperson');
    unmount();
    render(<Harness fields={[TEXT]} item={makeBlock({ title: 'Antrag', notes: 'Text' })} />);
    expect(screen.getAllByRole('textbox', { name: 'inline.fieldLabel' })).toHaveLength(2);
    const de = JSON.parse(readFileSync(join(process.cwd(), 'public/locales/de/fields.json'), 'utf8'));
    const en = JSON.parse(readFileSync(join(process.cwd(), 'public/locales/en/fields.json'), 'utf8'));
    expect(de.inline.fieldLabel).toBe('{{field}} – „{{title}}“');
    expect(en.inline.fieldLabel).toBe('{{field}} – “{{title}}”');
  });
});

describe('BlockPreview — many empty text fields', () => {
  const many: PlanField[] = Array.from({ length: 4 }, (_, i) => ({ id: `t${i}`, name: `Feld ${i}`, type: 'longtext', width: 'half' }));

  it('lets more than two empty text fields share lines as short placeholders (the default pair stays as it is)', () => {
    const { unmount } = render(<Harness fields={[{ ...TEXT, width: 'half' }]} />);
    expect(document.querySelector('.field-cells-row')).not.toHaveClass('field-cells-row--compact-ghosts');
    expect(textCell(TEXT.id)).not.toHaveClass('card-text-field--compact');
    unmount();

    render(<Harness fields={many} item={makeBlock({ id: 'b1', fieldValues: { t0: 'Gefüllt' } })} />);
    expect(document.querySelector('.field-cells-row')).toHaveClass('field-cells-row--compact-ghosts');
    // Notes and three empty fields are compact placeholders (the CSS shortens ghosts only); the filled one keeps its cell.
    expect(textCells().filter((el) => el.classList.contains('card-text-field--compact') && el.getAttribute('data-field-state') === 'ghost')
      .map((el) => el.getAttribute('data-builtin-field') ?? el.getAttribute('data-field-id')))
      .toEqual(['notes', 't1', 't2', 't3']);
    expect(textCell('t0')).toHaveAttribute('data-field-state', 'preview');
    const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).toMatch(/\.field-cells-row--compact-ghosts > \.field-cell\.card-text-field--compact\[data-compact\] \{ flex: 1 1 7rem; width: auto; \}/);
    // Typed into from empty, the cell keeps its short size (nothing moves under the pointer).
    const ghost = textCell('t1');
    expect(ghost).toHaveAttribute('data-compact');
    const editor = ghost.querySelector('textarea')!;
    fireEvent.focus(editor);
    expect(textCell('t1')).toHaveAttribute('data-field-state', 'editing');
    expect(textCell('t1')).toHaveAttribute('data-compact');
    expect(textCell('t0')).not.toHaveAttribute('data-compact');
  });

  it('starts an unlabelled field beside a labelled one on the text line', () => {
    render(<Harness fields={[{ ...TEXT, width: 'half' }]} item={makeBlock({ id: 'b1', notes: 'Begrüßung' })} />);
    expect(textCell('notes').querySelector('.card-text-field-label')).not.toBeNull();
    expect(textCell('notes')).not.toHaveAttribute('data-unlabelled');
    expect(textCell(TEXT.id)).toHaveAttribute('data-unlabelled');
    const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).toMatch(/:has\(> \.card-text-field \.card-text-field-label\)\s*> \.card-text-field\[data-unlabelled\]:not\(\[data-width='full'\]\) \{ padding-top: 1rem; \}/);
  });
});

describe('BlockPreview — labels', () => {
  it('labels „Notizen“ as soon as the plan has own fields, on editable and read-only cards', () => {
    const { unmount } = render(<Harness item={makeBlock({ notes: 'Begrüßung' })} />);
    expect(within(textCell('notes')).getByText(/dialog\.notes$/)).toBeInTheDocument();
    unmount();

    render(<Harness readOnly item={makeBlock({ notes: 'Begrüßung' })} />);
    expect(within(textCell('notes')).getByText(/dialog\.notes$/)).toBeInTheDocument();
  });

  it('shows no „Notizen“ label without own fields', () => {
    const { unmount } = render(<Harness fields={[]} item={makeBlock({ notes: 'Begrüßung' })} />);
    expect(within(textCell('notes')).queryByText(/dialog\.notes$/)).toBeNull();
    unmount();
    render(<Harness readOnly fields={[]} item={makeBlock({ notes: 'Begrüßung' })} />);
    expect(within(textCell('notes')).queryByText(/dialog\.notes$/)).toBeNull();
  });
});

describe('BlockPreview — filled text fields', () => {
  it('are tab stops: keyboard focus opens the editor with the caret at the end', async () => {
    render(<Harness item={makeBlock({ notes: 'Begrüßung', title: '' })} />);
    const preview = screen.getByRole('textbox', { name: /dialog\.notes$/ });
    expect(preview.tagName).toBe('P');
    expect(preview).toHaveAttribute('tabindex', '0');
    expect(preview).toHaveAttribute('data-inline-text');

    act(() => preview.focus());
    const editor = editorOf('notes');
    expect(editor).toHaveFocus();
    await waitFor(() => expect(editor.selectionStart).toBe('Begrüßung'.length));
    expect(editor.selectionEnd).toBe('Begrüßung'.length);
  });

  it('Escape on a focused preview only leaves it; Enter or a character opens the editor', () => {
    render(<Harness item={makeBlock({ notes: 'Begrüßung', title: '' })} />);
    const preview = () => screen.getByRole('textbox', { name: /dialog\.notes$/ });
    // A pointer focus (e.g. a drag-select released outside) keeps the preview.
    fireEvent.pointerDown(preview());
    act(() => preview().focus());
    expect(preview().tagName).toBe('P');
    const escape = fireEvent.keyDown(preview(), { key: 'Escape' });
    expect(escape).toBe(false);
    expect(preview()).not.toHaveFocus();

    fireEvent.pointerDown(preview());
    act(() => preview().focus());
    fireEvent.keyDown(preview(), { key: ' ' });
    expect(editorOf('notes')).toHaveFocus();
  });
});

describe('BlockPreview — phones and read-only views', () => {
  it('shows only filled fields read-only, without empty editors, slots or editing', () => {
    render(
      <Harness
        readOnly
        item={makeBlock({ fieldValues: { [TEXT.id]: 'Alex', [LINK.id]: [{ url: 'https://example.org/a', label: 'Satzung' }] } })}
      />,
    );
    expect(slotRow()).toBeNull();
    expect(document.querySelector('[data-field-state]')).toBeNull();
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.getByText('Alex')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'link.open' });
    expect(link).toHaveAttribute('href', 'https://example.org/a');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('renders nothing read-only without values', () => {
    render(<Harness readOnly />);
    expect(screen.getByTestId('card')).toBeEmptyDOMElement();
  });

  it('keeps phones read-only on the card (the drawer edits)', () => {
    device.mobile = true;
    render(<Harness item={makeBlock({ notes: 'Begrüßung' })} />);
    expect(document.querySelector('[data-field-state]')).toBeNull();
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.getByText('Begrüßung')).toBeInTheDocument();
    expect(slotRow()).toBeNull();
  });
});

describe('BlockPreview — slots of empty link and file fields', () => {
  it('reserves a row that shows on hover and keyboard focus (always on touch screens)', () => {
    render(<Harness />);
    const row = slotRow()!;
    // Revealed by CSS only (no layout change): hover or focus anywhere in the card, never on paper.
    expect(row).toHaveClass('opacity-0', 'group-hover/item:opacity-100', 'group-focus-within/item:opacity-100', 'print:hidden');
    expect(row).toHaveClass('[@media(hover:none)]:opacity-100', 'item-field-slots');
    expect(row).toHaveAttribute('role', 'toolbar');
  });

  it('is one tab stop per card, named for its item; the arrow keys move between the slots', () => {
    const MORE: PlanField = { id: 'f-more', name: 'Mehr Links', type: 'link' };
    render(<Harness fields={[TEXT, LINK, MORE, FILE]} item={makeBlock({ id: 'b1', title: 'TOP 3' })} />);
    expect(slotRow()).toHaveAccessibleName('slot.groupFor');
    const first = slot(LINK.id)!;
    expect(first.tagName).toBe('BUTTON');
    expect(first).toHaveAttribute('tabindex', '0');
    expect(slot(MORE.id)).toHaveAttribute('tabindex', '-1');
    expect(slot(FILE.id)).toHaveAttribute('tabindex', '-1');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(slot(MORE.id)).toHaveFocus();
    expect(slot(MORE.id)).toHaveAttribute('tabindex', '0');
    expect(first).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(slot(MORE.id)!, { key: 'End' });
    expect(slot(FILE.id)).toHaveFocus();
    fireEvent.keyDown(slot(FILE.id)!, { key: 'ArrowRight' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(slot(FILE.id)).toHaveFocus();
  });

  it('names each slot for its field', () => {
    render(<Harness />);
    expect(slot(LINK.id)).toHaveAccessibleName('slot.addLink');
    expect(slot(FILE.id)).toHaveAccessibleName('slot.addFile');
    expect(slot(LINK.id)).toHaveTextContent('Unterlagen…');
  });

  it('shows filled fields instead of their slots', () => {
    render(<Harness item={makeBlock({ notes: 'Begrüßung', fieldValues: { [TEXT.id]: 'Alex', [LINK.id]: [{ url: 'https://example.org' }] } })} />);
    expect(slotKeys()).toEqual([FILE.id]);
    expect(screen.getByText('Begrüßung')).toBeInTheDocument();
    expect(screen.getByText('Alex')).toBeInTheDocument();
    expect(screen.getByText('Ansprechperson')).toBeInTheDocument();
  });

  it('offers no file slot while uploads are off', () => {
    render(<Harness context={{ upload: undefined, maxUploadBytes: 0 }} />);
    expect(slotKeys()).toEqual([LINK.id]);
  });
});

const cell = (selector: string) => document.querySelector<HTMLElement>(selector);

describe('BlockPreview — „Material“ is an own field (wave 6)', () => {
  const MATERIAL: PlanField = { id: 'material-field', name: 'Material', type: 'longtext', width: 'half' };

  it('has no built-in material cell or slot', () => {
    render(<Harness fields={[]} item={makeBlock({ notes: 'Begrüßung' })} />);
    expect(slot('material')).toBeNull();
    expect(cell('[data-builtin-field="material"]')).toBeNull();
    // Notes alone take the whole width (automatic).
    expect(cell('[data-builtin-field="notes"]')).toHaveAttribute('data-width', 'full');
  });

  it('shows converted material like any own text field, with its name and width', () => {
    render(
      <Harness
        readOnly
        fields={[MATERIAL]}
        context={{ builtins: { notes: { width: 'half' } } }}
        item={makeBlock({ notes: 'Begrüßung', fieldValues: { [MATERIAL.id]: 'Stimmkarten' } })}
      />,
    );
    expect(screen.getByText('Stimmkarten')).toBeInTheDocument();
    expect(screen.getByText('Material')).toBeInTheDocument();
    expect(cell('[data-builtin-field="notes"]')).toHaveAttribute('data-width', 'half');
    expect(cell(`[data-field-id="${MATERIAL.id}"]`)).toHaveAttribute('data-width', 'half');
  });
});

describe('BlockPreview — widths', () => {
  it('keeps the look without widths: one wrapping row, notes and text across, links as wide as their content', () => {
    const LONG: PlanField = { id: 'f-long', name: 'Antragstext', type: 'longtext' };
    render(
      <Harness
        readOnly
        fields={[TEXT, LONG, LINK]}
        item={makeBlock({
          notes: 'Begrüßung',
          fieldValues: { [TEXT.id]: 'Alex', [LONG.id]: 'Der Vorstand möge beschließen …', [LINK.id]: [{ url: 'https://example.org' }] },
        })}
      />,
    );
    const root = screen.getByTestId('card').firstElementChild!;
    expect(root).toHaveClass('field-cells');
    const row = root.querySelector('.field-cells-row')!;
    expect(row).toHaveClass('flex', 'flex-wrap');
    expect([...row.children].map((el) => [el.getAttribute('data-builtin-field') ?? el.getAttribute('data-field-id'), el.getAttribute('data-width')])).toEqual([
      ['notes', 'full'],
      [TEXT.id, 'full'],
      [LONG.id, 'full'],
      [LINK.id, 'content'],
    ]);
  });

  it('uses the chosen widths of own fields and the notes', () => {
    render(
      <Harness
        readOnly
        fields={[{ ...TEXT, width: 'third' }, { ...LINK, width: 'full' }]}
        context={{ builtins: { notes: { width: 'half' } } }}
        item={makeBlock({
          notes: 'Begrüßung',
          fieldValues: { [TEXT.id]: 'Alex', [LINK.id]: [{ url: 'https://example.org' }] },
        })}
      />,
    );
    expect(cell('[data-builtin-field="notes"]')).toHaveAttribute('data-width', 'half');
    expect(cell(`[data-field-id="${TEXT.id}"]`)).toHaveAttribute('data-width', 'third');
    expect(cell(`[data-field-id="${LINK.id}"]`)).toHaveAttribute('data-width', 'full');
  });

  it('stacks everything in narrow rooms', () => {
    render(
      <PlanFieldsContext.Provider value={{ ...DEFAULT_PLAN_FIELDS, fields: [{ ...TEXT, width: 'half' }], builtins: { notes: { width: 'half' } } }}>
        <PlannerReadOnlyContext.Provider value>
          <BlockPreview stackFields item={makeBlock({ notes: 'Begrüßung', fieldValues: { [TEXT.id]: 'Alex' } })} />
        </PlannerReadOnlyContext.Provider>
      </PlanFieldsContext.Provider>,
    );
    expect(document.querySelector('.field-cells-row')).toHaveClass('field-cells-row--stacked');
  });

  it('makes empty text fields in narrow rooms short placeholders that share a line', () => {
    render(<Harness stackFields fields={[{ ...TEXT, width: 'half' }]} item={makeBlock({ id: 'b1', notes: 'Begrüßung' })} />);
    expect(document.querySelector('.field-cells-row')).toHaveClass('field-cells-row--stacked');
    expect(textCell(TEXT.id)).toHaveAttribute('data-field-state', 'ghost');
    expect(textCell(TEXT.id)).toHaveClass('card-text-field--compact');
  });
});
describe('BlockPreview — links', () => {
  it('adds a checked link from its slot', async () => {
    const onUpdate = vi.fn();
    const onCardClick = vi.fn();
    render(<Harness onUpdate={onUpdate} onCardClick={onCardClick} />);

    fireEvent.click(slot(LINK.id)!);
    const form = await screen.findByRole('form', { name: 'link.addTo' });
    const url = within(form).getByLabelText('link.urlLabel');
    fireEvent.change(url, { target: { value: 'javascript:alert(1)' } });
    fireEvent.submit(form);
    expect(within(form).getByRole('alert')).toHaveTextContent('link.invalid');
    expect(onUpdate).not.toHaveBeenCalled();

    fireEvent.change(url, { target: { value: 'example.org/satzung' } });
    fireEvent.change(within(form).getByLabelText('link.labelLabel'), { target: { value: ' Satzung ' } });
    fireEvent.submit(form);
    expect(onUpdate).toHaveBeenLastCalledWith({ fieldValues: { [LINK.id]: [{ url: 'https://example.org/satzung', label: 'Satzung' }] } });
    expect(await screen.findByRole('link', { name: 'link.open' })).toHaveAttribute('href', 'https://example.org/satzung');
    expect(onCardClick).not.toHaveBeenCalled();
  });

  it('never renders other schemes than http(s) as links (data from the server or a snapshot)', () => {
    const { container } = render(
      <Harness
        readOnly
        item={makeBlock({ fieldValues: { [LINK.id]: [{ url: 'javascript:alert(1)', label: 'Agenda' }, { url: 'https://a.de', label: 'A' }] } })}
      />,
    );
    expect([...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://a.de']);
    expect(screen.queryByText('Agenda')).toBeNull();
  });

  it('shows a stray unsafe link as plain text (defence in depth)', () => {
    render(<LinkFieldValue fieldName="Links" links={[{ url: 'javascript:alert(1)', label: 'Agenda' }]} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Agenda').closest('a')).toBeNull();
  });

  it('removes a link', () => {
    const onUpdate = vi.fn();
    render(<Harness onUpdate={onUpdate} item={makeBlock({ fieldValues: { [LINK.id]: [{ url: 'https://a.de' }, { url: 'https://b.de' }] } })} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'link.remove' })[0]);
    expect(onUpdate).toHaveBeenLastCalledWith({ fieldValues: { [LINK.id]: [{ url: 'https://b.de' }] } });
  });
});

describe('BlockPreview — files', () => {
  it('links each file to its download, with name and size', () => {
    render(<Harness item={makeBlock({ fieldValues: { [FILE.id]: [PDF] } })} />);
    const chip = screen.getByRole('link', { name: 'file.download' });
    expect(chip).toHaveAttribute('href', `/api/sessions/s1/attachments/${PDF.attachmentId}`);
    expect(chip).toHaveAttribute('download', 'Antrag.pdf');
    expect(chip).toHaveTextContent('Antrag.pdf');
    expect(chip).toHaveTextContent('47 KB');
    expect(screen.getByRole('list', { name: 'Anhänge' })).toHaveAttribute('data-file-drop-zone');
  });

  it('shows only the names where files cannot be downloaded (snapshot)', () => {
    render(<Harness readOnly context={{ attachmentHref: () => null }} item={makeBlock({ fieldValues: { [FILE.id]: [PDF] } })} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Antrag.pdf').closest('span[title]')).toHaveAttribute('title', 'file.snapshotOnly');
  });

  it('uploads a picked file and appends it to the field', async () => {
    const onUpdate = vi.fn();
    const onCardClick = vi.fn();
    render(<Harness onUpdate={onUpdate} onCardClick={onCardClick} />);

    fireEvent.click(slot(FILE.id)!);
    expect(onCardClick).not.toHaveBeenCalled();
    pickFile(new File(['%PDF'], 'Antrag.pdf', { type: 'application/pdf' }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({
      fieldValues: { [FILE.id]: [expect.objectContaining({ name: 'Antrag.pdf', attachmentId: 'z9Y8x7W6v5U4t3S2' })] },
    }));
    expect(fakeUpload).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('link', { name: 'file.download' })).toBeInTheDocument();
  });

  it('keeps every file when several uploads finish before the next render', async () => {
    const FILE_B: PlanField = { id: 'f-file-b', name: 'Anhänge B', type: 'file' };
    const resolvers: Array<() => void> = [];
    const upload = vi.fn((file: File) => new Promise<AttachmentRef>((resolve) => {
      resolvers.push(() => resolve({ attachmentId: `${file.name[0]}000000000000000`, name: file.name, size: file.size, mime: 'application/pdf' }));
    }));
    const onUpdate = vi.fn();
    render(<Harness fields={[FILE, FILE_B]} onUpdate={onUpdate} context={{ upload }} />);
    fireEvent.click(slot(FILE.id)!);
    pickFile(new File(['%PDF'], 'a.pdf'));
    fireEvent.click(slot(FILE_B.id)!);
    pickFile(new File(['%PDF'], 'b.pdf'));
    expect(upload).toHaveBeenCalledTimes(2);
    // Both finish in the same tick, before React renders again.
    await act(async () => {
      resolvers.forEach((resolve) => resolve());
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'file.download' })).toHaveLength(2));
    expect(onUpdate).toHaveBeenLastCalledWith({
      fieldValues: {
        [FILE.id]: [expect.objectContaining({ name: 'a.pdf' })],
        [FILE_B.id]: [expect.objectContaining({ name: 'b.pdf' })],
      },
    });
  });

  it('checks type and size before uploading', () => {
    render(<Harness context={{ maxUploadBytes: 3 }} />);
    fireEvent.click(slot(FILE.id)!);
    pickFile(new File(['<svg/>'], 'bild.svg'));
    expect(toast.error).toHaveBeenLastCalledWith('upload.typeNotAllowed', { description: 'upload.allowedTypes' });
    pickFile(new File(['%PDF-1.4'], 'gross.pdf'));
    expect(toast.error).toHaveBeenLastCalledWith('upload.tooLarge');
    expect(fakeUpload).not.toHaveBeenCalled();
  });
});

describe('BlockPreview — uploads through the API', () => {
  let api: FakeApi;
  let sessionId: string;

  const renderWithApi = (onUpdate = vi.fn()) => {
    const limits = api.authState().limits!;
    render(
      <Harness
        onUpdate={onUpdate}
        context={{
          attachmentHref: (ref) => sessionAttachmentUrl(sessionId, ref.attachmentId),
          upload: (file) => uploadAttachment(sessionId, file),
          maxUploadBytes: limits.attachmentMaxBytes,
        }}
      />,
    );
    return onUpdate;
  };

  beforeEach(() => {
    api = createFakeApi({ users: [{ id: 1, name: 'Olga' }], attachmentMaxBytes: 1024 });
    sessionId = api.addSession({ ownerId: 1 }).id;
    setCsrfToken(api.loginAs(1));
    api.install();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setCsrfToken(null);
  });

  it('stores the file with the session and keeps its reference', async () => {
    const onUpdate = renderWithApi();
    fireEvent.click(slot(FILE.id)!);
    pickFile(new File(['%PDF-1.4'], 'Antrag.pdf', { type: 'application/pdf' }));

    await waitFor(() => expect(api.attachments.get(sessionId)).toHaveLength(1));
    const stored = api.attachments.get(sessionId)![0];
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({
      fieldValues: { [FILE.id]: [{ attachmentId: stored.attachmentId, name: 'Antrag.pdf', size: 8, mime: 'application/pdf' }] },
    }));
    expect(await screen.findByRole('link', { name: 'file.download' })).toHaveAttribute(
      'href',
      `/api/sessions/${sessionId}/attachments/${stored.attachmentId}`,
    );
  });

  it('uses the limit of the auth state and reports what the server refuses', async () => {
    const onUpdate = renderWithApi();
    fireEvent.click(slot(FILE.id)!);
    pickFile(new File(['x'.repeat(2048)], 'gross.pdf'));
    expect(toast.error).toHaveBeenLastCalledWith('upload.tooLarge');
    expect(api.requestsTo('POST', /attachments$/)).toHaveLength(0);

    api.fail({ method: 'POST', path: /attachments$/, status: 422, fields: { file: 'Das Kontingent ist erschöpft.' } });
    pickFile(new File(['%PDF'], 'voll.pdf'));
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('upload.rejected', { description: 'Das Kontingent ist erschöpft.' }));

    api.fail({ method: 'POST', path: /attachments$/, status: 413 });
    pickFile(new File(['%PDF'], 'proxy.pdf'));
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('upload.tooLarge'));

    api.fail({ method: 'POST', path: /attachments$/, network: 'before' });
    pickFile(new File(['%PDF'], 'offline.pdf'));
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('upload.network'));
    await act(async () => {});
    expect(onUpdate).not.toHaveBeenCalled();
  });
});
