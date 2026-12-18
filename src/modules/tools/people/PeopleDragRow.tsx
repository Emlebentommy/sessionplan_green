/**
 * PeopleDragRow — a row of „Mitwirkende“ (a person, or a team's header):
 * the row's name part is a button (`data-tool-row`; click or Enter opens
 * its view, `onActivate`) that can also be dragged: persons onto blocks,
 * rooms and teams, teams onto blocks and rooms (src/lib/peopleDrop.ts).
 *
 * Only the name part starts a drag; the row's „…“ stays a button of its
 * own. Pointer only: no keyboard drag (the keyboard assigns through the
 * card's „+“, the details dialog and „Person bearbeiten“). On touch the name
 * lets vertical swipes scroll the list (`touch-action: pan-y`), so a
 * sideways swipe starts the drag.
 * Without `enabled` (below lg, tests) the row is the same, without dragging.
 */
import type { ReactNode } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { cn } from '@/lib/utils';
import { personDragId, teamDragId, type PeopleDragData } from '@/lib/peopleDrop';

interface PeopleDragRowProps {
  data: PeopleDragData;
  /** Dragging is offered (≥ lg, editable plan; a team needs members). */
  enabled: boolean;
  className?: string;
  /** Extra attributes of the row (e.g. `data-team-id`). */
  rowAttributes?: Record<string, string>;
  /** The draggable part: avatar or colour dot, name, badges. */
  handle: ReactNode;
  handleClassName?: string;
  /** After the handle: the row's „…“. */
  actions?: ReactNode;
  /** Click or Enter on the name: opens the row's view („Person bearbeiten“). */
  onActivate?: () => void;
  /** Accessible name of the row button. */
  label?: string;
  /** Tooltip: the full name. */
  title?: string;
}

const dragId = (data: PeopleDragData) => (data.type === 'person' ? personDragId(data.personId) : teamDragId(data.teamId));

const handleAttributes = (data: PeopleDragData) =>
  data.type === 'person' ? { 'data-person-drag': data.personId } : { 'data-team-drag': data.teamId };

const BASE_HANDLE = 'tools-row ui-focus flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left';
const DRAG_HANDLE = 'cursor-grab active:cursor-grabbing touch-pan-y select-none [-webkit-touch-callout:none]';

const RowButton = ({
  data,
  handle,
  handleClassName,
  onActivate,
  label,
  title,
  activatorRef,
  listeners,
  dragging,
}: Pick<PeopleDragRowProps, 'data' | 'handle' | 'handleClassName' | 'onActivate' | 'label' | 'title'> & {
  activatorRef?: (element: HTMLElement | null) => void;
  listeners?: Record<string, unknown>;
  dragging?: boolean;
}) => (
  <button
    type="button"
    ref={activatorRef}
    {...listeners}
    {...handleAttributes(data)}
    data-tool-row=""
    aria-label={label}
    title={title}
    onClick={onActivate}
    onKeyDown={(event) => {
      // A held Enter opens the view once.
      if (event.key === 'Enter' && event.repeat) event.preventDefault();
    }}
    className={cn(BASE_HANDLE, dragging !== undefined && DRAG_HANDLE, handleClassName)}
  >
    {handle}
  </button>
);

const DraggableRow = ({ data, className, rowAttributes, actions, ...rest }: Omit<PeopleDragRowProps, 'enabled'>) => {
  const { setNodeRef, setActivatorNodeRef, listeners, isDragging } = useDraggable({ id: dragId(data), data });
  // No keyboard dragging (a panel row cannot be moved by keys in a useful way); pointer only.
  const { onKeyDown: _keyboardDrag, ...pointerListeners } = listeners ?? {};
  return (
    <div ref={setNodeRef} data-tool-item="" className={cn('tools-item group/row relative flex min-w-0 items-center', className, isDragging && 'opacity-50')} {...rowAttributes}>
      <RowButton data={data} activatorRef={setActivatorNodeRef} listeners={pointerListeners} dragging={isDragging} {...rest} />
      {actions}
    </div>
  );
};

export const PeopleDragRow = ({ enabled, ...props }: PeopleDragRowProps) => {
  if (enabled) return <DraggableRow {...props} />;
  const { data, className, rowAttributes, actions, ...rest } = props;
  return (
    <div data-tool-item="" className={cn('tools-item group/row relative flex min-w-0 items-center', className)} {...rowAttributes}>
      <RowButton data={data} {...rest} />
      {actions}
    </div>
  );
};
