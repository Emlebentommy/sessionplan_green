import { describe, expect, it } from 'vitest';
import {
  defaultRoomColumns,
  isWideRoom,
  isWideView,
  roomColumns,
  roomWidthPx,
  sanitizeLayout,
  withWideView,
} from '@/lib/plan-layout';
import { createEmptyWorkshop, type WorkshopData } from '@/types/workshop';

const plan = (extra: Record<string, unknown> = {}): WorkshopData =>
  ({ ...createEmptyWorkshop(), ...extra }) as WorkshopData;

describe('isWideView', () => {
  it('is true only for layout.wide === true', () => {
    expect(isWideView(plan({ layout: { wide: true } }))).toBe(true);
    expect(isWideView(plan())).toBe(false);
    for (const layout of [null, {}, { wide: false }, { wide: 'ja' }, { wide: 1 }, [true], 'wide', true]) {
      expect(isWideView({ layout })).toBe(false);
    }
  });
});

describe('withWideView', () => {
  it('switching on stores exactly { wide: true } and keeps everything else', () => {
    const base = plan({
      days: [{ id: 'd1', title: 'Tag 1' }, { id: 'd2', title: 'Tag 2', items: [] }],
      builtinFields: { material: { enabled: true } },
    });
    const next = withWideView(base, true);
    expect(next).not.toBe(base);
    expect(next.layout).toEqual({ wide: true });
    const { layout: _layout, ...rest } = next;
    expect(rest).toEqual(base);
    expect(next.days).toBe(base.days);
    expect(next.items).toBe(base.items);
  });

  it('switching off removes the key', () => {
    const next = withWideView(plan({ layout: { wide: true } }), false);
    expect(next).not.toHaveProperty('layout');
  });

  it('returns the same object when nothing changes', () => {
    const off = plan();
    expect(withWideView(off, false)).toBe(off);
    const on = plan({ layout: { wide: true } });
    expect(withWideView(on, true)).toBe(on);
  });

  it('rewrites a layout that may not be stored', () => {
    expect(withWideView(plan({ layout: { wide: 'ja' } }), true).layout).toEqual({ wide: true });
    expect(withWideView(plan({ layout: { wide: true, extra: 1 } }), true).layout).toEqual({ wide: true });
    expect(withWideView(plan({ layout: { wide: 'ja' } }), false)).not.toHaveProperty('layout');
  });
});

describe('sanitizeLayout', () => {
  it('keeps only { wide: true }', () => {
    expect(sanitizeLayout({ wide: true })).toEqual({ wide: true });
    expect(sanitizeLayout({ wide: true, extra: 1 })).toEqual({ wide: true });
    for (const value of [undefined, null, {}, { wide: false }, { wide: 'ja' }, { extra: 1 }, [], 'wide']) {
      expect(sanitizeLayout(value)).toBeUndefined();
    }
  });
});

describe('roomColumns', () => {
  // Widths of the rooms grid (incl. 2rem padding) as measured: normal column, then wide at 1280/1600/2560.
  const widths = [876, 1116, 1332, 1652, 2336];
  const lanesList = [1, 2, 3, 4, 5, 7, 10];

  it('keeps the usual columns outside wide view or before measuring', () => {
    for (const lanes of lanesList) {
      for (const width of widths) {
        expect(roomColumns(lanes, width, false)).toBe(defaultRoomColumns(lanes));
      }
      expect(roomColumns(lanes, 0, true)).toBe(defaultRoomColumns(lanes));
    }
    expect(defaultRoomColumns(3)).toBe(3);
    expect(defaultRoomColumns(2)).toBe(2);
    expect(defaultRoomColumns(5)).toBe(2);
  });

  it('puts as many rooms side by side as fit, in balanced rows', () => {
    // 1332 px: (1332 − 32 + 16) / (288 + 16) = 4 fit → 5 rooms as 3 + 2, 4 rooms in one row.
    expect(roomColumns(5, 1332, true)).toBe(3);
    expect(roomColumns(4, 1332, true)).toBe(4);
    // 2336 px: 7 fit → 10 rooms as 5 + 5, 7 rooms in one row.
    expect(roomColumns(10, 2336, true)).toBe(5);
    expect(roomColumns(7, 2336, true)).toBe(7);
    // Normal column width: nothing changes.
    expect(roomColumns(5, 876, true)).toBe(2);
    expect(roomColumns(4, 876, true)).toBe(2);
  });

  it('is never fewer than usual and never more than there are rooms', () => {
    for (const lanes of lanesList) {
      for (const width of widths) {
        const cols = roomColumns(lanes, width, true);
        expect(cols).toBeGreaterThanOrEqual(defaultRoomColumns(lanes));
        expect(cols).toBeLessThanOrEqual(Math.max(lanes, defaultRoomColumns(lanes)));
        // Every room keeps at least 18rem once more than the usual columns are used.
        if (cols > defaultRoomColumns(lanes)) expect(roomWidthPx(width, cols)).toBeGreaterThanOrEqual(18 * 16);
      }
    }
  });

  it('follows the root font size', () => {
    // 1332 px at 20px/rem: (1332 − 40 + 20) / (360 + 20) = 3 fit → 5 rooms as 3 + 2.
    expect(roomColumns(5, 1332, true, 20)).toBe(3);
    // 1116 px at 20px/rem: 2 fit → usual columns.
    expect(roomColumns(5, 1116, true, 20)).toBe(2);
  });
});

describe('wide rooms', () => {
  it('a room is wide from 26rem', () => {
    expect(roomWidthPx(1332, 3)).toBeCloseTo((1332 - 32 - 32) / 3);
    expect(isWideRoom(roomWidthPx(1332, 3))).toBe(true); // 422.7 px ≥ 416 px
    expect(isWideRoom(roomWidthPx(1332, 4))).toBe(false); // 313 px
    expect(isWideRoom(415)).toBe(false);
    expect(isWideRoom(416)).toBe(true);
    expect(isWideRoom(0)).toBe(false);
    expect(roomWidthPx(0, 3)).toBe(0);
  });
});
