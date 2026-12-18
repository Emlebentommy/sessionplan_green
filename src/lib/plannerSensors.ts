/**
 * plannerSensors — the planner's pointer sensor.
 *
 * dnd-kit's PointerSensor also handles touch (a touch fires `pointerdown`
 * before `touchstart`, so the TouchSensor never gets the gesture). For block
 * drags (by the drag handle, `touch-action: none`) its activation stays as
 * configured. Every row of a tool panel (categories, structure tiles,
 * templates, persons, teams; `isPanelDragId`) lets the panel scroll
 * vertically (`touch-action: pan-y`), so a touch on it starts a drag only by
 * a sideways swipe; moving up or down first gives the gesture back to
 * scrolling. Mouse and pen drag those rows in any direction.
 */
import { PointerSensor, type PointerActivationConstraint, type PointerSensorOptions, type PointerSensorProps } from '@dnd-kit/core';
import { isPanelDragId } from '@/lib/peopleDrop';

/** Pixels of a sideways (start) or vertical (give back to scrolling) touch move on a panel row. */
export const PEOPLE_TOUCH_SWIPE_PX = 8;

const PEOPLE_TOUCH_ACTIVATION: PointerActivationConstraint = {
  distance: { x: PEOPLE_TOUCH_SWIPE_PX },
  tolerance: { y: PEOPLE_TOUCH_SWIPE_PX },
};

/** The sensor options for one pointer-down: a touch on a panel row needs a sideways swipe. */
export const plannerPointerOptions = (
  props: Pick<PointerSensorProps, 'active' | 'event' | 'options'>,
): PointerSensorOptions => {
  const touch = (props.event as Partial<PointerEvent> | null)?.pointerType === 'touch';
  if (!touch || !isPanelDragId(props.active)) return props.options;
  return { ...props.options, activationConstraint: PEOPLE_TOUCH_ACTIVATION };
};

export class PlannerPointerSensor extends PointerSensor {
  constructor(props: PointerSensorProps) {
    super({ ...props, options: plannerPointerOptions(props) });
  }
}
