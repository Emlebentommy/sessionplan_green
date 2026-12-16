/**
 * The planner's action bar, wave 4 additions: the "Nur lesen" badge is a
 * button whose (i) popover carries the view's notice and action (tap, click,
 * keyboard; Escape returns the focus), phones get "Tag hinzufügen" next to
 * the menu, and "Wiederholen" sits next to undo once something was undone.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeaderActionButtons } from '@/modules/planner/HeaderActionButtons';
import { ReadOnlyBadge } from '@/modules/planner/ReadOnlyBadge';

// Keys as labels, without the console warning of a missing i18next instance.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const headerProps = () => ({
  playMode: { isActive: false, activate: vi.fn(), deactivate: vi.fn() },
  canUndo: false,
  onUndo: vi.fn(),
  onMenuClick: vi.fn(),
});

const infoButton = () => screen.getByRole('button', { name: 'planner.readOnlyView.infoTrigger' });

afterEach(cleanup);

describe('the read-only badge', () => {
  it('is a real button with the (i), valid markup and no tooltip', () => {
    render(<HeaderActionButtons {...headerProps()} onMenuClick={undefined} isReadOnly onExportJson={vi.fn()} />);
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
        onMenuClick={undefined}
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
  it('sits next to the menu, phones only, and adds a day', () => {
    const onAddDay = vi.fn();
    render(<HeaderActionButtons {...headerProps()} onAddDay={onAddDay} />);
    const button = screen.getByRole('button', { name: 'days.add' });

    expect(button).toHaveAttribute('data-add-day');
    expect(button.className).toContain('md:hidden');
    expect(button.previousElementSibling).toBe(screen.getByRole('button', { name: 'planner.menu' }));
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

describe('„Verlauf und Versionen“ and the version preview', () => {
  it('editors get the history button (md up) left of sharing; it opens the sheet', () => {
    const onOpenHistory = vi.fn();
    render(<HeaderActionButtons {...headerProps()} onOpenShare={vi.fn()} onOpenHistory={onOpenHistory} isHistoryOpen={false} />);
    const button = screen.getByRole('button', { name: 'open' });
    expect(button).toHaveAttribute('data-history-trigger');
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button.className.split(' ')).toEqual(expect.arrayContaining(['hidden', 'md:inline-flex']));
    expect(button.nextElementSibling).toBe(screen.getByRole('button', { name: 'planner.share' }));
    fireEvent.click(button);
    expect(onOpenHistory).toHaveBeenCalledTimes(1);
  });

  it('is not shown read-only or without the callback', () => {
    const { rerender } = render(<HeaderActionButtons {...headerProps()} isReadOnly onOpenHistory={vi.fn()} />);
    expect(document.querySelector('[data-history-trigger]')).toBeNull();
    rerender(<HeaderActionButtons {...headerProps()} />);
    expect(document.querySelector('[data-history-trigger]')).toBeNull();
  });

  it('a preview: no Live toggle, the close button named as the way back, the copy in the export menu', async () => {
    const onClose = vi.fn();
    const onSaveCopy = vi.fn();
    render(
      <HeaderActionButtons
        {...headerProps()}
        isReadOnly
        showLive={false}
        onClose={onClose}
        closeLabel="Zur aktuellen Fassung"
        onExportJson={vi.fn()}
        exportExtra={{ label: 'Als neue Session speichern', onClick: onSaveCopy }}
      />,
    );
    expect(document.querySelector('[data-play-mode-trigger]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Zur aktuellen Fassung' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'planner.exportMenu' }));
    fireEvent.click(await screen.findByRole('button', { name: /Als neue Session speichern/ }));
    expect(onSaveCopy).toHaveBeenCalledTimes(1);
  });
});
