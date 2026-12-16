/**
 * SettingsPanel ("Session & Ansicht"): the time strip only exists on large
 * screens, so its switch is not offered below lg, where it would do nothing.
 * „Breite Ansicht“ is a session setting in its own group „Diese Session“
 * (editors only); the personal switches stand under „Meine Ansicht“.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from '@/modules/sidebar/SettingsPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

describe('SettingsPanel', () => {
  it('offers the time strip switch from lg up only; the other switches everywhere', () => {
    render(
      <MemoryRouter>
        <SettingsPanel
          timeVisualizationStrip={false}
          onSetTimeVisualizationStrip={vi.fn()}
          showFullPreviewText
          onSetShowFullPreviewText={vi.fn()}
        />
      </MemoryRouter>,
    );
    const stripRow = screen.getByLabelText('settings.timeVisualizationStrip').parentElement!;
    expect(stripRow.className.split(' ')).toEqual(expect.arrayContaining(['hidden', 'lg:flex']));

    const truncateRow = screen.getByLabelText('settings.truncateDescription').parentElement!;
    expect(truncateRow.className.split(' ')).not.toContain('hidden');
  });

  it('shows „Breite Ansicht“ in the group „Diese Session“ with its hint, on every screen size', () => {
    const onSetWideView = vi.fn();
    render(
      <MemoryRouter>
        <SettingsPanel
          wideView={false}
          onSetWideView={onSetWideView}
          showFullPreviewText
          onSetShowFullPreviewText={vi.fn()}
        />
      </MemoryRouter>,
    );
    const sessionGroup = screen.getByRole('group', { name: 'settings.groupSession' });
    const toggle = within(sessionGroup).getByRole('switch', { name: 'settings.wideView' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAccessibleDescription('settings.wideViewHint');
    expect(toggle.closest('.hidden')).toBeNull();

    fireEvent.click(toggle);
    expect(onSetWideView).toHaveBeenCalledWith(true);

    // The personal switches stand in their own group.
    const personalGroup = screen.getByRole('group', { name: 'settings.groupPersonal' });
    expect(within(personalGroup).getByRole('switch', { name: 'settings.truncateDescription' })).toBeInTheDocument();
    expect(within(personalGroup).queryByRole('switch', { name: 'settings.wideView' })).toBeNull();
  });

  it('shows the switch on when the session has „Breite Ansicht“ and switches it off', () => {
    const onSetWideView = vi.fn();
    render(
      <MemoryRouter>
        <SettingsPanel wideView onSetWideView={onSetWideView} />
      </MemoryRouter>,
    );
    const toggle = screen.getByRole('switch', { name: 'settings.wideView' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    expect(onSetWideView).toHaveBeenCalledWith(false);
  });

  it('without a handler (no edit permission) neither the group nor the switch is shown', () => {
    render(
      <MemoryRouter>
        <SettingsPanel wideView showFullPreviewText onSetShowFullPreviewText={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('group', { name: 'settings.groupSession' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'settings.wideView' })).toBeNull();
    expect(screen.getByRole('group', { name: 'settings.groupPersonal' })).toBeInTheDocument();
  });

  it('offers „Verlauf und Versionen“ above printing when given (editors of a stored session)', () => {
    const onOpenHistory = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <SettingsPanel onOpenHistory={onOpenHistory} />
      </MemoryRouter>,
    );
    const row = screen.getByRole('button', { name: 'open' });
    expect(row).toHaveAttribute('data-history-row');
    expect(row.nextElementSibling).toBe(screen.getByRole('button', { name: 'settings.exportPdf' }));
    fireEvent.click(row);
    expect(onOpenHistory).toHaveBeenCalledTimes(1);

    rerender(
      <MemoryRouter>
        <SettingsPanel />
      </MemoryRouter>,
    );
    expect(document.querySelector('[data-history-row]')).toBeNull();
  });
});
