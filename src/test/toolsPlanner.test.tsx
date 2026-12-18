/**
 * The planner's tools in the real planner (SIDEBAR_SPEC §10.6, PO amendments
 * §15, fake API):
 * - the tool bar (roving arrows, disclosures, Escape closes the panel);
 * - Escape never leaves the session, whatever is open;
 * - appending from „Hinzufügen“ (at the end, the panel stays, announced,
 *   the focus stays on the row);
 * - Live keeps the tools as they are; the bar collapses and expands by hand,
 *   in and outside Live, and H/M/S bring it back;
 * - 390 px: docks stay open, „Session einrichten“ as a dialog with „Fertig“;
 * - losing edit rights closes everything, the focus goes to „Nur lesen“;
 * - crossing lg; the remembered panel; the search of „Mitwirkende“;
 * - ⇧C opens „…“ in public views.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { getPlannerPanel, getPlannerToolsCollapsed } from '@/lib/workshopLocalStorage';
import type { WorkshopSource } from '@/lib/workshopServer';
import type { WorkshopData } from '@/types/workshop';
import { changeScreen, openMoreMenu, resetScreen, setScreen, toolButton, toolPanel } from './planner-tools';
import { GUEST_ID, serveSession, stopServing, type ServedSession } from './planner-session';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import type { FakeApi } from './fake-api';

const plan = (overrides: Partial<WorkshopData> = {}) => makeWorkshop({
  items: [makeBlock({ id: 'intro', title: 'Intro' }), makeBlock({ id: 'outro', title: 'Outro' })],
  ...overrides,
});

const Left = () => <output data-testid="left">left the session</output>;

const tree = (source: WorkshopSource, api: FakeApi | null) => {
  const routes = (
    <LibraryProvider>
      <MemoryRouter initialEntries={['/s']}>
        <Routes>
          <Route path="/s" element={<WorkshopPlanner source={source} />} />
          <Route path="*" element={<Left />} />
        </Routes>
      </MemoryRouter>
    </LibraryProvider>
  );
  return api ? <AuthProvider initialState={api.authState()}>{routes}</AuthProvider> : routes;
};

/** Renders a served session and waits until it is editable. */
const openSession = async (served: ServedSession) => {
  const view = render(tree(served.source, served.api));
  await waitFor(() => expect(document.querySelector('[data-planner-tool="add"]')).not.toBeNull());
  return view;
};

const bar = () => screen.queryByRole('toolbar');
/** Top-level items of the shown day, in order (blocks and breakouts carry `data-item-id`, groups `data-live-anchor`). */
const ITEM_SELECTOR = '[data-item-id], [data-live-anchor]';
const itemIds = () => [...new Set([...document.querySelectorAll<HTMLElement>(ITEM_SELECTOR)]
  .filter((element) => !element.parentElement?.closest(ITEM_SELECTOR))
  .map((element) => element.dataset.itemId ?? element.dataset.liveAnchor))];
const isOpen = (tool: 'add' | 'people' | 'setup') => toolButton(tool).getAttribute('aria-expanded') === 'true';
const press = (key: string, target: Element = document.activeElement ?? document.body, init: KeyboardEventInit = {}) => {
  act(() => { fireEvent.keyDown(target, { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, ...init }); });
};
const leftSession = () => screen.queryByTestId('left') !== null;
const liveRegion = () => document.querySelector('[data-tools-live]');

beforeEach(() => {
  clearAllStorage();
  setScreen({ width: 1440 });
});
afterEach(() => {
  stopServing();
  resetScreen();
});

describe('the tool bar (≥ lg)', () => {
  it('is one tab stop with arrows; each tool is a disclosure for its panel; Escape in the bar closes the panel', async () => {
    await openSession(serveSession(plan()));
    const toolbar = bar()!;
    expect(toolbar).toHaveAttribute('aria-orientation', 'vertical');
    const buttons = within(toolbar).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['tools.add.label', 'tools.people.label', 'tools.setup.name', 'tools.collapse']);
    expect(toolButton('add')).toHaveAttribute('aria-controls', 'tool-panel-add');
    expect(toolButton('add')).toHaveAttribute('aria-expanded', 'false');

    toolButton('add').focus();
    press('ArrowDown');
    expect(document.activeElement).toBe(toolButton('people'));
    press('End');
    expect(document.activeElement).toHaveAttribute('data-tools-collapse');
    press('Home');
    expect(document.activeElement).toBe(toolButton('add'));

    fireEvent.click(toolButton('people'));
    expect(isOpen('people')).toBe(true);
    expect(toolPanel('people')).not.toHaveAttribute('hidden');
    expect(toolPanel('add')).toHaveAttribute('hidden');
    // Another tool switches; its own button closes.
    fireEvent.click(toolButton('setup'));
    expect(isOpen('setup')).toBe(true);
    expect(isOpen('people')).toBe(false);
    fireEvent.click(toolButton('setup'));
    expect(isOpen('setup')).toBe(false);

    fireEvent.click(toolButton('add'));
    toolButton('add').focus();
    press('Escape');
    expect(isOpen('add')).toBe(false);
    expect(bar()).not.toBeNull();
    expect(leftSession()).toBe(false);
  });
});

describe('Escape never leaves the session', () => {
  it('nothing open, a panel, a detail view, the header menu: each Escape closes one thing at most', async () => {
    await openSession(serveSession(plan({ persons: [{ id: 'p1', name: 'Ada', color: '#123456' }] })));
    press('Escape', document.body);
    expect(leftSession()).toBe(false);

    // A detail view goes back to its list, then the panel closes, then nothing happens.
    fireEvent.click(toolButton('people'));
    const panel = toolPanel('people');
    fireEvent.click(within(panel).getByRole('button', { name: 'tools.people.addPersonAria' }));
    const form = await waitFor(() => {
      const view = panel.querySelector<HTMLElement>('[data-panel-view]');
      if (!view) throw new Error('no view');
      return view;
    });
    press('Escape', form.querySelector('input') ?? form);
    await waitFor(() => expect(panel.querySelector('[data-panel-view]')).toBeNull());
    expect(isOpen('people')).toBe(true);
    press('Escape', panel.querySelector('[data-tool-row]') ?? panel);
    expect(isOpen('people')).toBe(false);
    press('Escape', document.body);
    expect(leftSession()).toBe(false);

    const menu = openMoreMenu();
    press('Escape', menu);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(leftSession()).toBe(false);
    expect(bar()).not.toBeNull();
  });
});

describe('appending from „Hinzufügen“', () => {
  it('appends at the end of the day, keeps the panel open and the focus on the row, and announces it', async () => {
    await openSession(serveSession(plan()));
    fireEvent.click(toolButton('add'));
    const row = toolPanel('add').querySelector<HTMLElement>('[data-no-category]')!;
    row.focus();
    fireEvent.click(row);

    await waitFor(() => expect(itemIds()).toHaveLength(3));
    expect(itemIds().slice(0, 2)).toEqual(['intro', 'outro']);
    expect(isOpen('add')).toBe(true);
    expect(document.activeElement).toBe(row);
    await waitFor(() => expect(liveRegion()?.textContent).toBe('tools.appended'));

    // A group from the structure tiles goes to the end too.
    fireEvent.click(toolPanel('add').querySelector<HTMLElement>('[data-structure="group"]')!);
    await waitFor(() => expect(itemIds()).toHaveLength(4));
  });
});

describe('Live keeps the tools (§15.1)', () => {
  it('leaves the bar and an open panel as they are; adding and H/M/S work during Live', async () => {
    await openSession(serveSession(plan({ persons: [{ id: 'p1', name: 'Ada', color: '#123456' }] })));
    fireEvent.click(toolButton('add'));
    fireEvent.click(screen.getByRole('button', { name: 'planner.startLiveMode' }));
    await screen.findByRole('region', { name: 'bar.region' });

    expect(bar()).not.toBeNull();
    expect(isOpen('add')).toBe(true);
    fireEvent.click(toolPanel('add').querySelector<HTMLElement>('[data-no-category]')!);
    await waitFor(() => expect(itemIds()).toHaveLength(3));

    press('m', document.body);
    expect(isOpen('people')).toBe(true);
    expect(within(toolPanel('people')).getByText('Ada')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'bar.region' })).toBeInTheDocument();
  });

  it('collapses and expands by hand during Live; it is never collapsed by itself', async () => {
    await openSession(serveSession(plan()));
    fireEvent.click(screen.getByRole('button', { name: 'planner.startLiveMode' }));
    await screen.findByRole('region', { name: 'bar.region' });
    expect(getPlannerToolsCollapsed()).toBe(false);
    expect(document.querySelector('[data-tools-expand]')).toBeNull();

    fireEvent.click(document.querySelector<HTMLElement>('[data-tools-collapse]')!);
    expect(bar()).toBeNull();
    const handle = document.querySelector<HTMLElement>('[data-tools-expand]')!;
    expect(handle).toHaveClass('tools-expand--side');
    expect(handle).toHaveAttribute('aria-label', 'tools.expand');
    await waitFor(() => expect(document.activeElement).toBe(handle));

    fireEvent.click(handle);
    expect(bar()).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(toolButton('add')));
    expect(screen.getByRole('region', { name: 'bar.region' })).toBeInTheDocument();
  });
});

describe('collapsing the tool bar (§15.2)', () => {
  it('closes the open panel, gives the plan the room, is remembered; Escape never collapses; H expands and opens', async () => {
    const served = serveSession(plan());
    const view = await openSession(served);
    const spacer = () => document.querySelector<HTMLElement>('[data-tools-spacer]')!.style.width;
    expect(spacer()).toBe('84px');
    fireEvent.click(toolButton('people'));
    expect(spacer()).toBe('396px');

    press('Escape', toolButton('people'));
    press('Escape', document.body);
    expect(bar()).not.toBeNull();

    fireEvent.click(toolButton('people'));
    fireEvent.click(document.querySelector<HTMLElement>('[data-tools-collapse]')!);
    expect(bar()).toBeNull();
    expect(spacer()).toBe('40px');
    expect(getPlannerToolsCollapsed()).toBe(true);
    expect(getPlannerPanel()).toBeNull();

    view.unmount();
    await waitFor(() => expect(document.querySelector('[data-planner-tools]')).toBeNull());
    render(tree(served.source, served.api));
    const handle = await waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-tools-expand]');
      if (!element) throw new Error('no handle');
      return element;
    });
    expect(bar()).toBeNull();
    press('h', document.body);
    expect(bar()).not.toBeNull();
    expect(isOpen('add')).toBe(true);
    expect(handle.isConnected).toBe(false);
    expect(getPlannerToolsCollapsed()).toBe(false);
  });
});

describe('H / M / S', () => {
  it('open with the focus inside; again with the focus inside closes and returns it; S opens the setup', async () => {
    await openSession(serveSession(plan()));
    // Escape in a text field only leaves it.
    const title = document.querySelector<HTMLElement>('input[data-session-title-input]')!;
    title.focus();
    press('Escape', title);
    expect(document.activeElement).not.toBe(title);
    expect(leftSession()).toBe(false);

    const before = screen.getByRole('button', { name: 'planner.startLiveMode' });
    before.focus();
    press('h');
    expect(isOpen('add')).toBe(true);
    await waitFor(() => expect(toolPanel('add').contains(document.activeElement)).toBe(true));
    press('h');
    expect(isOpen('add')).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(before));

    // Opened from nowhere (the page itself): the focus returns to the tool's button.
    act(() => (document.activeElement as HTMLElement).blur());
    press('h', document.body);
    await waitFor(() => expect(toolPanel('add').contains(document.activeElement)).toBe(true));
    press('h');
    await waitFor(() => expect(document.activeElement).toBe(toolButton('add')));

    press('s', document.body);
    expect(isOpen('setup')).toBe(true);
    await waitFor(() => expect(toolPanel('setup').contains(document.activeElement)).toBe(true));
    press('m');
    expect(isOpen('people')).toBe(true);
    await waitFor(() => expect(toolPanel('people').contains(document.activeElement)).toBe(true));
  });

  it('do nothing without edit rights, and there is no tool bar', async () => {
    const served = serveSession(plan(), { as: 'view' });
    render(tree(served.source, served.api));
    await screen.findByText('Intro');
    press('h', document.body);
    expect(document.querySelector('[data-planner-tools]')).toBeNull();
  });
});

describe('the remembered panel (≥ lg)', () => {
  it('opens again with the session; a closed panel stays closed', async () => {
    const served = serveSession(plan());
    const first = await openSession(served);
    fireEvent.click(toolButton('setup'));
    first.unmount();
    const second = await openSession(served);
    expect(isOpen('setup')).toBe(true);
    fireEvent.click(toolButton('setup'));
    second.unmount();
    await openSession(served);
    expect(isOpen('setup')).toBe(false);
  });
});

describe('below lg (390 px)', () => {
  beforeEach(() => setScreen({ width: 390, finePointer: false }));

  it('shows the bottom bar; „Hinzufügen“ docks above it and stays open after appending', async () => {
    await openSession(serveSession(plan()));
    expect(bar()).toHaveAttribute('data-tools-bar', 'bottom');
    expect(bar()).toHaveAttribute('aria-orientation', 'horizontal');
    fireEvent.click(toolButton('add'));
    const frame = document.getElementById('planner-tool-panel')!;
    expect(frame).toHaveAttribute('data-tool-placement', 'dock');
    expect(frame).not.toHaveAttribute('hidden');
    fireEvent.click(toolPanel('add').querySelector<HTMLElement>('[data-no-category]')!);
    await waitFor(() => expect(itemIds()).toHaveLength(3));
    expect(isOpen('add')).toBe(true);
    expect(getPlannerPanel()).toBeNull();
  });

  it('opens „Session einrichten“ as a dialog with „Fertig“; Escape closes it and the focus returns', async () => {
    await openSession(serveSession(plan()));
    expect(toolButton('setup')).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(toolButton('setup'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('data-setup-dialog');
    expect(within(dialog).getByRole('button', { name: 'tools.setup.done' })).toBeInTheDocument();

    press('Escape', dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(leftSession()).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(toolButton('setup')));

    fireEvent.click(toolButton('setup'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'tools.setup.done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('collapses to a round button bottom left', async () => {
    await openSession(serveSession(plan()));
    fireEvent.click(document.querySelector<HTMLElement>('[data-tools-collapse]')!);
    expect(bar()).toBeNull();
    const button = document.querySelector<HTMLElement>('[data-tools-expand]')!;
    expect(button).toHaveClass('tools-expand--floating');
    fireEvent.click(button);
    expect(bar()).not.toBeNull();
  });
});

describe('crossing lg', () => {
  it('a desktop „Einrichten“ closes; „Mitwirkende“ goes on as a dock', async () => {
    await openSession(serveSession(plan()));
    fireEvent.click(toolButton('setup'));
    act(() => changeScreen({ width: 820, finePointer: false }));
    expect(isOpen('setup')).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => changeScreen({ width: 1440 }));
    fireEvent.click(toolButton('people'));
    act(() => changeScreen({ width: 820, finePointer: false }));
    expect(isOpen('people')).toBe(true);
    expect(document.getElementById('planner-tool-panel')).toHaveAttribute('data-tool-placement', 'dock');
  });
});

describe('losing edit rights', () => {
  it('closes the tools; the focus inside goes to „Nur lesen“', async () => {
    const served = serveSession(plan(), { as: 'edit' });
    await openSession(served);
    fireEvent.click(toolButton('add'));
    const title = document.querySelector<HTMLInputElement>('input[data-session-title-input]')!;
    toolPanel('add').querySelector<HTMLElement>('[data-tool-row]')!.focus();
    served.api.sessions.get(served.sessionId)!.shares.set(GUEST_ID, { permission: 'view', createdAt: '' });
    fireEvent.change(title, { target: { value: 'Mine' } });

    expect(await screen.findByText('planner.writeAccessLostBanner', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(document.querySelector('[data-planner-tools]')).toBeNull();
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-readonly-info'));
  });
});

describe('„Mitwirkende“ with many persons', () => {
  it('offers a search from 8 persons that filters the rows', async () => {
    const persons = Array.from({ length: 40 }, (_, index) => ({ id: `p${index}`, name: index === 17 ? 'Zora Quast' : `Person ${index}`, color: '#123456' }));
    await openSession(serveSession(plan({ persons })));
    fireEvent.click(toolButton('people'));
    const search = toolPanel('people').querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(search).not.toBeNull();
    fireEvent.change(search, { target: { value: 'quast' } });
    const rows = [...toolPanel('people').querySelectorAll<HTMLElement>('[data-person-id]')].filter((row) => !row.closest('[hidden]'));
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining('Zora Quast')]);
  });
});

describe('public views', () => {
  it('⇧C opens „…“ (print and downloads) where there is no share dialog', () => {
    render(tree({ kind: 'snapshot', data: plan() }, null));
    expect(document.querySelector('[data-planner-tools]')).toBeNull();
    press('C', document.body, { shiftKey: true, code: 'KeyC' });
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'more.print' })).toBeInTheDocument();
  });
});
