import { useCallback, useRef, useState, type CSSProperties } from 'react';
import { useRevealExpand } from '@/lib/itemReveal';
import { useTranslation } from 'react-i18next';
import { useSortable } from '@dnd-kit/sortable';
import { useDroppable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import { WorkshopItem, BlockType, Person, type ItemUpdate } from '@/types/workshop';
import { SquareSplitHorizontal } from 'lucide-react';
import { ContainerDurationInput } from './atoms/ContainerDurationInput';
import { DragHandle } from './atoms/DragHandle';
import { DurationLockButton } from './atoms/DurationLockButton';
import { ExpandToggle } from './atoms/ExpandToggle';
import { ItemStartTime } from './atoms/ItemStartTime';
import { Switch } from '@/components/primitives/switch';
import { NumberStepper } from '@/components/atoms/NumberStepper';
import { cn } from '@/lib/utils';
import { BlockPreview } from './BlockPreview';
import { useDragDropContext } from '@/hooks/useDragDropContext';
import { PlayState } from '@/lib/playModeUtils';
import { PersonAvatarList } from './atoms/PersonAvatarList';
import { ItemActionsMenu } from './ItemActionsMenu';
import { AddRoomCell, AddRoomEdge } from './atoms/AddRoomEdge';
import { getItemConversions, type ItemConversionKind } from '@/lib/item-conversions';
import { BlockTitleInput } from './BlockTitleInput';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';
import { useCardPersonAssign } from '@/hooks/useCardPersonAssign';
import { AssignPersonsButton } from './atoms/AssignPersonsButton';
import { PeopleDropChip } from './atoms/PeopleDropChip';
import { usePeopleDropTarget } from '@/hooks/usePeopleDropTarget';
import { ItemHeader } from './atoms/ItemHeader';
import { LiveCardStatus } from './atoms/LiveCardStatus';
import {
  DEFAULT_LANES,
  MIN_LANES,
  MAX_LANES,
} from '@/lib/workshopDefaults';
import { SM_BREAKPOINT } from '@/lib/constants';
import { containerId } from '@/lib/dndConstants';
import type { ChildItemCallbacks } from '@/lib/timelineItemProps';
import { SameInAllLanesView } from './SameInAllLanesView';
import { ParallelLanesView } from './ParallelLanesView';
import { useIsStripHighlighted, useHoverHighlightHandlers } from '@/hooks/useHoverHighlight';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { containerColorAttributes } from '@/lib/theme/containerColor';
import { usePlannerWide } from '@/modules/planner/plannerLayout';
import { useElementWidth } from '@/hooks/useElementWidth';
import { defaultRoomColumns, isWideRoom, roomColumns, roomWidthPx } from '@/lib/plan-layout';

interface BreakoutCardProps extends ChildItemCallbacks {
  item: WorkshopItem;
  blockTypes: BlockType[];
  persons: Person[];
  showFullPreviewText?: boolean;
  timeDisplay: string | null;
  onUpdate: (updates: ItemUpdate) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onSaveToLibrary: () => void;
  onEditDetails: () => void;
  onConvert?: (kind: ItemConversionKind) => void;
  onAddChild?: (type: 'block' | 'group' | 'breakout', laneIndex?: number) => void;
  onCreateBelow?: (item: WorkshopItem) => void;
  /** Enter in the title while open: a block at the top of this container. */
  onCreateInside?: (item: WorkshopItem) => void;
  onDeleteAndFocusPrev?: (item: WorkshopItem) => void;
  parentId?: string | null;
  playState?: PlayState;
  childPlayStates?: Map<string, PlayState>;
}

export const BreakoutCard = ({
  item,
  blockTypes,
  persons,
  showFullPreviewText = false,
  timeDisplay,
  onUpdate,
  onDelete,
  onDuplicate,
  onSaveToLibrary,
  onEditDetails,
  onConvert,
  onAddChild,
  onCreateBelow,
  onCreateInside,
  onDeleteAndFocusPrev,
  parentId = null,
  playState,
  childPlayStates,
  ...childCallbacks
}: BreakoutCardProps) => {
  const { t } = useTranslation('common');
  const [isExpanded, setIsExpanded] = useState(true);
  // „Im Plan zeigen“ (activity log) opens the breakout around a shown block.
  useRevealExpand(item.id, setIsExpanded);
  const { activeParentId: contextActiveParentId, isDuplicating = false } = useDragDropContext();

  // Cross-highlight with the time-visualization strip. The breakout root
  // carries data-item-id, so the handlers live on this element — its inner
  // children (lane blocks) already publish via their own BlockCard instances.
  // Only the strip-originated hover gets the outline; timeline-originated
  // hovers get the card's normal CSS hover affordance.
  const isHighlighted = useIsStripHighlighted(item.id);
  const hoverHandlers = useHoverHighlightHandlers(item.id);
  // Persons and teams are dropped on the header (the breakout's own persons) or on a room (BreakoutLane).
  const peopleTarget = usePeopleDropTarget(item, persons);

  const isSmUp = useMediaQuery(`(min-width: ${SM_BREAKPOINT}px)`);

  // Set up droppable for sameInAllBreakouts mode
  const { setNodeRef: setDroppableRef, isOver } = useDroppable({
    id: containerId(item.id),
    disabled: !(item.sameInAllBreakouts && isExpanded) || contextActiveParentId === item.id,
    data: {
      containerId: item.id,
    },
  });

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging: isDragSource,
  } = useSortable({
    id: item.id,
    data: {
      parentId: parentId,
      laneIndex: item.laneIndex,
    },
  });
  // A copying (Alt) drag leaves the original in place, so it stays visible.
  const isDragging = isDragSource && !isDuplicating;

  // Calculate total blocks across all lanes
  const totalBlocks = item.children?.length || 0;
  const blocksPerLane = item.sameInAllBreakouts
    ? item.children?.filter((c) => (c.laneIndex ?? 0) === 0).length || 0
    : null;
  const blocksInLanes = blocksPerLane === null && item.children && item.lanes
    ? Array.from({ length: item.lanes }, (_, i) =>
        item.children!.filter((c) => (c.laneIndex ?? 0) === i).length,
      )
    : null;
  const minBlocksInLane = blocksInLanes && Math.min(...blocksInLanes);
  const maxBlocksInLane = blocksInLanes && Math.max(...blocksInLanes);

  const startTimeProps = {
    isFixed: !!item.fixedStartTime,
    onUnlock: () => onUpdate({ fixedStartTime: undefined }),
    onChange: (time: string) => onUpdate({ fixedStartTime: time }),
  };
  // Rooms side by side (sm+): 1–3 share one row, more wrap into two columns.
  // „Breite Ansicht“ (lg+): as many as fit with at least 18rem each, in balanced rows (measured).
  const lanes = item.lanes || DEFAULT_LANES;
  const readOnly = usePlannerReadOnly();
  const assignMode = useCardPersonAssign();
  const canAddRoomFromEdge = !readOnly && !item.sameInAllBreakouts && lanes < MAX_LANES;
  // Rooms of a read-only plan add nothing.
  const addChild = readOnly ? undefined : onAddChild;
  const wide = usePlannerWide();
  const measureRooms = wide && isExpanded && !item.sameInAllBreakouts;
  const roomsElementRef = useRef<HTMLDivElement | null>(null);
  const setRoomsRef = useCallback(
    (node: HTMLDivElement | null) => {
      roomsElementRef.current = node;
      setDroppableRef(node);
    },
    [setDroppableRef],
  );
  const roomsBox = useElementWidth(roomsElementRef, measureRooms);
  const defaultCols = defaultRoomColumns(lanes);
  const roomCols = measureRooms ? roomColumns(lanes, roomsBox.px, true, roomsBox.remPx) : defaultCols;
  const customRoomCols = roomCols !== defaultCols;
  // Wide rooms show their fields side by side (and empty fields with their names) like a regular card.
  const wideRooms = measureRooms && isWideRoom(roomWidthPx(roomsBox.px, roomCols, roomsBox.remPx), roomsBox.remPx);
  const roomsWrap = lanes > roomCols;
  const lastRoomRow = Math.ceil(lanes / roomCols);
  // A last row with fewer rooms leaves an empty cell: it takes the add action instead of the strip.
  const hasEmptyRoomCell = roomsWrap && lanes % roomCols !== 0;
  const roomsStyle: CSSProperties | undefined = item.sameInAllBreakouts || (!roomsWrap && !customRoomCols) ? undefined : {
    // Explicit rows: the strip's grid placement then ends at the last row, not at the padding edge.
    ...(roomsWrap && { gridTemplateRows: `repeat(${lastRoomRow}, auto)` }),
    // Wide view: more columns on screen; paper keeps the usual ones (`.breakout-rooms` in index.css).
    ...(customRoomCols && {
      gridTemplateColumns: `repeat(${roomCols}, minmax(0, 1fr))`,
      ['--room-cols-print' as string]: String(defaultCols),
    }),
  };
  const handleAddRoom = () => {
    onUpdate({ lanes: lanes + 1 });
  };

  const handleToggleDurationLock = () => onUpdate({ durationLocked: !item.durationLocked });
  // Own colour: on the root, so the card, its rooms and pills all follow it.
  const colorAttributes = containerColorAttributes(item.color, 'breakout');

  return (
    <div
      {...colorAttributes}
      className={cn(
        'flex gap-4',
        playState === 'past' && 'is-past',
      )}
    >
      {/* Time column - left side */}
      {/* group/live: hovering the time column reveals Live Mode's "continue here" (the header has its own scope) */}
      <div className="group/live hidden sm:flex flex-col items-end w-20 print:w-10 shrink-0 pt-4 print:flex">
        {timeDisplay && (
          <ItemStartTime
            {...startTimeProps}
            time={timeDisplay}
            className="flex items-center gap-1"
            unlockButtonClassName="inline-flex items-center justify-center rounded-md p-1.5 text-primary-text hover:text-foreground transition-colors print:hidden"
            lockIconClassName="h-3 w-3"
            timeButtonClassName="time-badge font-medium text-primary-text is-editable"
          />
        )}
        <div className="flex flex-col items-center gap-1 mt-1">
          <DurationLockButton
            isLocked={!!item.durationLocked}
            onToggle={handleToggleDurationLock}
            className="absolute -ml-12 mt-2 inline-flex items-center justify-center rounded-md p-1.5 text-muted-foreground hover:text-foreground transition-colors print:hidden"
            iconClassName="h-3 w-3"
          />
          <ContainerDurationInput item={item} onUpdate={onUpdate} className="duration-input w-8 h-7 print:pb-0" />
          <span className="text-xs text-muted-foreground">{t('units.min')}</span>
        </div>
        <LiveCardStatus itemId={item.id} title={item.title} variant="column" />
      </div>

      {/* Breakout card - right side */}
      <div
        ref={setNodeRef}
        data-item-id={item.id}
        style={{
          transform: CSS.Transform.toString(transform),
          transition,
          opacity: isDragging ? 0 : 1,
        }}
        className={cn(
          // No `.block-card` here: its hover outline would cover the rooms; only the header reacts.
          'breakout-card relative overflow-hidden bg-block-breakout-bg rounded-lg border-2 border-dashed border-block-breakout fade-in flex-1 transition-shadow',
          'print:border-solid print:border-gray-300 print:shadow-none',
          isDragging && 'shadow-xl ring-2 ring-primary/20 opacity-50',
          // Live Mode: a ring, not the border colour (a breakout may have that colour itself).
          playState === 'current' && 'ring-2 ring-primary ring-offset-2 ring-offset-background',
          isHighlighted && 'time-card-highlight',
        )}
      >
        {/* Header: the only part that opens the details and shows the hover state */}
        <div
          ref={peopleTarget.setNodeRef}
          // Inset (the card clips anything outside it).
          data-people-drop-inset={peopleTarget.state === 'add' || peopleTarget.state === 'already' ? peopleTarget.state : undefined}
          onClick={onEditDetails}
          {...hoverHandlers}
          className={cn(
            // group/item: hovering or focusing the header reveals its empty-field slots (BlockPreview).
            'relative group group/item flex items-start gap-3 p-4 pl-5 hover:bg-block-breakout/10 transition-colors',
            !readOnly && 'cursor-pointer',
            isExpanded && 'border-b border-b-block-breakout/20',
          )}
        >
          {/* Mobile: toggle stacked under the drag handle to free horizontal space; sm+: inline */}
          <div className="flex flex-col items-start shrink-0 sm:contents">
            <DragHandle
              label={t('actions.move')}
              attributes={attributes}
              listeners={listeners}
              // Its time row is a little taller than a block's: keep the icon centred on it
              className="max-sm:[@media(pointer:coarse)]:mt-0"
            />
            <ExpandToggle isExpanded={isExpanded} onToggle={() => setIsExpanded(!isExpanded)} stacked />
          </div>

          {/* A size container: from lg the room controls move to their own row by the card's width (index.css). */}
          <div className="item-header-container flex-1 min-w-0">
            <ItemHeader
              meta={
                <div className="flex items-center gap-2 text-xs">
                  {timeDisplay && (
                    <ItemStartTime
                      {...startTimeProps}
                      time={timeDisplay}
                      className="flex items-center gap-1"
                      unlockButtonClassName="inline-flex items-center justify-center rounded-md p-1.5 text-primary-text hover:text-foreground transition-colors print:hidden"
                      lockIconClassName="h-3 w-3"
                      timeButtonClassName="font-medium text-primary-text time-badge is-editable"
                    />
                  )}
                  <div className="flex items-center gap-1">
                    <ContainerDurationInput item={item} onUpdate={onUpdate} className="w-12 h-6" />
                    <span className="text-muted-foreground">{t('units.min')}</span>
                    <DurationLockButton
                      isLocked={!!item.durationLocked}
                      onToggle={handleToggleDurationLock}
                      className="ml-1 inline-flex items-center justify-center rounded-md p-1.5 text-muted-foreground hover:text-foreground transition-colors print:hidden"
                      iconClassName="h-3.5 w-3.5"
                    />
                  </div>
                  <LiveCardStatus itemId={item.id} title={item.title} variant="inline" />
                </div>
              }
              title={
                <BlockTitleInput
                  item={item}
                  onUpdate={onUpdate}
                  onCreateBelow={isExpanded ? onCreateInside : onCreateBelow}
                  onDeleteAndFocusPrev={onDeleteAndFocusPrev}
                  placeholderKey="block.breakoutTitlePlaceholder"
                  onClick={(e) => e.stopPropagation()}
                />
              }
              extra={
                <div className="flex items-center gap-2">
                  {!readOnly && (
                    <div className="flex items-center gap-2 print:hidden" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center gap-1">
                        <SquareSplitHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                        <NumberStepper
                          value={item.lanes || DEFAULT_LANES}
                          onValueChange={(lanes) => onUpdate({ lanes })}
                          min={MIN_LANES}
                          max={MAX_LANES}
                          label={t('dialog.rooms')}
                          decrementLabel={t('dialog.removeRoom')}
                          incrementLabel={t('dialog.addRoom')}
                        />
                      </div>
                      <div className="flex items-center gap-1.5 pl-2 border-l">
                        <label
                          htmlFor={`same-${item.id}`}
                          className="text-xs text-muted-foreground cursor-pointer select-none -mr-1"
                        >
                          <span className="hidden sm:inline">{t('dialog.sameInAllRooms')}</span>
                          <span className="sm:hidden">{t('dialog.sameInAllRoomsShort')}</span>
                        </label>
                        <Switch
                          id={`same-${item.id}`}
                          checked={item.sameInAllBreakouts || false}
                          onCheckedChange={(checked) => onUpdate({ sameInAllBreakouts: checked })}
                          className="scale-75"
                        />
                      </div>
                    </div>
                  )}

                  <span className="inline-block text-xs px-2 py-0.5 rounded-full font-medium bg-block-breakout-bg text-block-breakout-foreground">
                    Breakout
                    {totalBlocks > 0 && isSmUp && (
                      <>
                        {' • '}
                        {blocksPerLane !== null
                          ? t('block.count', { count: blocksPerLane })
                          : minBlocksInLane === maxBlocksInLane
                            ? t('block.count', { count: minBlocksInLane! })
                            : `${minBlocksInLane} – ${t('block.count_other', { count: maxBlocksInLane! })}`}
                      </>
                    )}
                  </span>
                </div>
              }
              persons={<PersonAvatarList personIds={item.personIds || []} persons={persons} />}
              // Persons of the breakout are the ones its rooms can be assigned.
              assign={assignMode !== 'off' && (
                <AssignPersonsButton item={item} persons={persons} held={assignMode === 'held'} />
              )}
              actions={
                <ItemActionsMenu
                  onEditDetails={onEditDetails}
                  onDuplicate={onDuplicate}
                  onSaveToLibrary={onSaveToLibrary}
                  conversions={onConvert ? getItemConversions(item, parentId !== null) : []}
                  onConvert={onConvert}
                  onDelete={onDelete}
                  colorOptions={{ kind: 'breakout', value: item.color, onChange: (color) => onUpdate({ color }) }}
                />
              }
              // The room controls need a row of their own on narrow cards, or the title shrinks to nothing.
              extraRow={!readOnly}
              classNames={{ meta: 'sm:hidden' }}
            />

            <BlockPreview item={item} showFullText={showFullPreviewText} onUpdate={onUpdate} />
          </div>
          <PeopleDropChip drop={peopleTarget.drop} persons={persons} />
        </div>

        {isExpanded && (
          <div
            ref={setRoomsRef}
            data-room-cols={!item.sameInAllBreakouts && customRoomCols ? roomCols : undefined}
            style={roomsStyle}
            className={cn(
              'breakout-rooms group/rooms relative bg-block-breakout-bg rounded-b-lg',
              item.sameInAllBreakouts && `p-4`,
              !item.sameInAllBreakouts && `sm:p-4 grid grid-cols-2 gap-0 sm:gap-4 pt-1`,
              // Small screens: never more than 2 rooms side by side, extra rooms wrap
              !item.sameInAllBreakouts && (item.lanes === 3 ? 'sm:grid-cols-3' : null),
              (!item.children || item.children.length === 0) && 'min-h-[100px]',
            )}
          >
            {canAddRoomFromEdge && !hasEmptyRoomCell && (
              <AddRoomEdge
                label={t('dialog.addRoom')}
                onAdd={handleAddRoom}
                // sm+: from 4 rooms on they wrap into two columns; the strip then only runs along the last row.
                style={roomsWrap ? { gridRow: `${lastRoomRow} / ${lastRoomRow + 1}` } : undefined}
                // Below sm the rooms reach the card edge: no room for the strip.
                // Like the full-height strip, it reaches 4px past the rooms.
                className={cn('w-4 min-w-0 max-sm:!hidden', roomsWrap && '-inset-y-1')}
              />
            )}
            {item.sameInAllBreakouts ? (
              <div className={cn('-m-4 p-4 rounded-b-lg', isOver && 'bg-block-breakout/10 border-primary')}>
                <SameInAllLanesView
                  {...childCallbacks}
                  item={item}
                  blockTypes={blockTypes}
                  persons={persons}
                  showFullPreviewText={showFullPreviewText}
                  onAddChild={addChild}
                  childPlayStates={childPlayStates}
                />
              </div>
            ) : (
              <ParallelLanesView
                {...childCallbacks}
                item={item}
                blockTypes={blockTypes}
                persons={persons}
                showFullPreviewText={showFullPreviewText}
                timeDisplay={timeDisplay}
                onAddChild={addChild}
                childPlayStates={childPlayStates}
                wideRooms={wideRooms}
              />
            )}
            {canAddRoomFromEdge && hasEmptyRoomCell && (
              <AddRoomCell label={t('dialog.addRoom')} onAdd={handleAddRoom} className="max-sm:!hidden" />
            )}
          </div>
        )}
      </div>
    </div>
  );
};
