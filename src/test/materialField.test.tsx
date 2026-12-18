/**
 * „Material“ in the planner since wave 6 (fake API): the built-in field is
 * gone. A session stored in the old format opens with the own field
 * „Material“ (loading saves nothing); the Fields panel has no switch; the
 * details dialog lays out half/third fields side by side; a library entry
 * with material in a plan without that field offers to add it with its
 * values in ONE undo step (at the field limit they go to the notes); the
 * presenter shows it like every own field; Backspace in an empty title keeps
 * an item that still has something in it.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { useWorkshop } from '@/hooks/useWorkshop';
import { DEFAULTS_VERSION } from '@/lib/libraryApi';
import type { WorkshopSource } from '@/lib/workshopServer';
import { MAX_FIELDS, type PlanField, type WorkshopData, type WorkshopItem } from '@/types/workshop';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { OWNER_ID, serveSession, stopServing, type ServedSession } from './planner-session';
import { openTool, resetScreen, setScreen } from './planner-tools';

const SPEAKER: PlanField = { id: 'f-speaker', name: 'Redner*in', type: 'longtext', width: 'half' };
const MOTION: PlanField = { id: 'f-motion', name: 'Antragsnummer', type: 'longtext', width: 'half' };
const MATERIAL: PlanField = { id: 'material-field', name: 'Material', type: 'longtext', width: 'half' };

const renderPlanner = (served: ServedSession | null, source: WorkshopSource) => {
  const tree = (
    <MemoryRouter initialEntries={['/s']}>
      <Toaster />
      <Routes>
        <Route path="/s" element={<WorkshopPlanner source={source} />} />
      </Routes>
    </MemoryRouter>
  );
  render(served ? <AuthProvider initialState={served.api.authState()}><LibraryProvider>{tree}</LibraryProvider></AuthProvider> : tree);
};

const open = (data: WorkshopData, prepare?: (served: ServedSession) => void) => {
  const served = serveSession(data);
  prepare?.(served);
  renderPlanner(served, served.source);
  return served;
};

const stored = (served: ServedSession) => served.api.sessions.get(served.sessionId)!.data;
const sidebar = () => document.querySelector<HTMLElement>('[data-planner-tools]')!;
/** A block template's row in „Hinzufügen“ (opened), found when the library has loaded. */
const templateRow = async (name: string) => {
  const panel = openTool('add');
  return waitFor(() => {
    const row = [...panel.querySelectorAll<HTMLElement>('[data-template-id] [data-tool-row]')].find((element) => element.querySelector('[data-row-name]')?.textContent === name);
    if (!row) throw new Error(`no template ${name}`);
    return row;
  });
};
const card = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!;
/** A library block in the old format (material) or the new one: the client upgrades it on load. */
const libraryWith = (served: ServedSession, extra: Record<string, unknown>) => {
  served.api.users.get(OWNER_ID)!.library = {
    v: 1,
    seededLocale: 'de',
    defaultsVersion: DEFAULTS_VERSION,
    blocks: [
      {
        id: 'lib-1',
        name: 'Abstimmung',
        createdAt: '2026-01-01T00:00:00.000Z',
        item: { ...makeBlock({ id: 'x1', title: 'Abstimmung' }), ...extra } as WorkshopItem,
      },
      { id: 'lib-2', name: 'Pause', createdAt: '2026-01-01T00:00:00.000Z', item: makeBlock({ id: 'x2', title: 'Pause' }) },
    ],
    templates: [],
  };
};

describe('„Material“ in the planner', () => {
  beforeEach(() => {
    clearAllStorage();
    setScreen({ width: 1440 });
    window.history.replaceState(null, '', '/');
  });
  afterEach(() => {
    stopServing();
    resetScreen();
  });

  it('opens a session in the old format with the own field „Material“ and saves nothing just for loading', async () => {
    const legacy = {
      ...makeWorkshop(),
      builtinFields: { material: { enabled: true } },
      items: [
        { ...makeBlock({ id: 'b1', title: 'Wahlgang', notes: 'Begrüßung' }), material: 'Stimmkarten und Urne' },
        { ...makeBlock({ id: 'b2', title: 'Pause' }), material: '' },
      ],
    } as unknown as WorkshopData;
    const served = open(legacy);
    await screen.findByDisplayValue('Wahlgang');
    expect(await screen.findByText('Stimmkarten und Urne')).toBeInTheDocument();
    expect(card('b1').querySelector('[data-field-id="material-field"]')).toHaveAttribute('data-width', 'half');
    expect(card('b1').querySelector('[data-builtin-field="notes"]')).toHaveAttribute('data-width', 'half');

    const setup = openTool('setup');
    // No material switch any more (the only switch is „Breite Ansicht“).
    expect(within(setup).getAllByRole('switch')).toHaveLength(1);
    expect(setup.querySelector('[data-field-id="material-field"]')).toHaveTextContent('Material');

    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(served.api.requestsTo('PUT', /\/sessions\//)).toHaveLength(0);
  });

  it('lays out half-width fields side by side in the details dialog; „Material“ is an ordinary field there', async () => {
    open(makeWorkshop({
      fields: [SPEAKER, MOTION, { id: 'f-long', name: 'Antragstext', type: 'longtext' }, MATERIAL],
      items: [makeBlock({ id: 'b1', title: 'Wahlgang', fieldValues: { [MATERIAL.id]: 'Stimmkarten' } })],
    }));
    await screen.findByDisplayValue('Wahlgang');
    fireEvent.click(card('b1').querySelector('.block-card')!);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('#material')).toBeNull();
    const grid = dialog.querySelector('[data-dialog-fields]')!;
    expect(grid).toHaveClass('grid-cols-1', 'sm:grid-cols-2');
    expect(dialog.querySelector('#notes')!.closest('.space-y-2')).toHaveClass('sm:col-span-2');
    expect(grid.querySelector(`[data-field-id="${SPEAKER.id}"]`)).toHaveClass('sm:col-span-1');
    expect(grid.querySelector(`[data-field-id="${MOTION.id}"]`)).toHaveClass('sm:col-span-1');
    expect(grid.querySelector('[data-field-id="f-long"]')).toHaveClass('sm:col-span-2');
    expect(within(grid.querySelector<HTMLElement>(`[data-field-id="${MATERIAL.id}"]`)!).getByDisplayValue('Stimmkarten')).toBeInTheDocument();
  });

  it('offers „Feld „Material“ anlegen“ for a library entry with material; the field and its values come in one undo step', async () => {
    const served = open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }), (s) => libraryWith(s, { material: 'Stimmkarten' }));
    await screen.findByDisplayValue('Wahlgang');
    fireEvent.click(await templateRow('Pause'));
    // Appended without a success toast (the panel stays open; the card is shown and announced).
    expect(await screen.findByDisplayValue('Pause')).toBeInTheDocument();
    expect(screen.queryByText('dialog.addedFromLibrary')).toBeNull();

    fireEvent.click(await templateRow('Abstimmung'));
    expect(await screen.findByText('material.libraryHint')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Abstimmung')).toBeInTheDocument();
    // Not taken over without asking.
    expect(screen.queryByText('Stimmkarten')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'material.addField' }));
    expect(await screen.findByText('Stimmkarten')).toBeInTheDocument();
    await waitFor(() => {
      const saved = stored(served);
      expect(saved.fields).toEqual([MATERIAL]);
      expect(saved.items.find((item) => item.title === 'Abstimmung')!.fieldValues).toEqual({ [MATERIAL.id]: 'Stimmkarten' });
    }, { timeout: 4000 });

    // One undo step takes back the field and the value; the block stays.
    act(() => { fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true }); });
    await waitFor(() => expect(screen.queryByText('Stimmkarten')).toBeNull());
    expect(screen.getByDisplayValue('Abstimmung')).toBeInTheDocument();
    await waitFor(() => expect(stored(served)).not.toHaveProperty('fields'), { timeout: 4000 });
  });

  it('puts the material into the notes when the session already has 20 fields', async () => {
    const fields = Array.from({ length: MAX_FIELDS }, (_, i): PlanField => ({ id: `f${i}`, name: `F${i}`, type: 'longtext' }));
    const served = open(makeWorkshop({ fields, items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }), (s) => libraryWith(s, { material: 'Stimmkarten' }));
    await screen.findByDisplayValue('Wahlgang');
    fireEvent.click(await templateRow('Abstimmung'));
    fireEvent.click(await screen.findByRole('button', { name: 'material.addField' }));
    expect(await screen.findByText('material.toNotes')).toBeInTheDocument();
    await waitFor(() => {
      const saved = stored(served);
      expect(saved.fields).toHaveLength(MAX_FIELDS);
      expect(saved.items.find((item) => item.title === 'Abstimmung')!.notes).toBe('Material: Stimmkarten');
    }, { timeout: 4000 });
  });

  it('takes the material over without asking when the plan has the field „Material“', async () => {
    open(makeWorkshop({ fields: [MATERIAL], items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }), (s) => libraryWith(s, { material: 'Stimmkarten' }));
    await screen.findByDisplayValue('Wahlgang');
    fireEvent.click(await templateRow('Abstimmung'));
    expect(await screen.findByDisplayValue('Abstimmung')).toBeInTheDocument();
    expect(screen.queryByText('material.libraryHint')).toBeNull();
    expect(screen.getByText('Stimmkarten')).toBeInTheDocument();
  });

  it('keeps an item with only field values when Backspace is pressed in its empty title', async () => {
    const served = open(makeWorkshop({
      fields: [SPEAKER, MATERIAL],
      items: [
        makeBlock({ id: 'b1', title: 'Start' }),
        makeBlock({ id: 'b2', title: '', fieldValues: { [SPEAKER.id]: 'Alex' } }),
        makeBlock({ id: 'b3', title: '', fieldValues: { [MATERIAL.id]: 'Stimmkarten' } }),
        makeBlock({ id: 'b4', title: '' }),
      ],
    }));
    await screen.findByDisplayValue('Start');
    const titleInput = (id: string) => document.querySelector<HTMLInputElement>(`input[data-block-id="${id}"]`)!;
    fireEvent.keyDown(titleInput('b2'), { key: 'Backspace' });
    fireEvent.keyDown(titleInput('b3'), { key: 'Backspace' });
    fireEvent.keyDown(titleInput('b4'), { key: 'Backspace' });
    await waitFor(() => expect(titleInput('b4')).toBeNull());
    expect(titleInput('b2')).not.toBeNull();
    expect(titleInput('b3')).not.toBeNull();
    await waitFor(() => expect(stored(served).items.map((item) => item.id)).toEqual(['b1', 'b2', 'b3']), { timeout: 4000 });
  });
});

describe('„Material“ in the presenter', () => {
  beforeEach(() => clearAllStorage());
  afterEach(stopServing);

  it('shows the own field „Material“ with its name, like every own field', async () => {
    renderPlanner(null, {
      kind: 'snapshot',
      data: makeWorkshop({ fields: [MATERIAL], items: [makeBlock({ id: 'intro', title: 'Intro', notes: 'Begrüßung', fieldValues: { [MATERIAL.id]: 'Stimmkarten' } })] }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'planner.startLiveMode' }));
    await screen.findByRole('region', { name: 'bar.region' });
    act(() => { fireEvent.keyDown(document.body, { key: 'f', code: 'KeyF' }); });
    const presenter = await screen.findByRole('dialog');
    fireEvent.click(within(presenter).getByRole('radio', { name: 'presenter.moderation' }));
    expect(await within(presenter).findByText('Begrüßung')).toBeInTheDocument();
    expect(within(presenter).getByText('Stimmkarten')).toBeInTheDocument();
    expect(within(presenter).getByRole('heading', { name: 'Material' })).toBeInTheDocument();
  });
});

describe('useWorkshop.addLibraryMaterial', () => {
  type Hook = ReturnType<typeof useWorkshop>;
  function Probe({ source, onReady }: { source: WorkshopSource; onReady: (hook: Hook) => void }) {
    const hook = useWorkshop(source);
    useEffect(() => onReady(hook), [hook, onReady]);
    return null;
  }
  afterEach(stopServing);

  it('adds the field (or uses it), merges with existing values, ignores gone items and is one undo step each', async () => {
    const served = serveSession(makeWorkshop({
      items: [makeBlock({ id: 'a', title: 'A' }), makeBlock({ id: 'b', title: 'B' })],
    }));
    let hook!: Hook;
    render(<MemoryRouter><Probe source={served.source} onReady={(next) => { hook = next; }} /></MemoryRouter>);
    await waitFor(() => expect(hook.isLoading).toBe(false));

    let target: ReturnType<Hook['addLibraryMaterial']> = null;
    act(() => { target = hook.addLibraryMaterial({ a: 'Beamer', gone: 'x' }); });
    expect(target).toBe('field');
    expect(hook.workshop.fields).toEqual([MATERIAL]);
    expect(hook.workshop.items[0].fieldValues).toEqual({ [MATERIAL.id]: 'Beamer' });
    expect(hook.workshop.items[1]).not.toHaveProperty('fieldValues');

    // The field exists now: a second entry merges into it.
    act(() => { target = hook.addLibraryMaterial({ a: 'Kabel', b: 'Stifte' }); });
    expect(target).toBe('existing');
    expect(hook.workshop.items[0].fieldValues).toEqual({ [MATERIAL.id]: 'Beamer\n\nKabel' });
    expect(hook.workshop.items[1].fieldValues).toEqual({ [MATERIAL.id]: 'Stifte' });

    // Nothing to do: no change, no undo step.
    act(() => { target = hook.addLibraryMaterial({ gone: 'x' }); });
    expect(target).toBeNull();

    act(() => { hook.undo(); });
    expect(hook.workshop.items[0].fieldValues).toEqual({ [MATERIAL.id]: 'Beamer' });
    act(() => { hook.undo(); });
    expect(hook.workshop).not.toHaveProperty('fields');
    expect(hook.workshop.items[0]).not.toHaveProperty('fieldValues');
  });
});
