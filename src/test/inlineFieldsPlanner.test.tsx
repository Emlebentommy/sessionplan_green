/**
 * Text fields written to on the card in the real planner (R3): a new
 * session's „Notizen“ and „Regie“ are empty editors in place; typing saves
 * without opening anything; Escape only leaves the field; Ctrl+Z takes back a
 * whole burst; someone else's save or a persons change by the server while
 * typing raises no banner; viewers get no editors.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import type { Person, PlanField, WorkshopData } from '@/types/workshop';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { GUEST_ID, OWNER_ID, serveSession, stopServing, type ServeSessionOptions, type ServedSession } from './planner-session';

// Counts how often each block card renders (typing into one card renders that card only).
const cardRenders = vi.hoisted(() => new Map<string, number>());
vi.mock('@/modules/timeline/BlockCard', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/modules/timeline/BlockCard')>();
  const BlockCard = (props: Parameters<typeof original.BlockCard>[0]) => {
    cardRenders.set(props.item.id, (cardRenders.get(props.item.id) ?? 0) + 1);
    return createElement(original.BlockCard, props);
  };
  return { ...original, BlockCard };
});

const REGIE: PlanField = { id: 'text-field', name: 'Regie', type: 'longtext', width: 'half' };

/** The defaults of a new session: „Notizen“ and „Regie“, each half width. */
const newSessionPlan = () => makeWorkshop({
  builtinFields: { notes: { width: 'half' } },
  fields: [REGIE],
  persons: [{ id: 'p-olga', name: 'Olga', color: '#111111', userId: OWNER_ID }],
  items: [makeBlock({ id: 'b1', title: 'Begrüßung', notes: '' }), makeBlock({ id: 'b2', title: 'Pause', duration: 10 })],
});

const open = (data: WorkshopData, options?: ServeSessionOptions) => {
  const served = serveSession(data, options);
  render(
    <AuthProvider initialState={served.api.authState()}>
      <MemoryRouter initialEntries={['/s']}>
        <Toaster />
        <Routes>
          <Route path="/" element={<p>Übersicht</p>} />
          <Route path="/s" element={<WorkshopPlanner source={served.source} />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
  return served;
};

const card = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!;
const cellOf = (id: string, key: string) =>
  card(id).querySelector<HTMLElement>(key === 'notes' ? '[data-builtin-field="notes"]' : `[data-field-id="${key}"]`)!;
const editorOf = (id: string, key: string) => cellOf(id, key).querySelector('textarea')!;
const serverData = (served: ServedSession) => served.api.sessions.get(served.sessionId)!.data;
const serverItem = (served: ServedSession, id: string) => serverData(served).items.find((item) => item.id === id)!;
const typeInto = (editor: HTMLTextAreaElement, value: string) => {
  act(() => editor.focus());
  fireEvent.change(editor, { target: { value } });
};
const noConflictBanner = () => expect(screen.queryByText('planner.incomingUpdateBanner')).toBeNull();

describe('text fields on cards in the planner', () => {
  beforeEach(() => {
    clearAllStorage();
    window.history.replaceState(null, '', '/');
  });
  afterEach(stopServing);

  it('offers „Notizen“ and „Regie“ of a new session in place, half width each, and saves what is typed', async () => {
    const served = open(newSessionPlan());
    await screen.findByDisplayValue('Begrüßung');
    expect(cellOf('b1', 'notes')).toHaveAttribute('data-field-state', 'ghost');
    expect(cellOf('b1', 'notes')).toHaveAttribute('data-width', 'half');
    expect(cellOf('b1', REGIE.id)).toHaveAttribute('data-field-state', 'ghost');
    expect(cellOf('b1', REGIE.id)).toHaveAttribute('data-width', 'half');
    // The card is the hover scope that shows them.
    expect(card('b1')).toHaveClass('group/item');

    typeInto(editorOf('b1', REGIE.id), 'Licht an');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(serverItem(served, 'b1').fieldValues).toEqual({ [REGIE.id]: 'Licht an' }), { timeout: 4000 });
  });

  it('leaves a field with Escape without closing the session; Enter in it adds no block', async () => {
    open(newSessionPlan());
    await screen.findByDisplayValue('Begrüßung');
    const editor = editorOf('b1', 'notes');
    typeInto(editor, 'Erste Zeile');
    fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' });
    expect(document.querySelectorAll('[data-item-id]')).toHaveLength(2);

    fireEvent.keyDown(editor, { key: 'Escape', code: 'Escape' });
    expect(editor).not.toHaveFocus();
    expect(screen.queryByText('Übersicht')).toBeNull();
    // Filled now: the formatted preview, a tab stop; Escape there leaves it too.
    const preview = cellOf('b1', 'notes').querySelector<HTMLElement>('[data-inline-text]')!;
    expect(preview.tagName).toBe('P');
    fireEvent.pointerDown(preview);
    act(() => preview.focus());
    fireEvent.keyDown(preview, { key: 'Escape', code: 'Escape' });
    expect(screen.queryByText('Übersicht')).toBeNull();

    // A second Escape outside any field keeps the session open: Escape never closes it (✕ does).
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByText('Übersicht')).toBeNull();
    expect(screen.getByDisplayValue('Begrüßung')).toBeInTheDocument();
  });

  it('takes back a whole burst of typing with one Ctrl+Z after leaving the field', async () => {
    open(newSessionPlan());
    await screen.findByDisplayValue('Begrüßung');
    const editor = editorOf('b1', REGIE.id);
    act(() => editor.focus());
    for (const value of ['L', 'Li', 'Lic', 'Lich', 'Licht', 'Licht ', 'Licht a', 'Licht an']) {
      fireEvent.change(editor, { target: { value } });
    }
    act(() => editor.blur());
    expect(cellOf('b1', REGIE.id)).toHaveAttribute('data-field-state', 'preview');
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    await waitFor(() => expect(cellOf('b1', REGIE.id)).toHaveAttribute('data-field-state', 'ghost'));
    expect(editorOf('b1', REGIE.id).value).toBe('');
  });

  it('raises no banner while typing when someone else changes another block, and saves both', async () => {
    const served = open(newSessionPlan());
    await screen.findByDisplayValue('Begrüßung');
    typeInto(editorOf('b1', 'notes'), 'Willkommen');
    const next = structuredClone(serverData(served));
    next.items[1].title = 'Kaffeepause';
    served.api.editSessionAs(served.sessionId, GUEST_ID, next);

    await waitFor(() => expect(serverItem(served, 'b1').notes).toBe('Willkommen'), { timeout: 5000 });
    expect(serverItem(served, 'b2').title).toBe('Kaffeepause');
    expect(await screen.findByDisplayValue('Kaffeepause')).toBeInTheDocument();
    noConflictBanner();
  });

  it('takes over a person the server adds for a new share while typing, without a banner', async () => {
    const served = open(newSessionPlan());
    await screen.findByDisplayValue('Begrüßung');
    typeInto(editorOf('b1', REGIE.id), 'Mikro 2');
    const alex: Person = { id: 'p-alex', name: 'Alex', color: '#222222', userId: GUEST_ID };
    served.api.editSessionAs(served.sessionId, OWNER_ID, { ...structuredClone(serverData(served)), persons: [...serverData(served).persons, alex] });

    await waitFor(() => expect(serverItem(served, 'b1').fieldValues).toEqual({ [REGIE.id]: 'Mikro 2' }), { timeout: 5000 });
    expect(serverData(served).persons.map((person) => person.id)).toEqual(['p-olga', 'p-alex']);
    noConflictBanner();
  });

  it('renders only the card being typed into (memoized timeline rows)', async () => {
    const plan = newSessionPlan();
    plan.items = Array.from({ length: 8 }, (_, i) => makeBlock({ id: `b${i}`, title: `Block ${i}`, notes: '' }));
    open(plan);
    await screen.findByDisplayValue('Block 7');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    cardRenders.clear();
    const editor = editorOf('b3', 'notes');
    act(() => editor.focus());
    for (const value of ['H', 'Ha', 'Hal', 'Hall', 'Hallo']) fireEvent.change(editor, { target: { value } });
    expect(cardRenders.get('b3') ?? 0).toBeGreaterThan(0);
    expect([...cardRenders.keys()].filter((id) => id !== 'b3')).toEqual([]);
  });

  it('gives viewers no editors and no empty fields', async () => {
    open(makeWorkshop({ ...newSessionPlan(), items: [makeBlock({ id: 'b1', title: 'Begrüßung', notes: 'Hallo' })] }), { as: 'view' });
    await screen.findByText('Begrüßung');
    expect(card('b1').querySelector('textarea')).toBeNull();
    expect(card('b1').querySelector('[data-field-state]')).toBeNull();
    expect(card('b1').querySelector('[data-field-id="text-field"]')).toBeNull();
    expect(screen.getByText('Hallo')).toBeInTheDocument();
  });
});
