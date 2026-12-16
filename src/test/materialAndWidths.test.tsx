/**
 * Material and field widths in the real planner (fake API): material is off
 * by default, also in sessions that already have material; switching it on
 * in the Fields panel shows the stored values again (and saves the setting);
 * the details dialog follows the setting and lays out half/third fields side
 * by side; a library entry with material added while it is off says so and
 * offers to show it; the presenter hides it too; Backspace in an empty title
 * keeps an item that still has something in it.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { DEFAULTS_VERSION } from '@/lib/libraryApi';
import type { WorkshopSource } from '@/lib/workshopServer';
import type { PlanField, WorkshopData } from '@/types/workshop';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { OWNER_ID, serveSession, stopServing, type ServedSession } from './planner-session';

const SPEAKER: PlanField = { id: 'f-speaker', name: 'Redner*in', type: 'text', width: 'half' };
const MOTION: PlanField = { id: 'f-motion', name: 'Antragsnummer', type: 'text', width: 'half' };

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
const sidebar = () => document.querySelector('aside')!;
const openSection = (name: RegExp) => fireEvent.click(within(sidebar()).getByRole('button', { name }));
const card = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!;

describe('material in the planner', () => {
  beforeEach(() => {
    clearAllStorage();
    window.history.replaceState(null, '', '/');
  });
  afterEach(stopServing);

  it('is off in an existing session with material; switching it on shows the values and saves the setting', async () => {
    const served = open(makeWorkshop({
      items: [
        makeBlock({ id: 'b1', title: 'Wahlgang', notes: 'Begrüßung', material: 'Stimmkarten' }),
        makeBlock({ id: 'b2', title: 'Pause', material: 'Kaffee' }),
      ],
    }));
    await screen.findByDisplayValue('Wahlgang');
    expect(screen.getByText('Begrüßung')).toBeInTheDocument();
    expect(screen.queryByText('Stimmkarten')).toBeNull();
    expect(card('b1').querySelector('[data-field-slot="material"]')).toBeNull();

    openSection(/panel\.title/);
    const toggle = within(sidebar()).getByRole('switch', { name: 'panel.showMaterial' });
    expect(toggle).not.toBeChecked();
    expect(within(sidebar()).getByText('panel.materialHidden')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(await screen.findByText('Stimmkarten')).toBeInTheDocument();
    expect(screen.getByText('Kaffee')).toBeInTheDocument();
    expect(within(sidebar()).queryByText('panel.materialHidden')).toBeNull();
    await waitFor(() => expect(stored(served).builtinFields).toEqual({ material: { enabled: true } }), { timeout: 4000 });

    // Off again: hidden, the values stay stored.
    fireEvent.click(within(sidebar()).getByRole('switch', { name: 'panel.showMaterial' }));
    await waitFor(() => expect(screen.queryByText('Stimmkarten')).toBeNull());
    await waitFor(() => expect(stored(served)).not.toHaveProperty('builtinFields'), { timeout: 4000 });
    expect(stored(served).items[0].material).toBe('Stimmkarten');
  });

  it('shows material and half-width fields side by side in the details dialog only as set', async () => {
    open(makeWorkshop({
      fields: [SPEAKER, MOTION, { id: 'f-long', name: 'Antragstext', type: 'longtext' }],
      items: [makeBlock({ id: 'b1', title: 'Wahlgang', material: 'Stimmkarten' })],
    }));
    await screen.findByDisplayValue('Wahlgang');
    fireEvent.click(card('b1').querySelector('.block-card')!);
    let dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('#material')).toBeNull();
    const grid = dialog.querySelector('[data-dialog-fields]')!;
    expect(grid).toHaveClass('grid-cols-1', 'sm:grid-cols-2');
    expect(dialog.querySelector('#notes')!.closest('.space-y-2')).toHaveClass('sm:col-span-2');
    expect(grid.querySelector(`[data-field-id="${SPEAKER.id}"]`)).toHaveClass('sm:col-span-1');
    expect(grid.querySelector(`[data-field-id="${MOTION.id}"]`)).toHaveClass('sm:col-span-1');
    expect(grid.querySelector('[data-field-id="f-long"]')).toHaveClass('sm:col-span-2');
    fireEvent.click(within(dialog).getByRole('button', { name: 'dialog.cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    openSection(/panel\.title/);
    fireEvent.click(within(sidebar()).getByRole('switch', { name: 'panel.showMaterial' }));
    await screen.findByText('Stimmkarten');
    fireEvent.click(card('b1').querySelector('.block-card')!);
    dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('#material')).not.toBeNull();
  });

  it('keeps hidden material when the details are saved', async () => {
    const served = open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Wahlgang', material: 'Stimmkarten' })] }));
    await screen.findByDisplayValue('Wahlgang');
    fireEvent.click(card('b1').querySelector('.block-card')!);
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('dialog.title'), { target: { value: 'Zweiter Wahlgang' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'dialog.save' }));
    await waitFor(() => expect(stored(served).items[0].title).toBe('Zweiter Wahlgang'), { timeout: 4000 });
    expect(stored(served).items[0].material).toBe('Stimmkarten');
  });

  it('says so when a library entry with material is added while material is off, and shows it in one click', async () => {
    const served = open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }), (s) => {
      s.api.users.get(OWNER_ID)!.library = {
        v: 1,
        seededLocale: 'de',
        defaultsVersion: DEFAULTS_VERSION,
        blocks: [
          { id: 'lib-1', name: 'Abstimmung', createdAt: '2026-01-01T00:00:00.000Z', item: makeBlock({ id: 'x1', title: 'Abstimmung', material: 'Stimmkarten' }) },
          { id: 'lib-2', name: 'Pause', createdAt: '2026-01-01T00:00:00.000Z', item: makeBlock({ id: 'x2', title: 'Pause' }) },
        ],
        templates: [],
      };
    });
    await screen.findByDisplayValue('Wahlgang');
    openSection(/sidebar\.blockTemplates/);
    fireEvent.click(await within(sidebar()).findByText('Pause'));
    expect(await screen.findByText('dialog.addedFromLibrary')).toBeInTheDocument();

    fireEvent.click(within(sidebar()).getByText('Abstimmung'));
    expect(await screen.findByText('material.libraryHidden')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Abstimmung')).toBeInTheDocument();
    expect(screen.queryByText('Stimmkarten')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'material.show' }));
    expect(await screen.findByText('Stimmkarten')).toBeInTheDocument();
    await waitFor(() => expect(stored(served).builtinFields).toEqual({ material: { enabled: true } }), { timeout: 4000 });
  });

  it('adds library entries without a note while material is on', async () => {
    open(makeWorkshop({ builtinFields: { material: { enabled: true } }, items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }), (s) => {
      s.api.users.get(OWNER_ID)!.library = {
        v: 1,
        seededLocale: 'de',
        defaultsVersion: DEFAULTS_VERSION,
        blocks: [{ id: 'lib-1', name: 'Abstimmung', createdAt: '2026-01-01T00:00:00.000Z', item: makeBlock({ id: 'x1', title: 'Abstimmung', material: 'Stimmkarten' }) }],
        templates: [],
      };
    });
    await screen.findByDisplayValue('Wahlgang');
    openSection(/sidebar\.blockTemplates/);
    fireEvent.click(await within(sidebar()).findByText('Abstimmung'));
    expect(await screen.findByText('dialog.addedFromLibrary')).toBeInTheDocument();
    expect(screen.queryByText('material.libraryHidden')).toBeNull();
    expect(screen.getByText('Stimmkarten')).toBeInTheDocument();
  });

  it('keeps an item with only field values or hidden material when Backspace is pressed in its empty title', async () => {
    const served = open(makeWorkshop({
      fields: [SPEAKER],
      items: [
        makeBlock({ id: 'b1', title: 'Start' }),
        makeBlock({ id: 'b2', title: '', fieldValues: { [SPEAKER.id]: 'Alex' } }),
        makeBlock({ id: 'b3', title: '', material: 'Stimmkarten' }),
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

describe('material in the presenter', () => {
  beforeEach(() => clearAllStorage());
  afterEach(stopServing);

  const presenterAside = async (data: WorkshopData) => {
    renderPlanner(null, { kind: 'snapshot', data });
    fireEvent.click(screen.getByRole('button', { name: 'planner.startLiveMode' }));
    await screen.findByRole('region', { name: 'bar.region' });
    act(() => { fireEvent.keyDown(document.body, { key: 'f', code: 'KeyF' }); });
    const presenter = await screen.findByRole('dialog');
    fireEvent.click(within(presenter).getByRole('radio', { name: 'presenter.moderation' }));
    return presenter;
  };

  it('shows notes but not material while it is off', async () => {
    const presenter = await presenterAside(makeWorkshop({ items: [makeBlock({ id: 'intro', title: 'Intro', notes: 'Begrüßung', material: 'Stimmkarten' })] }));
    expect(await within(presenter).findByText('Begrüßung')).toBeInTheDocument();
    expect(within(presenter).queryByText('presenter.material')).toBeNull();
    expect(within(presenter).queryByText('Stimmkarten')).toBeNull();
  });

  it('shows material once it is switched on', async () => {
    const presenter = await presenterAside(makeWorkshop({
      builtinFields: { material: { enabled: true } },
      items: [makeBlock({ id: 'intro', title: 'Intro', notes: 'Begrüßung', material: 'Stimmkarten' })],
    }));
    expect(await within(presenter).findByText('Stimmkarten')).toBeInTheDocument();
    expect(within(presenter).getByText('presenter.material')).toBeInTheDocument();
  });
});
