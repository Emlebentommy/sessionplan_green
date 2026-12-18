/**
 * The planner without edit permission — a snapshot link, the public link and a
 * `view` share — is really read-only: no tool bar, drag handles, inline fields,
 * item menus, add buttons or editing shortcuts. Live Mode, export and the way
 * to an own copy stay. Taking over a copy creates a new session.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import type { WorkshopSource } from '@/lib/workshopServer';
import { openMoreMenu } from './planner-tools';
import { clearAllStorage, makeBlock, makeBreakout, makeGroup, makeWorkshop } from './test-helpers';
import { createFakeApi, type FakeApi } from './fake-api';
import { GUEST_ID, serveSession } from './planner-session';
import { READ_ONLY_NOTICE_AUTO_COLLAPSE_MS, READ_ONLY_NOTICE_LISTEN_DELAY_MS } from '@/hooks/useReadOnlyNotice';
import { noticeKeyOf, READ_ONLY_NOTICE_STORAGE_KEY } from '@/lib/readOnlyNoticeStore';

const plan = () => makeWorkshop({
  workshop: { ...makeWorkshop().workshop, title: 'Klausur', description: 'Zwei Tage' },
  items: [
    makeBlock({ id: 'intro', title: 'Intro', notes: 'Begrüßung' }),
    makeGroup([makeBlock({ id: 'inner', title: 'Inside' })], { id: 'group', title: 'Phase' }),
    makeBreakout([makeBlock({ id: 'room', title: 'Room work', laneIndex: 1 })], { id: 'breakout', lanes: 2 }),
  ],
});

const Where = () => {
  const location = useLocation();
  return <output data-testid="where">{location.pathname}</output>;
};

const renderPlanner = (source: WorkshopSource, api: FakeApi | null, path = '/view') => {
  const tree: ReactNode = (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={path} element={<WorkshopPlanner source={source} />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
  render(api ? <AuthProvider initialState={api.authState()}>{tree}</AuthProvider> : tree);
};

const expectReadOnlyTimeline = () => {
  expect(document.querySelector('[data-drag-handle]')).toBeNull();
  expect(document.querySelector('input[data-block-title-input]')).toBeNull();
  expect(document.querySelector('input[data-session-title-input]')).toBeNull();
  expect(document.querySelector('button[aria-label="actions.menu"]')).toBeNull();
  expect(document.querySelector('[data-planner-tools]')).toBeNull();
  expect(document.querySelector('[data-planner-tool]')).toBeNull();
  expect(screen.queryByRole('button', { name: 'planner.undo' })).toBeNull();
  expect(screen.queryByText('block.newBlock')).toBeNull();
  expect(screen.queryByText('block.addBlock')).toBeNull();
  expect(document.querySelector('[data-add-child-edge]')).toBeNull();
  expect(screen.getByText('Intro')).toBeInTheDocument();
  expect(screen.getByText('Room work')).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Klausur');
  expect(screen.getByText('planner.readOnlyChip')).toBeInTheDocument();
};

beforeEach(() => {
  clearAllStorage();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('a snapshot link', () => {
  it('shows the plan read-only, with Live Mode and export', async () => {
    renderPlanner({ kind: 'snapshot', data: plan() }, null);
    expectReadOnlyTimeline();

    fireEvent.click(screen.getByRole('button', { name: 'planner.startLiveMode' }));
    expect(screen.getByRole('button', { name: 'planner.stopLiveMode' })).toBeInTheDocument();

    // „…“ holds print and downloads (no share dialog here); ⇧C opens it.
    expect(screen.getByRole('button', { name: 'more.trigger' })).toHaveAttribute('data-share-trigger');
    const menu = openMoreMenu();
    expect(within(menu).getByRole('menuitem', { name: 'more.print' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'more.json' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'more.csv' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'more.saveTemplate' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: /more\.history/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'planner.reset', hidden: true })).toBeNull();
  });

  it('opens no edit dialog and ignores editing shortcuts', () => {
    renderPlanner({ kind: 'snapshot', data: plan() }, null);
    fireEvent.click(screen.getByText('Intro'));
    expect(screen.queryByRole('dialog')).toBeNull();

    const blocksBefore = document.querySelectorAll('[data-item-id]').length;
    act(() => {
      fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
      fireEvent.keyDown(document.body, { key: 'Enter', code: 'Enter' });
    });
    expect(document.querySelectorAll('[data-item-id]')).toHaveLength(blocksBefore);
  });

  it('asks to log in before taking it over, and keeps it for after the login', async () => {
    const api = createFakeApi();
    renderPlanner({ kind: 'snapshot', data: plan() }, api);
    expect(screen.getByText('planner.readOnlyView.snapshotTitle')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'planner.loginToTakeOver' }));
    expect(screen.getByTestId('where').textContent).toBe('/login');
    expect(JSON.parse(sessionStorage.getItem('sp:pending-snapshot-import') ?? 'null')).toMatchObject({ day: null });
  });

  it('takes it over as a new session when logged in', async () => {
    const api = createFakeApi({ users: [{ id: 1 }] });
    setCsrfToken(api.loginAs(1));
    api.install();
    renderPlanner({ kind: 'snapshot', data: plan() }, api);

    fireEvent.click(screen.getByRole('button', { name: 'planner.takeOverSnapshot' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/s\//));
    const [created] = [...api.sessions.values()];
    expect(created.ownerId).toBe(1);
    expect(created.data.workshop.title).toBe('Klausur');
    expect(created.data.items.map((item) => item.id)).toEqual(['intro', 'group', 'breakout']);
    expect(screen.getByTestId('where').textContent).toBe(`/s/${created.id}`);
  });
});

describe('the public link', () => {
  const servePublic = () => {
    const api = createFakeApi({ users: [{ id: 1, name: 'Olga' }, { id: 2 }] });
    const session = api.addSession({ ownerId: 1, data: plan(), publicToken: 'public-token' });
    api.install();
    return { api, session };
  };

  it('shows the current state read-only without login', async () => {
    const { api } = servePublic();
    renderPlanner({ kind: 'public', token: 'public-token' }, api);
    await screen.findByText('Intro');
    expectReadOnlyTimeline();
    expect(screen.getByText('planner.readOnlyView.publicTitle')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'planner.loginToCopy' })).toBeInTheDocument();
  });

  it('saves a copy for a logged-in person', async () => {
    const { api, session } = servePublic();
    setCsrfToken(api.loginAs(2));
    renderPlanner({ kind: 'public', token: 'public-token' }, api);
    fireEvent.click(await screen.findByRole('button', { name: 'planner.saveAsCopy' }));

    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/s\//));
    const copy = [...api.sessions.values()].find((s) => s.id !== session.id)!;
    expect(copy.ownerId).toBe(2);
    expect(copy.data.items).toHaveLength(3);
    expect(api.sessions.get(session.id)!.version).toBe(1);
  });

  it('shows an error page for a disabled link', async () => {
    const { api } = servePublic();
    renderPlanner({ kind: 'public', token: 'old-token' }, api);
    expect(await screen.findByText('errors.link.linkNotFound.title')).toBeInTheDocument();
  });

  it('says so when the link is turned off while open, and keeps the last state', async () => {
    const { api, session } = servePublic();
    renderPlanner({ kind: 'public', token: 'public-token' }, api);
    await screen.findByText('Intro');
    expect(screen.queryByText('planner.readOnlyView.linkRevokedTitle')).toBeNull();

    api.sessions.get(session.id)!.publicToken = null;
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await screen.findByText('planner.readOnlyView.linkRevokedTitle')).toBeInTheDocument();
    expect(screen.getByText('planner.readOnlyView.linkRevokedHint')).toBeInTheDocument();
    expect(screen.getByText('Intro')).toBeInTheDocument();
    // The alert replaces the read-only note.
    expect(screen.queryByText('planner.readOnlyView.publicTitle')).toBeNull();
  });
});

describe('a session shared for viewing', () => {
  it('is read-only and names its owner', async () => {
    const { api, source } = serveSession(plan(), { as: 'view' });
    renderPlanner(source, api);
    await screen.findByText('Intro');
    expectReadOnlyTimeline();
    expect(screen.getByText('planner.readOnlyView.sharedTitle')).toBeInTheDocument();
    // The share dialog (shared with you, snapshot link, leave) stays available; viewers see no count.
    // „…“ has output and my view, no session template, no history.
    expect(screen.getByRole('button', { name: 'planner.shareLabel' })).toHaveAttribute('data-share-trigger');
    const menu = openMoreMenu();
    expect(within(menu).getByRole('menuitem', { name: 'more.print' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'more.saveTemplate' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: /more\.history/ })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: 'settings.aiEdit' })).toBeNull();
    fireEvent.keyDown(menu, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'planner.reset' }));
    expect(screen.getByTestId('where').textContent).toBe('/');
  });

  it('turns an editable session read-only once the write permission is gone', async () => {
    const { api, source, sessionId } = serveSession(plan(), { as: 'edit' });
    renderPlanner(source, api);
    const title = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('input[data-session-title-input]');
      if (!input) throw new Error('not editable yet');
      return input;
    });
    api.sessions.get(sessionId)!.shares.set(GUEST_ID, { permission: 'view', createdAt: '' });
    fireEvent.change(title, { target: { value: 'Mine' } });

    expect(await screen.findByText('planner.writeAccessLostBanner', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(document.querySelector('input[data-session-title-input]')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Mine');
    expect(api.sessions.get(sessionId)!.data.workshop.title).toBe('Klausur');
  });
});

describe('Live Mode without edit permission', () => {
  it('runs on this device in a snapshot: next, +5, jump and keys work, the plan stays as it is', async () => {
    const data = plan();
    const before = JSON.stringify(data);
    renderPlanner({ kind: 'snapshot', data }, null);

    fireEvent.click(screen.getByRole('button', { name: 'planner.startLiveMode' }));
    const bar = await screen.findByRole('region', { name: 'bar.region' });
    expect(within(bar).getByRole('button', { name: 'controls.extend1' })).toBeEnabled();
    expect(within(bar).getByRole('button', { name: 'controls.extend5' })).toBeEnabled();
    expect(within(bar).getByText('Intro')).toBeInTheDocument();

    fireEvent.click(within(bar).getByRole('button', { name: 'controls.next' }));
    expect(within(bar).getByText('Phase → Inside')).toBeInTheDocument();

    fireEvent.click(within(bar).getByRole('button', { name: 'controls.extend5' }));
    expect(document.querySelector('[data-live-card-status="inner"]')?.textContent).toContain('card.extended');

    // "Continue here" on a card (the room's block starts the breakout from there).
    const [jump] = screen.getAllByRole('button', { name: 'card.jumpHereNamed' });
    expect(jump).toBeInTheDocument();
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-live-card-status="intro"] [data-live-jump]')!);
    expect(within(bar).getByText('Intro')).toBeInTheDocument();

    // → moves on while Live Mode runs.
    act(() => { fireEvent.keyDown(document.body, { key: 'ArrowRight', code: 'ArrowRight' }); });
    expect(within(bar).getByText('Phase → Inside')).toBeInTheDocument();

    expect(JSON.stringify(data)).toBe(before);
    fireEvent.click(within(bar).getByRole('button', { name: 'controls.stop' }));
    expect(screen.queryByRole('region', { name: 'bar.region' })).toBeNull();
  });

  it('opens the presenter view with F and closes it again', async () => {
    renderPlanner({ kind: 'snapshot', data: plan() }, null);
    fireEvent.click(screen.getByRole('button', { name: 'planner.startLiveMode' }));
    await screen.findByRole('region', { name: 'bar.region' });
    act(() => { fireEvent.keyDown(document.body, { key: 'f', code: 'KeyF' }); });
    const presenter = await screen.findByRole('dialog');
    expect(within(presenter).getByText('Intro')).toBeInTheDocument();
    expect(within(presenter).getByRole('timer')).toBeInTheDocument();
    fireEvent.keyDown(presenter, { key: 'f', code: 'KeyF' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('the presenter link', () => {
  it('opens the presenter view right away and shows the shared run once it starts', async () => {
    const api = createFakeApi({ users: [{ id: 1, name: 'Olga' }] });
    const session = api.addSession({ ownerId: 1, data: plan(), publicToken: 'beamer' });
    api.install();
    render(
      <AuthProvider initialState={api.authState()}>
        <MemoryRouter initialEntries={['/p/beamer?present=1']}>
          <Routes>
            <Route path="/p/:token" element={<WorkshopPlanner source={{ kind: 'public', token: 'beamer' }} />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>,
    );
    const presenter = await screen.findByRole('dialog');
    expect(within(presenter).getByText('presenter.inactive')).toBeInTheDocument();
    expect(api.sessions.get(session.id)!.live.version).toBe(0);
  });
});

describe('the read-only notice', () => {
  const noticeBanner = () => document.querySelector('[data-readonly-notice]');
  const infoButton = () => screen.getByRole('button', { name: 'planner.readOnlyView.infoTrigger' });
  const seenKeys = () => Object.keys(JSON.parse(localStorage.getItem(READ_ONLY_NOTICE_STORAGE_KEY) ?? '{"seen":{}}').seen);

  const servePublic = (token = 'public-token') => {
    const api = createFakeApi({ users: [{ id: 1, name: 'Olga' }, { id: 2 }] });
    api.addSession({ ownerId: 1, data: plan(), publicToken: token });
    api.install();
    return api;
  };

  const kinds: Array<{ name: string; title: string; open: () => WorkshopSource }> = [
    {
      name: 'a snapshot link',
      title: 'planner.readOnlyView.snapshotTitle',
      open: () => {
        const source: WorkshopSource = { kind: 'snapshot', data: plan() };
        renderPlanner(source, null);
        return source;
      },
    },
    {
      name: 'the public link',
      title: 'planner.readOnlyView.publicTitle',
      open: () => {
        const api = servePublic();
        const source: WorkshopSource = { kind: 'public', token: 'public-token' };
        renderPlanner(source, api);
        return source;
      },
    },
    {
      name: 'a view share',
      title: 'planner.readOnlyView.sharedTitle',
      open: () => {
        const { api, source } = serveSession(plan(), { as: 'view' });
        renderPlanner(source, api);
        return source;
      },
    },
  ];

  it.each(kinds)('$name: sits below the sticky chrome, and its X hides it for this link and focuses the badge', async ({ title, open }) => {
    const source = open();
    const titleText = await screen.findByText(title);
    expect(titleText.closest('[data-readonly-notice]')).not.toBeNull();
    expect(titleText.closest('[data-planner-chrome]')).toBeNull();
    expect(document.querySelector('[data-planner-chrome] [data-readonly-info]')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'planner.readOnlyView.dismiss' }));
    expect(document.activeElement).toBe(infoButton());
    expect(seenKeys()).toEqual([noticeKeyOf(source)]);
    await waitFor(() => expect(noticeBanner()).toBeNull());
  });

  it('stays collapsed when the same link opens again, a different link shows its own', async () => {
    const api = servePublic();
    api.addSession({ ownerId: 1, data: plan(), publicToken: 'other-token' });
    renderPlanner({ kind: 'public', token: 'public-token' }, api);
    fireEvent.click(await screen.findByRole('button', { name: 'planner.readOnlyView.dismiss' }));
    cleanup();

    renderPlanner({ kind: 'public', token: 'public-token' }, api);
    await screen.findByText('Intro');
    expect(noticeBanner()).toBeNull();
    expect(screen.queryByText('planner.readOnlyView.publicTitle')).toBeNull();
    expect(infoButton()).toBeInTheDocument();
    cleanup();

    renderPlanner({ kind: 'public', token: 'other-token' }, api);
    expect(await screen.findByText('planner.readOnlyView.publicTitle')).toBeInTheDocument();
  });

  it('keeps text and login in the badge popover after collapsing', async () => {
    const api = servePublic();
    renderPlanner({ kind: 'public', token: 'public-token' }, api);
    fireEvent.click(await screen.findByRole('button', { name: 'planner.readOnlyView.dismiss' }));
    await waitFor(() => expect(noticeBanner()).toBeNull());

    fireEvent.click(infoButton());
    const popover = await screen.findByRole('dialog', { name: 'planner.readOnlyView.publicTitle' });
    expect(popover).toHaveTextContent('planner.readOnlyView.publicHint');
    fireEvent.click(within(popover).getByRole('button', { name: 'planner.loginToCopy' }));
    expect(screen.getByTestId('where').textContent).toBe('/login');
  });

  it('takes a snapshot over from the badge popover', async () => {
    const api = createFakeApi({ users: [{ id: 1 }] });
    setCsrfToken(api.loginAs(1));
    api.install();
    renderPlanner({ kind: 'snapshot', data: plan() }, api);

    fireEvent.click(infoButton());
    const popover = await screen.findByRole('dialog', { name: 'planner.readOnlyView.snapshotTitle' });
    fireEvent.click(within(popover).getByRole('button', { name: 'planner.takeOverSnapshot' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/s\//));
    expect([...api.sessions.values()]).toHaveLength(1);
  });

  it('closes the popover on Escape and gives the focus back to the badge', async () => {
    renderPlanner({ kind: 'snapshot', data: plan() }, null);
    act(() => infoButton().focus());
    fireEvent.click(infoButton());
    const popover = await screen.findByRole('dialog');
    fireEvent.keyDown(popover, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(infoButton());
  });

  it('gives way to the alert when the write permission is gone; the badge then explains in general', async () => {
    const { api, source, sessionId } = serveSession(plan(), { as: 'edit' });
    renderPlanner(source, api);
    const title = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('input[data-session-title-input]');
      if (!input) throw new Error('not editable yet');
      return input;
    });
    expect(noticeBanner()).toBeNull();
    api.sessions.get(sessionId)!.shares.set(GUEST_ID, { permission: 'view', createdAt: '' });
    fireEvent.change(title, { target: { value: 'Mine' } });

    expect(await screen.findByText('planner.writeAccessLostBanner', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(noticeBanner()).toBeNull();
    fireEvent.click(infoButton());
    expect(await screen.findByRole('dialog')).toHaveTextContent('planner.readOnlyChipDescription');
  });

  describe('collapsing by itself', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('after 8 seconds, remembered for the snapshot', () => {
      const source: WorkshopSource = { kind: 'snapshot', data: plan() };
      renderPlanner(source, null);
      expect(screen.getByText('planner.readOnlyView.snapshotTitle')).toBeInTheDocument();

      act(() => { vi.advanceTimersByTime(READ_ONLY_NOTICE_AUTO_COLLAPSE_MS - 1); });
      expect(noticeBanner()).not.toHaveAttribute('aria-hidden');

      act(() => { vi.advanceTimersByTime(1); });
      expect(noticeBanner()).toHaveAttribute('aria-hidden', 'true');
      expect(infoButton().querySelector('svg')?.getAttribute('class')).toContain('animate-pulse');
      act(() => { vi.advanceTimersByTime(500); });
      expect(noticeBanner()).toBeNull();
      expect(seenKeys()).toEqual([noticeKeyOf(source)]);
    });

    it('on the first tap in the plan', () => {
      renderPlanner({ kind: 'snapshot', data: plan() }, null);
      act(() => { vi.advanceTimersByTime(READ_ONLY_NOTICE_LISTEN_DELAY_MS); });
      fireEvent.pointerDown(screen.getByText('Intro'));
      expect(noticeBanner()).toHaveAttribute('aria-hidden', 'true');
      expect(seenKeys()).toHaveLength(1);
    });

    it('not on a tap on the notice itself', () => {
      renderPlanner({ kind: 'snapshot', data: plan() }, null);
      act(() => { vi.advanceTimersByTime(READ_ONLY_NOTICE_LISTEN_DELAY_MS); });
      fireEvent.pointerDown(screen.getByText('planner.readOnlyView.snapshotHint'));
      expect(noticeBanner()).not.toHaveAttribute('aria-hidden');
      expect(seenKeys()).toHaveLength(0);
    });
  });
});
