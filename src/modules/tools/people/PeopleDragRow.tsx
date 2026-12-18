/**
 * PeopleDragRow — a row of „Mitwirkende“ (a person, or a team's header) whose
 * name part can be dragged: persons onto blocks, rooms and teams, teams onto
 * blocks and rooms (src/lib/peopleDrop.ts).
 *
 * Only the name part (`handle`) starts a drag; the row's actions stay
 * buttons. Pointer only: the row gets no role, tab stop or keyboard drag
 * (the keyboard assigns through the card's „+“, the details dialog and the
 * person form). On touch the name lets vertical swipes scroll the list
 * (`touch-action: pan-y`), so a sideways swipe starts the drag.
 * Without `enabled` (below lg, tests) the row is the same, without dragging.
 */
import type { ReactNode } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { cn } from '@/lib/utils';
import { personDragId, teamDragId, type PeopleDragData } from '@/lib/peopleDrop';

interface PeopleDragRowProps {
  data: PeopleDragData;
  /** Dragging is offered (docked sidebar, editable plan; a team needs members). */
  enabled: boolean;
  className?: string;
  /** Extra attributes of the row (e.g. `data-team-id`). */
  rowAttributes?: Record<string, string>;
  /** The draggable part: avatar or colour dot, name, badges. */
  handle: ReactNode;
  handleClassName?: string;
  /** After the handle: the row's actions. */
  actions?: ReactNode;
}

const dragId = (data: PeopleDragData) => (data.type === 'person' ? personDragId(data.personId) : teamDragId(data.teamId));

const handleAttributes = (data: PeopleDragData) =>
  data.type === 'person' ? { 'data-person-drag': data.personId } : { 'data-team-drag': data.teamId };

const BASE_HANDLE = 'flex min-w-0 flex-1 items-center gap-3';
const DRAG_HANDLE = 'cursor-grab active:cursor-grabbing touch-pan-y select-none [-webkit-touch-callout:none]';

const DraggableRow = ({ data, className, rowAttributes, handle, handleClassName, actions }: Omit<PeopleDragRowProps, 'enabled'>) => {
  const { setNodeRef, setActivatorNodeRef, listeners, isDragging } = useDraggable({ id: dragId(data), data });
  // No keyboard dragging (a sidebar row cannot be moved by keys in a useful way); pointer only.
  const { onKeyDown: _keyboardDrag, ...pointerListeners } = listeners ?? {};
  return (
    <div ref={setNodeRef} className={cn(className, isDragging && 'opacity-50')} {...rowAttributes}>
      <span ref={setActivatorNodeRef} {...pointerListeners} {...handleAttributes(data)} className={cn(BASE_HANDLE, DRAG_HANDLE, handleClassName)}>
        {handle}
      </span>
      {actions}
    </div>
  );
};

export const PeopleDragRow = ({ enabled, ...props }: PeopleDragRowProps) => {
  if (enabled) return <DraggableRow {...props} />;
  const { className, rowAttributes, handle, handleClassName, actions } = props;
  return (
    <div className={className} {...rowAttributes}>
      <span className={cn(BASE_HANDLE, handleClassName)}>{handle}</span>
      {actions}
    </div>
  );
};
