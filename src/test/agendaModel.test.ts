/**
 * agendaModel: the Ablauf-Link's plan as a flat, chronological list, with the
 * times of the same schedule Live Mode and the cards use (buildLiveSteps).
 */
import { describe, expect, it } from 'vitest';
import { agendaRows, buildAgenda, type AgendaEntry } from '@/modules/agenda/agendaModel';
import { buildLiveSteps } from '@/lib/liveSchedule';
import { calculateBlockTime, calculateNestedBlockTime } from '@/lib/workshopUtils';
import type { WorkshopData, WorkshopItem } from '@/types/workshop';
import { emptySessionData } from './fake-api';
import { makeBlock, makeBreakout, makeGroup } from './test-helpers';

const data = (items: WorkshopData['items'], startTime: string | null = '09:00', extra: Partial<WorkshopData> = {}): WorkshopData => ({
  ...emptySessionData('Ablauf'),
  workshop: { title: 'Ablauf', description: '', date: '2027-03-01', startTime },
  blockTypes: [{ id: 'talk', name: 'Vortrag', color: '#2563EB' }],
  items,
  ...extra,
});

const describeEntry = (entry: AgendaEntry) =>
  entry.kind === 'row'
    ? `${entry.row.clock ?? '–'} ${entry.row.title}`
    : `[${entry.rows.map((row) => `${row.clock ?? '–'} ${row.title}@${row.room!.index}${row.room!.name ? `:${row.room!.name}` : ''}`).join(' | ')}]`;

describe('buildAgenda', () => {
  it('lists the blocks of groups and breakouts flat, with the planner times', () => {
    const plan = data([
      makeBlock({ id: 'a', title: 'A', duration: 10, blockTypeId: 'talk' }),
      makeGroup([makeBlock({ id: 'g1', title: 'G1', duration: 20 }), makeBlock({ id: 'g2', title: 'G2', duration: 10 })], { id: 'g', duration: 30 }),
      makeBreakout(
        [
          makeBlock({ id: 'l1', title: 'L1', duration: 20, laneIndex: 1 }),
          makeBlock({ id: 'l0', title: 'L0', duration: 30, laneIndex: 0 }),
          makeBlock({ id: 'l1b', title: 'L1b', duration: 10, laneIndex: 1 }),
        ],
        { id: 'r', lanes: 2, duration: 30, laneNames: { 1: 'Saal B' } },
      ),
      makeBlock({ id: 'z', title: 'Z', duration: 5, blockTypeId: 'gone' }),
    ]);
    const [day] = buildAgenda(plan);
    expect(day.entries.map(describeEntry)).toEqual([
      '09:00 A',
      '09:10 G1',
      '09:30 G2',
      '[09:40 L0@0 | 09:40 L1@1:Saal B | 10:00 L1b@1:Saal B]',
      '10:10 Z',
    ]);
    const rows = agendaRows([day]);
    expect(rows.find((row) => row.id === 'a')!.blockType).toEqual({ id: 'talk', name: 'Vortrag', color: '#2563EB' });
    // An unknown category is simply not shown.
    expect(rows.find((row) => row.id === 'z')!.blockType).toBeNull();
    expect(rows.find((row) => row.id === 'l1b')).toMatchObject({ duration: 10, startMin: 60 });

    // Same times as Live Mode.
    const steps = buildLiveSteps(plan.items, '09:00');
    expect(rows.find((row) => row.id === 'z')!.startMin).toBe(steps.find((step) => step.id === 'z')!.plannedStartMin);
    expect(rows.find((row) => row.id === 'g2')!.startMin).toBe(steps.find((step) => step.id === 'g2')!.plannedStartMin);
  });

  it('shows the blocks of a breakout with the same content in all rooms once, and nothing for empty containers', () => {
    const [day] = buildAgenda(data([
      makeGroup([], { id: 'empty-group', duration: 15 }),
      makeBreakout([makeBlock({ id: 's1', title: 'S1', duration: 15 }), makeBlock({ id: 's2', title: 'S2', duration: 5 })], {
        id: 'same', lanes: 3, sameInAllBreakouts: true, duration: 20,
      }),
      makeBreakout([], { id: 'empty-breakout', lanes: 2, duration: 10 }),
      makeBlock({ id: 'end', title: 'Ende', duration: 5 }),
    ]));
    expect(day.entries.map(describeEntry)).toEqual(['09:15 S1', '09:30 S2', '09:45 Ende']);
    expect(agendaRows([day]).every((row) => row.room === null)).toBe(true);
  });

  it('keeps the list chronological when a fixed start time lies before the blocks around it', () => {
    const [day] = buildAgenda(data([
      makeBlock({ id: 'a', title: 'A', duration: 60 }),
      makeBlock({ id: 'b', title: 'B', duration: 10, fixedStartTime: '09:30' }),
      makeBlock({ id: 'c', title: 'C', duration: 10 }),
    ]));
    expect(day.entries.map(describeEntry)).toEqual(['09:00 A', '09:30 B', '09:40 C']);
  });

  it('has no clock without a start time, and gives every further day its own start', () => {
    const noTime = buildAgenda(data([makeBlock({ id: 'a', title: 'A', duration: 10 }), makeBlock({ id: 'b', title: 'B', duration: 5 })], null));
    expect(noTime[0].startTime).toBeNull();
    expect(agendaRows(noTime).map((row) => [row.clock, row.startMin])).toEqual([[null, 0], [null, 10]]);

    const days = buildAgenda(data([makeBlock({ id: 'a', title: 'A', duration: 10 })], '09:00', {
      days: [
        { id: 'd1', title: 'Freitag' },
        { id: 'd2', title: 'Samstag', date: '2027-03-02', startTime: '13:30', items: [makeBlock({ id: 'x', title: 'X', duration: 10 })] },
        { id: 'd3', items: [] },
      ],
    }));
    expect(days.map((day) => [day.id, day.title ?? null, day.date, day.startTime])).toEqual([
      ['d1', 'Freitag', '2027-03-01', '09:00'],
      ['d2', 'Samstag', '2027-03-02', '13:30'],
      ['d3', null, null, null],
    ]);
    expect(days.map((day) => day.entries.map(describeEntry))).toEqual([['09:00 A'], ['13:30 X'], []]);
  });

  it('shows the fixed start times (and what follows them) of a day without a start time, as the cards do', () => {
    const plan = data([
      makeBlock({ id: 'a', title: 'A', duration: 30 }),
      makeBlock({ id: 'b', title: 'B', duration: 20, fixedStartTime: '10:00' }),
      makeBlock({ id: 'c', title: 'C', duration: 15 }),
      makeGroup([makeBlock({ id: 'g1', title: 'G1', duration: 10 }), makeBlock({ id: 'g2', title: 'G2', duration: 5, fixedStartTime: '11:00' })], { id: 'g', duration: 15 }),
      makeBreakout([makeBlock({ id: 'l0', title: 'L0', duration: 10, laneIndex: 0 }), makeBlock({ id: 'l1', title: 'L1', duration: 5, laneIndex: 1 })], { id: 'r', lanes: 2, duration: 10 }),
    ], null);
    const rows = agendaRows(buildAgenda(plan));
    expect(Object.fromEntries(rows.map((row) => [row.id, row.clock]))).toEqual({
      a: null, b: '10:00', c: '10:20', g1: '10:35', g2: '11:00', l0: '10:50', l1: '10:50',
    });
  });

  it('gives every row the time of its card, with and without a start time (random plans)', () => {
    let seed = 20261216;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const pick = <T,>(list: T[]): T => list[Math.floor(random() * list.length)];
    let next = 0;
    const fixed = () => (random() < 0.2 ? { fixedStartTime: `${String(Math.floor(random() * 24)).padStart(2, '0')}:${pick(['00', '15', '30', '45'])}` } : {});
    const block = (laneIndex?: number) =>
      makeBlock({ id: `b${next++}`, title: 'B', duration: Math.floor(random() * 60), ...fixed(), ...(laneIndex !== undefined && { laneIndex }) });
    const breakout = () => {
      const lanes = 1 + Math.floor(random() * 3);
      const same = random() < 0.3;
      const children = Array.from({ length: Math.floor(random() * 4) }, () => block(same ? 0 : Math.floor(random() * lanes)));
      return makeBreakout(children, { id: `r${next++}`, lanes, duration: Math.floor(random() * 90), sameInAllBreakouts: same, ...fixed() });
    };
    const group = () => makeGroup(
      Array.from({ length: Math.floor(random() * 4) }, () => (random() < 0.3 ? breakout() : block())),
      { id: `g${next++}`, duration: Math.floor(random() * 90), ...fixed() },
    );
    // What the cards show (TimelineItemRow, GroupCard, BreakoutCard).
    const cardTimes = (items: WorkshopItem[], start: string | null) => {
      const out = new Map<string, string | null>();
      const children = (parent: WorkshopItem, time: string | null) => (parent.children ?? []).forEach((child, index) => {
        const childTime = calculateNestedBlockTime(time, parent, index);
        out.set(child.id, childTime);
        children(child, childTime);
      });
      items.forEach((item, index) => {
        const time = calculateBlockTime(start, items, index);
        out.set(item.id, time);
        children(item, time);
      });
      return out;
    };
    let mismatches = 0;
    for (let run = 0; run < 1500; run++) {
      const items = Array.from({ length: 1 + Math.floor(random() * 6) }, () => pick([block, block, group, breakout])());
      const start = pick(['08:00', '22:00', null]);
      const expected = cardTimes(items, start);
      for (const row of agendaRows(buildAgenda(data(items, start)))) {
        if (expected.get(row.id) !== row.clock) mismatches++;
      }
    }
    expect(mismatches).toBe(0);
  });
});
