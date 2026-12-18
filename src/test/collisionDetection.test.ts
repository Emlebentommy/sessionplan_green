import { describe, it, expect } from 'vitest';
import { createCustomCollisionDetection } from '@/lib/collisionDetection';
import { makeBlock, makeBreakout, makeGroup } from './test-helpers';
import { vi } from 'vitest';

// We exercise the public factory and stub @dnd-kit's helpers via a
// pointerWithin/closestCenter mock to make assertions deterministic.
vi.mock('@dnd-kit/core', async () => {
  const actual = await vi.importActual<typeof import('@dnd-kit/core')>('@dnd-kit/core');
  return {
    ...actual,
    pointerWithin: vi.fn(() => []),
    closestCenter: vi.fn(() => []),
  };
});

import * as dndKit from '@dnd-kit/core';

const makeRect = (left: number, top: number, width = 100, height = 50) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

const baseArgs = (overrides: Partial<Parameters<ReturnType<typeof createCustomCollisionDetection>>[0]> = {}) => ({
  active: { id: 'a', data: { current: { type: 'blocktype' } } } as never,
  collisionRect: makeRect(0, 0) as never,
  droppableRects: new Map() as never,
  droppableContainers: [] as never,
  pointerCoordinates: { x: 0, y: 0 } as never,
  ...overrides,
});

describe('createCustomCollisionDetection', () => {
  it('routes sidebar drags through the sidebar drag path', () => {
    const detect = createCustomCollisionDetection([], null);
    detect(baseArgs());
    expect(dndKit.pointerWithin).toHaveBeenCalled();
    expect(dndKit.closestCenter).toHaveBeenCalled();
  });

  it('routes timeline drags through the timeline path', () => {
    const detect = createCustomCollisionDetection([], null);
    detect(
      baseArgs({
        active: { id: 'b', data: { current: { type: 'timeline-item' } } } as never,
      }),
    );
    // pointerWithin is still called; closestCenter only when no item collisions
    expect(dndKit.pointerWithin).toHaveBeenCalled();
  });

  it('returns an empty list when no collisions are detected', () => {
    vi.mocked(dndKit.pointerWithin).mockReturnValueOnce([]);
    vi.mocked(dndKit.closestCenter).mockReturnValueOnce([]);

    const detect = createCustomCollisionDetection([], null);
    const result = detect(baseArgs());
    expect(result).toEqual([]);
  });

  it('prefers breakout-lane drop zones for sidebar drags', () => {
    vi.mocked(dndKit.pointerWithin).mockReturnValueOnce([
      { id: 'some-item', data: { droppableContainer: { id: 'some-item' }, value: 0 } },
      { id: 'parent-1-lane-0', data: { droppableContainer: { id: 'parent-1-lane-0' }, value: 0 } },
    ]);
    vi.mocked(dndKit.closestCenter).mockReturnValueOnce([]);

    const detect = createCustomCollisionDetection([], null);
    const result = detect(baseArgs());
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('parent-1-lane-0');
  });

  it('prefers top / bottom drop zones for sidebar drags', () => {
    vi.mocked(dndKit.pointerWithin).mockReturnValueOnce([
      { id: 'some-item', data: { droppableContainer: { id: 'some-item' }, value: 0 } },
      { id: 'drop-zone-bottom', data: { droppableContainer: { id: 'drop-zone-bottom' }, value: 0 } },
    ]);
    vi.mocked(dndKit.closestCenter).mockReturnValueOnce([]);

    const detect = createCustomCollisionDetection([], null);
    const result = detect(baseArgs());
    expect(result[0].id).toBe('drop-zone-bottom');
  });

  it('uses findParentId to prefer same-level items for timeline drags', () => {
    const child1 = makeBlock({ id: 'child1' });
    const child2 = makeBlock({ id: 'child2' });
    const group = makeGroup([child1, child2], { id: 'g1' });

    vi.mocked(dndKit.pointerWithin).mockReturnValueOnce([]);
    vi.mocked(dndKit.closestCenter).mockReturnValueOnce([
      { id: 'child1', data: { value: 0.5 } },
      { id: 'top-level', data: { value: 0.6 } },
    ]);

    const detect = createCustomCollisionDetection([group], 'g1');
    const result = detect(
      baseArgs({
        active: { id: 'child2', data: { current: { type: 'timeline-item' } } } as never,
      }),
    );
    // child1 shares parent 'g1' with the active item; top-level is cross-level.
    // The factory prefers same-level (and only falls back to cross-level if it
    // is much closer), so child1 wins here.
    expect(result[0].id).toBe('child1');
  });

  it('does not let an ancestor group capture an intra-lane breakout drag', () => {
    const laneBlock1 = makeBlock({ id: 'lane-block-1', laneIndex: 0 });
    const laneBlock2 = makeBlock({ id: 'lane-block-2', laneIndex: 0 });
    const breakout = makeBreakout([laneBlock1, laneBlock2], { id: 'breakout-1' });
    const group = makeGroup([breakout], { id: 'group-1' });

    vi.mocked(dndKit.pointerWithin).mockReturnValueOnce([
      { id: 'container-group-1', data: { value: 0 } },
    ]);
    vi.mocked(dndKit.closestCenter).mockReturnValueOnce([
      { id: 'lane-block-1', data: { value: 0.5 } },
    ]);

    const detect = createCustomCollisionDetection([group], 'breakout-1');
    const result = detect(
      baseArgs({
        active: { id: 'lane-block-2', data: { current: { parentId: 'breakout-1', laneIndex: 0 } } } as never,
        droppableRects: new Map([['breakout-1', makeRect(0, 0)]]) as never,
      }),
    );

    expect(result[0].id).toBe('lane-block-1');
  });

  it('allows moving a breakout-lane block into its enclosing group outside the breakout', () => {
    const laneBlock = makeBlock({ id: 'lane-block', laneIndex: 0 });
    const breakout = makeBreakout([laneBlock], { id: 'breakout-1' });
    const group = makeGroup([breakout], { id: 'group-1' });

    vi.mocked(dndKit.pointerWithin).mockReturnValueOnce([
      { id: 'container-group-1', data: { value: 0 } },
    ]);
    vi.mocked(dndKit.closestCenter).mockReturnValueOnce([]);

    const detect = createCustomCollisionDetection([group], 'breakout-1');
    const result = detect(
      baseArgs({
        active: { id: 'lane-block', data: { current: { parentId: 'breakout-1', laneIndex: 0 } } } as never,
        pointerCoordinates: { x: 150, y: 150 } as never,
        droppableRects: new Map([['breakout-1', makeRect(0, 0)]]) as never,
      }),
    );

    expect(result[0].id).toBe('container-group-1');
  });
});

describe('person and team drags (package DND)', () => {
  const container = (id: string, data: Record<string, unknown> | undefined, node: HTMLElement | null = null) =>
    ({ id, data: { current: data }, node: { current: node }, rect: { current: null }, disabled: false, key: id });
  const hit = (c: ReturnType<typeof container>) => ({ id: c.id, data: { droppableContainer: c, value: 0 } });
  const card = (itemId: string, node?: HTMLElement) => container(`people:${itemId}`, { type: 'people-target', itemId }, node);
  const team = (teamId: string | null, node?: HTMLElement) => container(`team-drop:${teamId ?? ''}`, { type: 'team-target', teamId }, node);
  const lane = (parentId: string, laneIndex: number, node?: HTMLElement) =>
    container(`${parentId}-lane-${laneIndex}`, { type: 'breakout-lane', parentId, laneIndex }, node);
  const sortable = (id: string, node?: HTMLElement) => container(id, { sortable: {}, parentId: null }, node);
  const groupBox = (id: string, node?: HTMLElement) => container(`container-${id}`, { containerId: id }, node);
  const person = { id: 'person:a', data: { current: { type: 'person', personId: 'a' } } } as never;
  const teamDrag = { id: 'team:t', data: { current: { type: 'team', teamId: 't' } } } as never;
  const noDom = () => undefined;

  describe('by measured rects (no browser hit test)', () => {
    it('prefers a team for a person drag, and never offers teams to a team drag', () => {
      const t = team('tech');
      const c = card('b1');
      vi.mocked(dndKit.pointerWithin).mockReturnValue([hit(c), hit(t)]);
      const detect = createCustomCollisionDetection([], null, { hitTest: noDom });
      expect(detect(baseArgs({ active: person, pointerCoordinates: { x: 5, y: 5 } as never }))[0].id).toBe('team-drop:tech');
      expect(detect(baseArgs({ active: teamDrag, pointerCoordinates: { x: 5, y: 5 } as never }))[0].id).toBe('people:b1');
      vi.mocked(dndKit.pointerWithin).mockReset();
      vi.mocked(dndKit.pointerWithin).mockReturnValue([]);
    });

    it('takes the smallest card (a block in a room beats the room and a larger card)', () => {
      const big = card('br');
      const small = card('r1');
      const room = lane('br', 0);
      vi.mocked(dndKit.pointerWithin).mockReturnValueOnce([hit(room), hit(big), hit(small)]);
      const detect = createCustomCollisionDetection([], null, { hitTest: noDom });
      const result = detect(baseArgs({
        active: person,
        pointerCoordinates: { x: 5, y: 5 } as never,
        droppableRects: new Map([['people:br', makeRect(0, 0, 800, 400)], ['people:r1', makeRect(0, 0, 300, 100)], ['br-lane-0', makeRect(0, 0, 400, 300)]]) as never,
      }));
      expect(result.map((r) => r.id)).toEqual(['people:r1']);
    });

    it('falls back to a room when no card is under the pointer', () => {
      const room = lane('br', 1);
      vi.mocked(dndKit.pointerWithin).mockReturnValueOnce([hit(groupBox('g1')), hit(room)]);
      const detect = createCustomCollisionDetection([], null, { hitTest: noDom });
      expect(detect(baseArgs({ active: person, pointerCoordinates: { x: 5, y: 5 } as never })).map((r) => r.id)).toEqual(['br-lane-1']);
    });

    it('ignores containers, sortable items and drop zones, and never asks closestCenter', () => {
      vi.mocked(dndKit.closestCenter).mockClear();
      vi.mocked(dndKit.pointerWithin).mockReturnValueOnce([
        hit(groupBox('g1')),
        hit(sortable('b1')),
        hit(container('drop-zone-top', undefined)),
      ]);
      const detect = createCustomCollisionDetection([], null, { hitTest: noDom });
      expect(detect(baseArgs({ active: person, pointerCoordinates: { x: 5, y: 5 } as never }))).toEqual([]);
      expect(dndKit.closestCenter).not.toHaveBeenCalled();
    });

    it('has no target without pointer coordinates', () => {
      const detect = createCustomCollisionDetection([], null, { hitTest: noDom });
      expect(detect(baseArgs({ active: person, pointerCoordinates: null as never }))).toEqual([]);
    });
  });

  describe('by what is really under the pointer (browser hit test)', () => {
    const build = () => {
      const root = document.createElement('div');
      const blockNode = document.createElement('div');
      const blockTitle = document.createElement('span');
      blockNode.append(blockTitle);
      const roomNode = document.createElement('div');
      const roomBlock = document.createElement('div');
      const roomEmpty = document.createElement('p');
      roomNode.append(roomBlock, roomEmpty);
      const teamNode = document.createElement('div');
      const teamRow = document.createElement('span');
      teamNode.append(teamRow);
      const header = document.createElement('header');
      root.append(blockNode, roomNode, teamNode, header);
      return { blockNode, blockTitle, roomNode, roomBlock, roomEmpty, teamNode, teamRow, header };
    };

    it('finds the innermost target that contains the topmost element', () => {
      vi.mocked(dndKit.pointerWithin).mockClear();
      const dom = build();
      const containers = [card('b1', dom.blockNode), lane('br', 0, dom.roomNode), card('r1', dom.roomBlock), team('tech', dom.teamNode), sortable('b1', dom.blockNode)];
      const at = (element: Element | null) => createCustomCollisionDetection([], null, { hitTest: () => element })(
        baseArgs({ active: person, pointerCoordinates: { x: 1, y: 1 } as never, droppableContainers: containers as never }),
      ).map((r) => r.id);
      expect(at(dom.blockTitle)).toEqual(['people:b1']);
      expect(at(dom.roomBlock)).toEqual(['people:r1']);
      expect(at(dom.roomEmpty)).toEqual(['br-lane-0']);
      expect(at(dom.teamRow)).toEqual(['team-drop:tech']);
      // Something on top of the plan (sticky header, a toast) or nothing at all: no target,
      // even where a card's measured rect would be.
      expect(at(dom.header)).toEqual([]);
      expect(at(null)).toEqual([]);
      expect(dndKit.pointerWithin).not.toHaveBeenCalled();
    });

    it('never gives a team drag a team', () => {
      const dom = build();
      const detect = createCustomCollisionDetection([], null, { hitTest: () => dom.teamRow });
      expect(detect(baseArgs({ active: teamDrag, pointerCoordinates: { x: 1, y: 1 } as never, droppableContainers: [team('tech', dom.teamNode)] as never }))).toEqual([]);
    });
  });

  it('keeps person/team targets away from block-type and timeline drags', () => {
    // Values queued by earlier tests must not leak in.
    vi.mocked(dndKit.pointerWithin).mockReset();
    vi.mocked(dndKit.closestCenter).mockReset();
    const stale = [hit(card('b1')), hit(team('tech'))];
    vi.mocked(dndKit.pointerWithin).mockReturnValueOnce(stale);
    vi.mocked(dndKit.closestCenter).mockReturnValueOnce(stale);
    const detect = createCustomCollisionDetection([], null);
    expect(detect(baseArgs())).toEqual([]);
    vi.mocked(dndKit.pointerWithin).mockReturnValueOnce(stale);
    vi.mocked(dndKit.closestCenter).mockReturnValueOnce([...stale, { id: 'b2', data: { value: 1 } }]);
    const timeline = detect(baseArgs({ active: { id: 'b3', data: { current: { parentId: null } } } as never }));
    expect(timeline.map((r) => r.id)).toEqual(['b2']);
  });
});
