/**
 * BlockPreview — the fields on a card: the slot row of empty fields (hover /
 * focus reveal, read-only, click puts the cursor into the field), link and
 * file values, and uploads through the (fake) API with their checks.
 */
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
  type PlanBuiltinFields,
  type PlanFieldsContextValue,
} from '@/modules/planner/planFields';
import { PlannerReadOnlyContext } from '@/modules/planner/plannerReadOnly';
import { setCsrfToken } from '@/lib/api/client';
import { sessionAttachmentUrl, uploadAttachment } from '@/lib/api/attachments';
import type { AttachmentRef, PlanField, WorkshopItem } from '@/types/workshop';
import { createFakeApi, type FakeApi } from './fake-api';
import { makeBlock } from './test-helpers';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }) }));

const TEXT: PlanField = { id: 'f-text', name: 'Ansprechperson', type: 'text' };
const LINK: PlanField = { id: 'f-link', name: 'Unterlagen', type: 'link' };
const FILE: PlanField = { id: 'f-file', name: 'Anhänge', type: 'file' };
const PDF: AttachmentRef = { attachmentId: 'a1B2c3D4e5F6g7H8', name: 'Antrag.pdf', size: 48213, mime: 'application/pdf' };
/** Material switched on: most tests below are about every built-in field. */
const MATERIAL_ON: PlanBuiltinFields = { notes: {}, material: { enabled: true } };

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
}

/** A card around the preview that keeps the item in state, like the planner does. */
const Harness = ({ item: initial = makeBlock({ id: 'b1' }), fields = [TEXT, LINK, FILE], readOnly = false, context, onUpdate, onCardClick, editable = true }: HarnessProps) => {
  const [item, setItem] = useState(initial);
  return (
    <PlannerReadOnlyContext.Provider value={readOnly}>
      <PlanFieldsContext.Provider
        value={{
          ...DEFAULT_PLAN_FIELDS,
          fields,
          builtins: MATERIAL_ON,
          attachmentHref: (ref) => `/api/sessions/s1/attachments/${ref.attachmentId}`,
          upload: fakeUpload,
          maxUploadBytes: 10 * 1024 * 1024,
          ...context,
        }}
      >
        <div className="group/item" data-testid="card" onClick={onCardClick}>
          <BlockPreview
            item={item}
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

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  fakeUpload.mockClear();
});

describe('BlockPreview — empty-field slots', () => {
  it('reserves a row with a slot per empty field that shows on hover and keyboard focus', () => {
    render(<Harness />);
    expect(slotKeys()).toEqual(['notes', 'material', TEXT.id, LINK.id, FILE.id]);
    const row = slotRow()!;
    // Revealed by CSS only (no layout change): hover or focus anywhere in the card, never on paper.
    expect(row).toHaveClass('opacity-0', 'group-hover/item:opacity-100', 'group-focus-within/item:opacity-100', 'print:hidden');
    expect(row).toHaveClass('item-field-slots');
    expect(row).toHaveAttribute('role', 'toolbar');
  });

  it('is one tab stop per card, named for its item; the arrow keys move between the slots', () => {
    render(<Harness item={makeBlock({ id: 'b1', title: 'TOP 3' })} />);
    expect(slotRow()).toHaveAccessibleName('slot.groupFor');
    const notes = slot('notes')!;
    expect(notes.tagName).toBe('BUTTON');
    expect(notes).toHaveAttribute('tabindex', '0');
    expect(slot('material')).toHaveAttribute('tabindex', '-1');
    expect(slot(FILE.id)).toHaveAttribute('tabindex', '-1');
    notes.focus();
    expect(notes).toHaveFocus();
    fireEvent.keyDown(notes, { key: 'ArrowRight' });
    expect(slot('material')).toHaveFocus();
    expect(slot('material')).toHaveAttribute('tabindex', '0');
    expect(notes).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(slot('material')!, { key: 'End' });
    expect(slot(FILE.id)).toHaveFocus();
    fireEvent.keyDown(slot(FILE.id)!, { key: 'ArrowRight' });
    expect(notes).toHaveFocus();
    fireEvent.keyDown(notes, { key: 'ArrowLeft' });
    expect(slot(FILE.id)).toHaveFocus();
  });

  it('names each slot for its field', () => {
    render(<Harness />);
    expect(slot(TEXT.id)).toHaveAccessibleName('slot.addText');
    expect(slot(LINK.id)).toHaveAccessibleName('slot.addLink');
    expect(slot(FILE.id)).toHaveAccessibleName('slot.addFile');
    // The field name is the slot's text: "<Feldname>…".
    expect(slot(TEXT.id)).toHaveTextContent('Ansprechperson…');
  });

  it('shows filled fields instead of their slots', () => {
    render(<Harness item={makeBlock({ notes: 'Begrüßung', fieldValues: { [TEXT.id]: 'Alex' } })} />);
    expect(slotKeys()).toEqual(['material', LINK.id, FILE.id]);
    expect(screen.getByText('Begrüßung')).toBeInTheDocument();
    expect(screen.getByText('Alex')).toBeInTheDocument();
    expect(screen.getByText('Ansprechperson')).toBeInTheDocument();
  });

  it('offers no file slot while uploads are off', () => {
    render(<Harness context={{ upload: undefined, maxUploadBytes: 0 }} />);
    expect(slotKeys()).toEqual(['notes', 'material', TEXT.id, LINK.id]);
  });

  it('shows only filled fields when read-only, without slots or editing', () => {
    render(
      <Harness
        readOnly
        item={makeBlock({ fieldValues: { [TEXT.id]: 'Alex', [LINK.id]: [{ url: 'https://example.org/a', label: 'Satzung' }] } })}
      />,
    );
    expect(slotRow()).toBeNull();
    expect(screen.getByText('Alex')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'link.open' });
    expect(link).toHaveAttribute('href', 'https://example.org/a');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders nothing read-only without values', () => {
    render(<Harness readOnly />);
    expect(screen.getByTestId('card')).toBeEmptyDOMElement();
  });
});

const cell = (selector: string) => document.querySelector<HTMLElement>(selector);

describe('BlockPreview — material switched off (the default)', () => {
  it('neither shows stored material nor offers its slot; the value stays in the item', () => {
    const onUpdate = vi.fn();
    render(
      <Harness
        context={{ builtins: DEFAULT_PLAN_BUILTINS }}
        item={makeBlock({ notes: 'Begrüßung', material: 'Stimmkarten' })}
        onUpdate={onUpdate}
      />,
    );
    expect(screen.queryByText('Stimmkarten')).toBeNull();
    expect(slot('material')).toBeNull();
    expect(slotKeys()).toEqual([TEXT.id, LINK.id, FILE.id]);
    // Notes alone take the whole width (automatic).
    expect(cell('[data-builtin-field="notes"]')).toHaveAttribute('data-width', 'full');
    expect(cell('[data-builtin-field="material"]')).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('shows the stored material again once it is switched on', () => {
    const item = makeBlock({ notes: 'Begrüßung', material: 'Stimmkarten' });
    const { unmount } = render(<Harness context={{ builtins: DEFAULT_PLAN_BUILTINS }} item={item} readOnly />);
    expect(screen.queryByText('Stimmkarten')).toBeNull();
    unmount();
    render(<Harness context={{ builtins: MATERIAL_ON }} item={item} readOnly />);
    expect(screen.getByText('Stimmkarten')).toBeInTheDocument();
  });

  it('renders nothing for an item with only hidden material when read-only', () => {
    render(<Harness context={{ builtins: DEFAULT_PLAN_BUILTINS }} readOnly item={makeBlock({ material: 'Stimmkarten' })} />);
    expect(screen.getByTestId('card')).toBeEmptyDOMElement();
  });
});

describe('BlockPreview — widths', () => {
  it('keeps today\'s look without widths: one wrapping row, notes | material as halves, text as wide as its content, long text across', () => {
    const LONG: PlanField = { id: 'f-long', name: 'Antragstext', type: 'longtext' };
    render(
      <Harness
        readOnly
        fields={[TEXT, LONG, LINK]}
        item={makeBlock({
          notes: 'Begrüßung',
          material: 'Stimmkarten',
          fieldValues: { [TEXT.id]: 'Alex', [LONG.id]: 'Der Vorstand möge beschließen …', [LINK.id]: [{ url: 'https://example.org' }] },
        })}
      />,
    );
    const root = screen.getByTestId('card').firstElementChild!;
    expect(root).toHaveClass('field-cells');
    const row = root.querySelector('.field-cells-row')!;
    expect(row).toHaveClass('flex', 'flex-wrap');
    expect([...row.children].map((el) => [el.getAttribute('data-builtin-field') ?? el.getAttribute('data-field-id'), el.getAttribute('data-width')])).toEqual([
      ['notes', 'half'],
      ['material', 'half'],
      [TEXT.id, 'content'],
      [LONG.id, 'full'],
      [LINK.id, 'content'],
    ]);
    // Material at the end of its half (CSS moves it back to the start on narrow cards).
    expect(cell('[data-builtin-field="material"]')).toHaveAttribute('data-align', 'end');
  });

  it('uses the chosen widths of own fields, notes and material', () => {
    render(
      <Harness
        readOnly
        fields={[{ ...TEXT, width: 'third' }, { ...LINK, width: 'full' }]}
        context={{ builtins: { notes: { width: 'half' }, material: { enabled: true, width: 'third' } } }}
        item={makeBlock({
          notes: 'Begrüßung',
          material: 'Stimmkarten',
          fieldValues: { [TEXT.id]: 'Alex', [LINK.id]: [{ url: 'https://example.org' }] },
        })}
      />,
    );
    expect(cell('[data-builtin-field="notes"]')).toHaveAttribute('data-width', 'half');
    expect(cell('[data-builtin-field="material"]')).toHaveAttribute('data-width', 'third');
    // A chosen width: material starts at the left like every other field.
    expect(cell('[data-builtin-field="material"]')).not.toHaveAttribute('data-align');
    expect(cell(`[data-field-id="${TEXT.id}"]`)).toHaveAttribute('data-width', 'third');
    expect(cell(`[data-field-id="${LINK.id}"]`)).toHaveAttribute('data-width', 'full');
  });

  it('stacks everything in narrow rooms', () => {
    render(
      <PlanFieldsContext.Provider value={{ ...DEFAULT_PLAN_FIELDS, fields: [{ ...TEXT, width: 'half' }], builtins: MATERIAL_ON }}>
        <PlannerReadOnlyContext.Provider value>
          <BlockPreview stackFields item={makeBlock({ notes: 'Begrüßung', material: 'Stimmkarten', fieldValues: { [TEXT.id]: 'Alex' } })} />
        </PlannerReadOnlyContext.Provider>
      </PlanFieldsContext.Provider>,
    );
    expect(document.querySelector('.field-cells-row')).toHaveClass('flex-col');
    expect(document.querySelector('.field-cells-row')).not.toHaveClass('flex-wrap');
    expect(cell('[data-builtin-field="material"]')).not.toHaveAttribute('data-align');
  });
});

describe('BlockPreview — click puts the cursor into the field', () => {
  it('opens the notes in place, focused, without opening the details', () => {
    const onUpdate = vi.fn();
    const onCardClick = vi.fn();
    render(<Harness onUpdate={onUpdate} onCardClick={onCardClick} />);

    fireEvent.click(slot('notes')!);
    // Named like the field (the i18n key here: no translations are loaded in tests).
    const editor = screen.getByRole('textbox', { name: /dialog\.notes$/ });
    expect(editor).toHaveFocus();
    expect(onCardClick).not.toHaveBeenCalled();

    fireEvent.change(editor, { target: { value: 'Begrüßung' } });
    expect(onUpdate).toHaveBeenLastCalledWith({ notes: 'Begrüßung' });
    expect(slotKeys()).not.toContain('notes');
  });

  it('opens an own text field and returns to its slot when left empty', () => {
    const onUpdate = vi.fn();
    render(<Harness onUpdate={onUpdate} />);

    fireEvent.click(slot(TEXT.id)!);
    const editor = screen.getByRole('textbox', { name: 'Ansprechperson' });
    expect(editor).toHaveFocus();
    fireEvent.change(editor, { target: { value: 'Alex' } });
    expect(onUpdate).toHaveBeenLastCalledWith({ fieldValues: { [TEXT.id]: 'Alex' } });

    fireEvent.change(editor, { target: { value: '' } });
    expect(onUpdate).toHaveBeenLastCalledWith({ fieldValues: undefined });
    fireEvent.blur(editor);
    expect(slot(TEXT.id)).not.toBeNull();
  });
});

describe('BlockPreview — editing filled fields', () => {
  it('keeps the editor in place while a filled field is emptied, then shows the slot again', () => {
    const onUpdate = vi.fn();
    render(<Harness onUpdate={onUpdate} item={makeBlock({ fieldValues: { [TEXT.id]: 'Alex' } })} />);

    fireEvent.click(screen.getByText('Alex'));
    const editor = screen.getByRole('textbox', { name: 'Ansprechperson' });
    fireEvent.change(editor, { target: { value: '' } });
    expect(onUpdate).toHaveBeenLastCalledWith({ fieldValues: undefined });
    expect(screen.getByRole('textbox', { name: 'Ansprechperson' })).toBe(editor);
    expect(slot(TEXT.id)).toBeNull();

    fireEvent.blur(editor);
    expect(slot(TEXT.id)).not.toBeNull();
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
