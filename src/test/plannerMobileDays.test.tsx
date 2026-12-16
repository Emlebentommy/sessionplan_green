/**
 * Phones (below md) with a single-day plan: the action bar offers „Tag
 * hinzufügen“ (the header-side button is hidden there and the date popover
 * never opens on touch). Adding moves the focus to the new day; undo and the
 * redo button work on touch; read-only and empty plans offer nothing.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { getDays } from '@/lib/workshop-days';
import { makeBlock, makeWorkshop } from './test-helpers';
import { serveSession, stopServing, type ServedSession } from './planner-session';

const originalWidth = window.innerWidth;

const setWidth = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
};

const renderPlanner = ({ api, source }: ServedSession) => {
  render(
    <AuthProvider initialState={api.authState()}>
      <MemoryRouter initialEntries={['/s/x']}>
        <Routes>
          <Route path="/s/x" element={<WorkshopPlanner source={source} />} />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
};

const addDayButton = () => document.querySelector<HTMLButtonElement>('[data-add-day]');
const storedDays = (served: ServedSession) => getDays(served.api.sessions.get(served.sessionId)!.data).length;
const onePlan = () => makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Ankommen' })] });

beforeEach(() => setWidth(390));

afterEach(() => {
  stopServing();
  setWidth(originalWidth);
});

describe('adding a day on a phone', () => {
  it('turns a single-day plan into two days and focuses the new day', async () => {
    const served = serveSession(onePlan());
    renderPlanner(served);
    const button = await waitFor(() => {
      const found = addDayButton();
      if (!found) throw new Error('not loaded yet');
      return found;
    });
    // Exactly one control for phones; the header-side one is the md+ variant.
    expect(screen.getAllByRole('button', { name: 'days.add' }).filter((el) => el.className.includes('md:hidden'))).toEqual([button]);

    fireEvent.click(button);

    const tabs = await screen.findByRole('group', { name: 'days.tabsLabel' });
    const dayButtons = within(tabs).getAllByRole('button').filter((el) => el.title.startsWith('days.label'));
    expect(dayButtons).toHaveLength(2);
    expect(dayButtons[1]).toHaveAttribute('aria-current', 'true');
    expect(document.activeElement).toBe(dayButtons[1]);
    expect(addDayButton()).toBeNull();
    await waitFor(() => expect(storedDays(served)).toBe(2), { timeout: 3000 });
  });

  it('undo takes the day back and brings the button back; redo restores it', async () => {
    const served = serveSession(onePlan());
    renderPlanner(served);
    fireEvent.click(await waitFor(() => addDayButton() ?? Promise.reject(new Error('not loaded'))));
    await screen.findByRole('group', { name: 'days.tabsLabel' });

    fireEvent.click(screen.getByRole('button', { name: 'planner.undo' }));
    await waitFor(() => expect(addDayButton()).not.toBeNull());
    expect(screen.queryByRole('group', { name: 'days.tabsLabel' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'planner.redo' }));
    expect(await screen.findByRole('group', { name: 'days.tabsLabel' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'planner.redo' })).toBeNull();
    await waitFor(() => expect(storedDays(served)).toBe(2), { timeout: 3000 });
  });

  it('is not offered for an empty plan', async () => {
    const served = serveSession(makeWorkshop({ items: [] }));
    renderPlanner(served);
    await waitFor(() => expect(document.querySelector('input[data-session-title-input]')).not.toBeNull());
    expect(addDayButton()).toBeNull();
  });

  it('is not offered to people who can only view', async () => {
    const served = serveSession(onePlan(), { as: 'view' });
    renderPlanner(served);
    await screen.findByText('Ankommen');
    expect(addDayButton()).toBeNull();
    expect(screen.queryByRole('button', { name: 'days.add' })).toBeNull();
  });

  it('leaves a multi-day plan to the strip and its "+"', async () => {
    // Day 1 keeps its blocks in `items`, the further days carry their own.
    const twoDays = makeWorkshop({
      items: [makeBlock({ id: 'b1', title: 'Ankommen' })],
      days: [{ id: 'd1' }, { id: 'd2', items: [makeBlock({ id: 'b2', title: 'Abreise' })] }],
    });
    const served = serveSession(twoDays);
    renderPlanner(served);
    const tabs = await screen.findByRole('group', { name: 'days.tabsLabel' });
    expect(addDayButton()).toBeNull();
    // The strip's "+" sits right after the tab list.
    expect(tabs.nextElementSibling).toHaveAttribute('aria-label', 'days.add');
    expect(document.activeElement).not.toBe(within(tabs).getAllByRole('button')[1]);
  });
});
