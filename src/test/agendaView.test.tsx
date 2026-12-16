/**
 * The Ablauf-Link view (`/a/:token`, AgendaView) against the fake API: a flat,
 * chronological list of the blocks with time, title, duration and category
 * (rooms for parallel blocks, day headings only for several days), nothing
 * else of the session, only the agenda endpoints, Live Mode followed with
 * „Jetzt“ and the time left, one scroll to the running block, a link that is
 * turned off while open, and an invalid link. Real German texts.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import deCommon from '../../public/locales/de/common.json';
import deLive from '../../public/locales/de/live.json';
import AgendaSessionPage from '@/pages/AgendaSessionPage';
import { applyLiveAction, liveDayPlan, type LiveActionContext, type LiveRunState } from '@/lib/liveRun';
import { getDays } from '@/lib/workshop-days';
import { READ_ONLY_NOTICE_STORAGE_KEY } from '@/lib/readOnlyNoticeStore';
import type { WorkshopData } from '@/types/workshop';
import { createFakeApi, emptySessionData, type FakeApi } from './fake-api';
import { makeBlock, makeBreakout, makeGroup } from './test-helpers';

const i18n = i18next.createInstance();
void i18n.use(initReactI18next).init({
  lng: 'de',
  fallbackLng: 'de',
  defaultNS: 'common',
  resources: { de: { common: deCommon, live: deLive } },
  interpolation: { escapeValue: false },
});

const TOKEN = 'agenda-token-1';

/** A session with something secret in every slot the Ablauf-Link must not show. */
const plan = ({ date = '2027-03-01' as string | null } = {}): WorkshopData => ({
  ...emptySessionData('Parteitag'),
  workshop: { title: 'Parteitag', description: 'Geheime Beschreibung', date, startTime: '09:00' },
  blockTypes: [
    { id: 'motion', name: 'Antrag', color: '#3B82F6' },
    { id: 'vote', name: 'Abstimmung', color: '#059669' },
    { id: 'hidden', name: 'Geheimkategorie', color: '#123456' },
  ],
  persons: [{ id: 'p1', name: 'Alex Geheimname', color: '#111111' }],
  fields: [{ id: 'f1', name: 'Geheimfeld', type: 'text' }],
  items: [
    makeBlock({
      id: 'b1', title: 'Begrüßung', duration: 15, blockTypeId: 'motion',
      notes: 'Geheime Notiz', material: 'Geheimes Material', personIds: ['p1'], fieldValues: { f1: 'Geheimer Wert' },
    }),
    makeGroup(
      [makeBlock({ id: 'b2', title: 'Rede', duration: 25, blockTypeId: 'vote' }), makeBlock({ id: 'b3', title: 'Aussprache', duration: 15 })],
      { id: 'g1', title: 'Geheimer Gruppentitel', duration: 40, color: '#7C3AED' },
    ),
    makeBreakout(
      [
        makeBlock({ id: 'c1', title: 'Forum 1', duration: 30, laneIndex: 0 }),
        makeBlock({ id: 'c2', title: 'Forum 2', duration: 40, laneIndex: 1 }),
      ],
      { id: 'r1', title: 'Geheimer Breakouttitel', duration: 40, lanes: 2, laneNames: { 0: 'Saal A' }, lanePersons: { 0: ['p1'] } },
    ),
    makeBlock({ id: 'b6', title: 'Mittag', duration: 60 }),
  ],
});

let api: FakeApi;
let sessionId: string;

const serve = (data: WorkshopData = plan()) => {
  api = createFakeApi({ users: [{ id: 1, name: 'Olga' }] });
  sessionId = api.addSession({ ownerId: 1, data, agendaToken: TOKEN, publicToken: 'public-token-1' }).id;
  api.install();
};

const renderAgenda = (token = TOKEN) =>
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[`/a/${token}`]}>
        <Routes>
          <Route path="/a/:token" element={<AgendaSessionPage />} />
        </Routes>
      </MemoryRouter>
    </I18nextProvider>,
  );

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-agenda-row]')];
const rowTitles = () => rows().map((row) => row.querySelector('p')!.textContent);
const row = (title: string) => within(rows().find((entry) => entry.querySelector('p')!.textContent === title)!);

/** A shared Live Mode run, as the owner's planner would write it, started now and moved to `itemId`. */
const sharedRun = (data: WorkshopData, itemId: string): LiveRunState => {
  const day = liveDayPlan(data, getDays(data)[0].id);
  const ctx = (opId: string): LiveActionContext => ({
    now: Date.now(), day, getDay: () => day, findDayOfItem: () => day, autoAdvance: true, opId,
  });
  const started = applyLiveAction(null, { type: 'start' }, ctx('op-start'))!;
  return applyLiveAction(started, { type: 'jump', itemId }, ctx(`op-${itemId}`))!;
};

/** Makes the view poll now (it polls on focus as on a timer). */
const pollNow = () => act(() => {
  window.dispatchEvent(new Event('focus'));
});

let scrollIntoView: ReturnType<typeof vi.fn>;
beforeEach(() => {
  scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView as unknown as Element['scrollIntoView'];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the Ablauf-Link view', () => {
  it('lists the blocks in order with start time, title, duration and category, and nothing else', async () => {
    serve();
    renderAgenda();
    expect(await screen.findByRole('heading', { level: 1, name: 'Parteitag' })).toBeInTheDocument();
    expect(screen.getByText('Montag, 1. März 2027')).toBeInTheDocument();

    // Flat: groups and breakouts are not shown themselves, their blocks are.
    expect(rowTitles()).toEqual(['Begrüßung', 'Rede', 'Aussprache', 'Forum 1', 'Forum 2', 'Mittag']);
    expect(rows().map((entry) => entry.firstElementChild!.textContent)).toEqual(['09:00', '09:15', '09:40', '09:55', '09:55', '10:35']);
    expect(row('Begrüßung').getByText('15 Min.')).toBeInTheDocument();
    expect(row('Begrüßung').getByText('Antrag')).toBeInTheDocument();
    expect(row('Rede').getByText('Abstimmung')).toBeInTheDocument();
    expect(row('Mittag').getByText('1 Std.')).toBeInTheDocument();
    const dot = row('Rede').getByText('Abstimmung').previousElementSibling as HTMLElement;
    expect(dot.style.backgroundColor).toBe('rgb(5, 150, 105)');

    // Parallel blocks: same time, with their room (custom name or „Raum n“).
    expect(screen.getByText('Parallel in 2 Räumen')).toBeInTheDocument();
    expect(row('Forum 1').getByText('Saal A')).toBeInTheDocument();
    expect(row('Forum 2').getByText('Raum 2')).toBeInTheDocument();

    // One day: no day heading.
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    // Nothing of the rest of the session reaches the page.
    expect(document.body.textContent).not.toMatch(/Geheim|Alex|Olga/);

    // Only the agenda endpoints, never the public link or the session.
    expect(api.requests.length).toBeGreaterThan(0);
    expect(api.requests.every((request) => request.path.startsWith(`/agenda/${TOKEN}`))).toBe(true);
  });

  it('offers the badge with its notice and printing, but no copy, export or editing', async () => {
    serve();
    const print = vi.fn();
    vi.stubGlobal('print', print);
    renderAgenda();
    await screen.findByRole('heading', { level: 1, name: 'Parteitag' });

    expect(screen.getByText('Ablauf-Ansicht.')).toBeInTheDocument();
    expect(screen.getByText('Du siehst immer den aktuellen Stand dieser Session – nur Blöcke und Zeiten.')).toBeInTheDocument();
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
      'Ablauf – Hinweis anzeigen',
      'Drucken',
      'Hinweis ausblenden',
    ]);
    expect(document.querySelector('input, textarea, [contenteditable="true"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Drucken' }));
    expect(print).toHaveBeenCalledTimes(1);

    // The X hides the notice for this link (stored without the raw token).
    fireEvent.click(screen.getByRole('button', { name: 'Hinweis ausblenden' }));
    await waitFor(() => expect(screen.queryByText('Ablauf-Ansicht.')).toBeNull());
    const stored = localStorage.getItem(READ_ONLY_NOTICE_STORAGE_KEY) ?? '';
    expect(stored).toMatch(/"a:/);
    expect(stored).not.toContain(TOKEN);
    fireEvent.click(screen.getByRole('button', { name: 'Ablauf – Hinweis anzeigen' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Ablauf-Ansicht.');
  });

  it('shows a small heading per day only when the session has several days', async () => {
    const base = plan();
    serve({
      ...base,
      days: [
        { id: 'd1', title: 'Freitag' },
        { id: 'd2', title: 'Samstag', date: '2027-03-02', startTime: '10:00', items: [makeBlock({ id: 'b9', title: 'Abschluss', duration: 20 })] },
      ],
    });
    renderAgenda();
    await screen.findByRole('heading', { level: 1, name: 'Parteitag' });
    const subtitle = screen.getByText('2 Tage', { exact: false }).closest('p')!;
    expect(subtitle).toHaveTextContent('Montag, 1. März 2027 · 2 Tage');
    // On a phone neither the date nor „2 Tage“ breaks apart; the long title breaks with a hyphen.
    expect([...subtitle.children].map((part) => part.className)).toEqual(['whitespace-nowrap', 'whitespace-nowrap']);
    expect(screen.getByRole('heading', { level: 1 }).className).toContain('hyphens-auto');
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(headings).toHaveLength(2);
    expect(headings[0]).toMatch(/^Freitag · Mo\., 01\.03\.$/);
    expect(headings[1]).toMatch(/^Samstag · Di\., 02\.03\.$/);
    expect(row('Abschluss').getByText('10:00')).toBeInTheDocument();
    const second = screen.getByRole('region', { name: headings[1]! });
    expect(within(second).getAllByText(/Abschluss/)).toHaveLength(1);
  });

  it('follows a shared Live Mode run: „Jetzt“, the time left at the top, one scroll to the running block', async () => {
    const data = plan({ date: null });
    serve(data);
    api.setLiveAs(sessionId, 1, sharedRun(data, 'b2'));
    renderAgenda();
    await screen.findByRole('heading', { level: 1, name: 'Parteitag' });

    const current = rows().find((entry) => entry.dataset.agendaRow === 'b2')!;
    await waitFor(() => expect(current).toHaveAttribute('aria-current', 'step'));
    expect(within(current).getByText('Jetzt')).toBeInTheDocument();
    expect(rows().filter((entry) => entry.getAttribute('aria-current') === 'step')).toHaveLength(1);
    expect(rows().find((entry) => entry.dataset.agendaRow === 'b1')).toHaveAttribute('data-state', 'past');

    const stripElement = document.querySelector<HTMLElement>('[data-agenda-live]')!;
    const strip = within(stripElement);
    expect(strip.getByText('Jetzt')).toBeInTheDocument();
    // The notice sits below the sticky strip (as in the planner), so it is read and collapses.
    const noticeElement = document.querySelector('[data-readonly-notice]');
    expect(noticeElement).not.toBeNull();
    expect(stripElement.compareDocumentPosition(noticeElement!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(strip.getByText('Rede')).toBeInTheDocument();
    expect(strip.getByRole('timer')).toBeInTheDocument();
    expect(strip.getByText(/^Danach: Aussprache · \d{2}:\d{2}$/)).toBeInTheDocument();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toBe(current);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });

    // The owner moves on: the next poll brings it; the view does not scroll again.
    api.setLiveAs(sessionId, 1, sharedRun(data, 'c1'));
    pollNow();
    await waitFor(() => expect(rows().find((entry) => entry.dataset.agendaRow === 'c1')).toHaveAttribute('aria-current', 'step'));
    // Both rooms run side by side.
    expect(rows().find((entry) => entry.dataset.agendaRow === 'c2')).toHaveAttribute('aria-current', 'step');
    expect(strip.getByText('Forum 1 (Saal A) · Forum 2 (Raum 2)')).toBeInTheDocument();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(api.requests.some((request) => /^\/agenda\/[^/]+\/version$/.test(request.path))).toBe(true);
  });

  it('jumps without animation when reduced motion is preferred', async () => {
    const data = plan({ date: null });
    serve(data);
    api.setLiveAs(sessionId, 1, sharedRun(data, 'b6'));
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    renderAgenda();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' }));
  });

  it('reloads after a change and keeps the last state with a notice when the link is turned off', async () => {
    serve();
    renderAgenda();
    await screen.findByRole('heading', { level: 1, name: 'Parteitag' });

    const changed = plan();
    changed.items[0] = { ...changed.items[0], title: 'Eröffnung' };
    api.editSessionAs(sessionId, 1, changed);
    pollNow();
    await waitFor(() => expect(rowTitles()[0]).toBe('Eröffnung'));

    api.sessions.get(sessionId)!.agendaToken = null;
    pollNow();
    expect(await screen.findByText('Link deaktiviert.')).toBeInTheDocument();
    expect(screen.getByText('Dieser Link wurde deaktiviert oder ersetzt. Du siehst den zuletzt geladenen Stand.')).toBeInTheDocument();
    expect(rowTitles()[0]).toBe('Eröffnung');
    // No more polling once the link is gone.
    const requests = api.requests.length;
    pollNow();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(api.requests).toHaveLength(requests);
  });

  it('says that an unknown or replaced link no longer works', async () => {
    serve();
    renderAgenda('public-token-1');
    expect(await screen.findByText('Dieser Link gilt nicht mehr')).toBeInTheDocument();
    expect(api.requests.map((request) => request.path)).toEqual(['/agenda/public-token-1']);
  });
});
