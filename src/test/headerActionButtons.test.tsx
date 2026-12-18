/**
 * The planner's action bar: the "Nur lesen" badge is a button whose (i)
 * popover carries the view's notice and action (tap, click, keyboard; Escape
 * returns the focus), phones get "Tag hinzufügen" after undo/redo,
 * "Wiederholen" sits next to undo once something was undone, Teilen shows how
 * many people it is shared with, and the „…“ menu (SIDEBAR_SPEC §3.8) holds
 * history, output, „Meine Ansicht“ (incl. the colour scheme), AI and shortcuts.
 */
import { act, cleanup, fireEvent, render as rtlRender, screen, waitFor, within, type RenderOptions } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeaderActionButtons } from '@/modules/planner/HeaderActionButtons';
import { ReadOnlyBadge } from '@/modules/planner/ReadOnlyBadge';
import { getPrefs, resetPrefs } from '@/lib/userPrefsStore';
import { openMoreMenu, resetScreen, setScreen } from './planner-tools';

// Keys as labels, without the console warning of a missing i18next instance.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const render = (ui: ReactElement, options?: RenderOptions) => rtlRender(ui, { wrapper: MemoryRouter, ...options });

const headerProps = () => ({
  playMode: { isActive: false, activate: vi.fn(), deactivate: vi.fn() },
  canUndo: false,
  onUndo: vi.fn(),
  moreMenu: {},
});

const infoButton = () => screen.getByRole('button', { name: 'planner.readOnlyView.infoTrigger' });

afterEach(() => {
  cleanup();
  resetScreen();
  resetPrefs();
});

describe('the read-only badge', () => {
  it('is a real button with the (i), valid markup and no tooltip', () => {
    render(<HeaderActionButtons {...headerProps()} isReadOnly />);
    const trigger = infoButton();

    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger).toHaveAttribute('data-readonly-info');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger.textContent).toBe('planner.readOnlyChip');
    expect(trigger.querySelector('svg')).not.toBeNull();
    // Phrasing content only: the pill is a span, no div inside a span or button.
    expect(trigger.querySelector('div')).toBeNull();
    expect(document.querySelector('[data-state][data-radix-tooltip-trigger], [role="tooltip"]')).toBeNull();
  });

  it('opens the notice with its action on click and closes on Escape, back on the badge', async () => {
    const onCopy = vi.fn();
    render(
      <HeaderActionButtons
        {...headerProps()}
        isReadOnly
        readOnlyNotice={{ title: 'Öffentliche Ansicht.', hint: 'Du siehst immer den aktuellen Stand.', action: <button type="button" onClick={onCopy}>Als Kopie speichern</button> }}
      />,
    );
    act(() => infoButton().focus());
    fireEvent.click(infoButton());

    const popover = await screen.findByRole('dialog', { name: 'Öffentliche Ansicht.' });
    expect(infoButton()).toHaveAttribute('aria-expanded', 'true');
    expect(popover).toHaveTextContent('Öffentliche Ansicht. Du siehst immer den aktuellen Stand.');
    fireEvent.click(within(popover).getByRole('button', { name: 'Als Kopie speichern' }));
    expect(onCopy).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(popover, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(infoButton());
  });

  it('explains in general without a notice (e.g. while an alert banner is shown)', async () => {
    render(<ReadOnlyBadge notice={null} />);
    fireEvent.click(infoButton());
    const popover = await screen.findByRole('dialog', { name: 'planner.readOnlyChip' });
    expect(popover).toHaveTextContent('planner.readOnlyChipDescription');
    expect(within(popover).queryByRole('button')).toBeNull();
  });

  it('takes its own label and text, e.g. for the Ablauf-Link', async () => {
    render(<ReadOnlyBadge label="Ablauf" notice={{ title: 'Ablauf-Ansicht.', hint: 'Nur Blöcke und Zeiten.' }} />);
    expect(infoButton().textContent).toBe('Ablauf');
    fireEvent.click(infoButton());
    expect(await screen.findByRole('dialog', { name: 'Ablauf-Ansicht.' })).toHaveTextContent('Nur Blöcke und Zeiten.');
  });

  it('pulses its (i) once the notice collapsed by itself', () => {
    const { rerender } = render(<ReadOnlyBadge />);
    expect(infoButton().querySelector('svg')?.getAttribute('class')).not.toContain('animate-pulse');
    rerender(<ReadOnlyBadge pulse />);
    expect(infoButton().querySelector('svg')?.getAttribute('class')).toContain('motion-safe:animate-pulse');
  });

  it('is not shown in an editable plan', () => {
    render(<HeaderActionButtons {...headerProps()} />);
    expect(screen.queryByRole('button', { name: 'planner.readOnlyView.infoTrigger' })).toBeNull();
  });
});

describe('add a day on phones', () => {
  it('sits after undo and redo, phones only, and adds a day; there is no menu button any more', () => {
    const onAddDay = vi.fn();
    render(<HeaderActionButtons {...headerProps()} canUndo canRedo onRedo={vi.fn()} onAddDay={onAddDay} />);
    const button = screen.getByRole('button', { name: 'days.add' });

    expect(button).toHaveAttribute('data-add-day');
    expect(button.className).toContain('md:hidden');
    expect(button.previousElementSibling).toBe(screen.getByRole('button', { name: 'planner.redo' }));
    expect(screen.queryByRole('button', { name: 'planner.menu' })).toBeNull();
    fireEvent.click(button);
    expect(onAddDay).toHaveBeenCalledTimes(1);
  });

  it('is absent without the callback', () => {
    render(<HeaderActionButtons {...headerProps()} />);
    expect(document.querySelector('[data-add-day]')).toBeNull();
  });
});

describe('redo', () => {
  it('shows next to undo once something can be redone', () => {
    const onRedo = vi.fn();
    const { rerender } = render(<HeaderActionButtons {...headerProps()} canUndo onRedo={onRedo} />);
    expect(screen.queryByRole('button', { name: 'planner.redo' })).toBeNull();

    rerender(<HeaderActionButtons {...headerProps()} canUndo canRedo onRedo={onRedo} />);
    const redo = screen.getByRole('button', { name: 'planner.redo' });
    expect(redo.previousElementSibling).toBe(screen.getByRole('button', { name: 'planner.undo' }));
    fireEvent.click(redo);
    expect(onRedo).toHaveBeenCalledTimes(1);
  });

  it('is never shown read-only', () => {
    render(<HeaderActionButtons {...headerProps()} isReadOnly canRedo onRedo={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'planner.redo' })).toBeNull();
  });
});

describe('Live and Teilen', () => {
  it('show text labels from 1280 px, icons only below', () => {
    const { unmount } = render(<HeaderActionButtons {...headerProps()} onOpenShare={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'planner.startLiveMode' }).textContent).toBe('');
    expect(screen.getByRole('button', { name: 'planner.shareLabel' }).textContent).toBe('');
    unmount();
    setScreen({ width: 1440 });
    render(<HeaderActionButtons {...headerProps()} onOpenShare={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'planner.startLiveMode' }).textContent).toBe('planner.liveLabel');
    expect(screen.getByRole('button', { name: 'planner.shareLabel' }).textContent).toBe('planner.shareLabel');
  });

  it('Teilen always shows share-2 and names how many people it is shared with, or that a link is out', () => {
    const { rerender } = render(<HeaderActionButtons {...headerProps()} onOpenShare={vi.fn()} shareCount={3} />);
    const share = screen.getByRole('button', { name: 'planner.shareWithCount' });
    expect(share).toHaveAttribute('data-share-trigger');
    expect(share.querySelector('.lucide-share-2')).not.toBeNull();
    expect(share.querySelector('[data-share-count="3"]')).not.toBeNull();
    rerender(<HeaderActionButtons {...headerProps()} onOpenShare={vi.fn()} shareCount={0} sharedByLink />);
    expect(screen.getByRole('button', { name: 'planner.shareByLink' }).querySelector('[data-share-count]')).toBeNull();
    // Viewers see no count.
    rerender(<HeaderActionButtons {...headerProps()} onOpenShare={vi.fn()} shareCount={null} />);
    expect(screen.getByRole('button', { name: 'planner.shareLabel' })).toBeInTheDocument();
  });

  it('the close button has no Escape hint any more', () => {
    render(<HeaderActionButtons {...headerProps()} onClose={vi.fn()} />);
    const close = screen.getByRole('button', { name: 'planner.reset' });
    expect(close).not.toHaveAttribute('aria-keyshortcuts');
    expect(close.getAttribute('title')).toBe('planner.reset');
  });
});

describe('the „…“ menu (Weitere Aktionen)', () => {
  it('editors: history first (⇧V), output, my view with the colour scheme, more settings; no history icon in the bar', () => {
    setScreen({ width: 1440 });
    const onOpenHistory = vi.fn();
    const onExportCsv = vi.fn();
    render(
      <HeaderActionButtons
        {...headerProps()}
        onOpenShare={vi.fn()}
        moreMenu={{
          onOpenHistory,
          onExportCsv,
          onExportJson: vi.fn(),
          onSaveTemplate: vi.fn(),
          timeStrip: { checked: true, onChange: vi.fn() },
          truncate: { checked: false, onChange: vi.fn() },
          onOpenShortcuts: vi.fn(),
        }}
      />,
    );
    // The bar itself: no history button, no export popover, no menu button.
    expect(document.querySelectorAll('[data-history-trigger]')).toHaveLength(0);
    const trigger = screen.getByRole('button', { name: 'more.trigger' });
    expect(trigger).toHaveAttribute('data-more-menu-trigger');
    expect(trigger).not.toHaveAttribute('data-share-trigger');

    const menu = openMoreMenu('more.trigger');
    const items = [...menu.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent);
    expect(items).toEqual([
      expect.stringContaining('more.history'),
      'more.print',
      'more.csv',
      'more.json',
      'more.saveTemplate',
      'settings.timeVisualizationStrip',
      'settings.truncateDescription',
      'more.themeLight',
      'more.themeDark',
      'more.themeSystem',
      'shortcuts.title?',
    ]);
    expect(within(menu).getByRole('menuitem', { name: /more\.history/ })).toHaveAttribute('data-history-trigger');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'more.csv' }));
    expect(onExportCsv).toHaveBeenCalledTimes(1);
  });

  it('switches and the colour scheme keep the menu open', async () => {
    const onChange = vi.fn();
    render(<HeaderActionButtons {...headerProps()} moreMenu={{ truncate: { checked: false, onChange } }} />);
    let menu = openMoreMenu('more.trigger');
    // An on/off switch shows the state also when off (look only; the item says aria-checked).
    const item = within(menu).getByRole('menuitemcheckbox', { name: 'settings.truncateDescription' });
    expect(item).toHaveAttribute('aria-checked', 'false');
    expect(item.querySelector('[data-menu-switch]')).toHaveAttribute('data-menu-switch', 'off');
    expect(item.querySelector('[data-menu-switch]')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(item);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole('menu')).toBeInTheDocument();

    menu = screen.getByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'more.themeDark' }));
    expect(getPrefs().design?.theme).toBe('dark');
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'more.themeDark' })).toHaveAttribute('aria-checked', 'true'));
  });

  it('where there is no share dialog, the „…“ takes Shift+C and offers the copy of a version preview', async () => {
    const onSaveCopy = vi.fn();
    render(
      <HeaderActionButtons
        {...headerProps()}
        isReadOnly
        showLive={false}
        onClose={vi.fn()}
        closeLabel="Zur aktuellen Fassung"
        moreMenu={{ onExportJson: vi.fn(), saveAsSession: { label: 'Als neue Session speichern', onClick: onSaveCopy } }}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'more.trigger' });
    expect(trigger).toHaveAttribute('data-share-trigger');
    expect(trigger).toHaveAttribute('aria-keyshortcuts', 'Shift+C');
    const menu = openMoreMenu('more.trigger');
    expect(within(menu).queryByRole('menuitem', { name: /more\.history/ })).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Als neue Session speichern' }));
    expect(onSaveCopy).toHaveBeenCalledTimes(1);
  });
});

describe('the version preview', () => {
  it('no Live toggle, the close button named as the way back', () => {
    const onClose = vi.fn();
    render(
      <HeaderActionButtons
        {...headerProps()}
        isReadOnly
        showLive={false}
        onClose={onClose}
        closeLabel="Zur aktuellen Fassung"
      />,
    );
    expect(document.querySelector('[data-play-mode-trigger]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Zur aktuellen Fassung' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
