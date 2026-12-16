/**
 * SettingsPanel ("Session & Ansicht"): the time strip only exists on large
 * screens, so its switch is not offered below lg, where it would do nothing.
 */
import { cleanup, render, screen } from '@testing-library/react';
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
});
