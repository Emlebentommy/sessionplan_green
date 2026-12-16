/**
 * Sharing controls of the planner: the header's share button or export menu,
 * and the conflict banner's ways out. The share dialog itself is covered by
 * shareDialog.test.tsx.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeaderActionButtons } from '@/modules/planner/HeaderActionButtons';
import { IncomingUpdateBanner } from '@/modules/planner/SessionBanners';

// Keys as labels, without the console warning of a missing i18next instance.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const headerProps = () => ({
  playMode: { isActive: false, activate: vi.fn(), deactivate: vi.fn() },
  canUndo: true,
  onUndo: vi.fn(),
  onMenuClick: vi.fn(),
});

afterEach(cleanup);

describe('header actions', () => {
  it('opens the share dialog of a session and closes the planner', () => {
    const onOpenShare = vi.fn();
    const onClose = vi.fn();
    render(<HeaderActionButtons {...headerProps()} onOpenShare={onOpenShare} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'planner.share' }));
    expect(onOpenShare).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-share-trigger]')).toBe(screen.getByRole('button', { name: 'planner.share' }));
    fireEvent.click(screen.getByRole('button', { name: 'planner.reset' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'planner.exportMenu' })).toBeNull();
  });

  it('shows the read-only badge first and no undo or menu in a read-only plan', () => {
    render(<HeaderActionButtons {...headerProps()} onMenuClick={undefined} isReadOnly onExportJson={vi.fn()} />);
    const bar = document.querySelector('[data-shortcut-bar]')!;
    const controls = within(bar as HTMLElement).getAllByRole('button');
    expect(screen.getByText('planner.readOnlyChip')).toBeInTheDocument();
    // The badge is a button: its (i) opens the view's notice.
    expect(controls[0]).toHaveAttribute('aria-label', 'planner.readOnlyView.infoTrigger');
    expect(controls[1]).toHaveAttribute('aria-label', 'planner.startLiveMode');
    expect(screen.queryByRole('button', { name: 'planner.undo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'planner.menu' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'planner.reset' })).toBeNull();
  });

  it('offers print and downloads where there is no share dialog', async () => {
    const onExportJson = vi.fn();
    const onExportCsv = vi.fn();
    render(<HeaderActionButtons {...headerProps()} onExportJson={onExportJson} onExportCsv={onExportCsv} />);

    fireEvent.click(screen.getByRole('button', { name: 'planner.exportMenu' }));
    fireEvent.click(await screen.findByRole('button', { name: /planner\.exportJson/ }));
    expect(onExportJson).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /planner\.exportCsv/ }));
    expect(onExportCsv).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /settings\.exportPdf/ })).toBeInTheDocument();
  });
});

describe('conflict banner', () => {
  it('loads the newest version or saves the own one as a copy', () => {
    const onAccept = vi.fn();
    const onSaveCopy = vi.fn();
    const view = render(<IncomingUpdateBanner onAccept={onAccept} onSaveCopy={onSaveCopy} isSavingCopy={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'planner.saveMyVersionAsCopy' }));
    fireEvent.click(screen.getByRole('button', { name: 'planner.incomingUpdateAccept' }));
    expect(onSaveCopy).toHaveBeenCalledTimes(1);
    expect(onAccept).toHaveBeenCalledTimes(1);

    view.rerender(<IncomingUpdateBanner onAccept={onAccept} onSaveCopy={onSaveCopy} isSavingCopy />);
    expect(screen.getByRole('button', { name: 'planner.saveMyVersionAsCopy' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'planner.incomingUpdateAccept' })).toBeDisabled();
  });

  it('names a restore of a saved version when the incoming state comes from one', () => {
    const onAccept = vi.fn();
    render(
      <IncomingUpdateBanner
        onAccept={onAccept}
        onSaveCopy={vi.fn()}
        isSavingCopy={false}
        restoreText={{ title: 'Eine frühere Version wurde wiederhergestellt.', hint: 'Olga hat Version „A“ wiederhergestellt.', accept: 'Wiederhergestellte Fassung laden' }}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Eine frühere Version wurde wiederhergestellt. Olga hat Version „A“ wiederhergestellt.');
    fireEvent.click(screen.getByRole('button', { name: 'Wiederhergestellte Fassung laden' }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'planner.saveMyVersionAsCopy' })).toBeInTheDocument();
  });
});

