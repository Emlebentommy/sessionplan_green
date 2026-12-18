import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import { WorkshopItem, BlockType, Person } from '@/types/workshop';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { EditableFieldPencil } from '@/components/atoms/EditableFieldPencil';
import { RenameInput } from '@/components/atoms/RenameInput';
import { BlockCard } from './BlockCard';
import { AddChildEdge } from './atoms/AddChildEdge';
import { GapIndicator } from './atoms/GapIndicator';
import { LanePersonPicker } from './atoms/LanePersonPicker';
import { PersonAvatarList } from './atoms/PersonAvatarList';
import { useDragDropContext, usePeopleDrag, useSortingStrategy } from '@/hooks/useDragDropContext';
import { useIsLg } from '@/hooks/use-lg';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { buildLaneId } from '@/lib/dndConstants';
import type { PlayState } from '@/lib/playModeUtils';
import { bindChildBlockActions, type ChildItemCallbacks } from '@/lib/timelineItemProps';
import { calculateFixedStartGap, getRoomName, renameBreakoutLane } from '@/lib/workshopUtils';
import { DEFAULT_LANES, MAX_ROOM_NAME_LENGTH, MIN_LANES } from '@/lib/workshopDefaults';
import { cn } from '@/lib/utils';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';
import { usePlanTeams } from '@/modules/planner/planTeams';
import { peopleDropStateOf, resolvePeopleDrop } from '@/lib/peopleDrop';
import { PeopleDropChip } from './atoms/PeopleDropChip';

interface BreakoutLaneProps extends ChildItemCallbacks {
  parentItem: WorkshopItem;
  laneIndex: number;
  laneChildren: WorkshopItem[];
  blockTypes: BlockType[];
  persons: Person[];
  showFullPreviewText?: boolean;
  parentTimeDisplay?: string | null;
  onAddChild?: (type: 'block' | 'group' | 'breakout', laneIndex?: number) => void;
  childPlayStates?: Map<string, PlayState>;
  /**
   * „Breite Ansicht“ with a wide room (≥ 26rem): its blocks show fields side by
   * side and empty fields with their names, like regular cards. Otherwise one
   * column and icon-only empty fields.
   */
  wideRoom?: boolean;
}

export const BreakoutLane = ({
  parentItem,
  laneIndex,
  laneChildren,
  blockTypes,
  persons,
  showFullPreviewText = false,
  parentTimeDisplay,
  onAddChild: onAddChildProp,
  childPlayStates,
  wideRoom = false,
  ...childCallbacks
}: BreakoutLaneProps) => {
  const readOnly = usePlannerReadOnly();
  const { onCalculateChildTime } = childCallbacks;
  // A read-only plan shows rooms with their names and people, without any way to change them.
  const onUpdateChild = readOnly ? undefined : childCallbacks.onUpdateChild;
  const onRemoveBreakoutRoom = readOnly ? undefined : childCallbacks.onRemoveBreakoutRoom;
  const onAddChild = readOnly ? undefined : onAddChildProp;
  const { activeParentId: contextActiveParentId, activeData } = useDragDropContext();
  const sortingStrategy = useSortingStrategy();
  const { t } = useTranslation('common');
  const laneId = buildLaneId(parentItem.id, laneIndex);
  const isLg = useIsLg();
  const teams = usePlanTeams();
  const canHover = useMediaQuery('(hover: hover)');

  // Disable the lane dropzone when the user is already dragging a block
  // from this same lane — otherwise dnd-kit's collision detection always picks
  // the lane dropzone (which covers the whole lane rect), and intra-lane
  // sorting breaks. The BlockCard's useSortable data carries a `laneIndex`
  // field, so we check that instead of relying on the ActiveData
  // discriminator (which is reserved for sidebar/library/new-* payloads).
  const isDraggingFromThisLane =
    contextActiveParentId === parentItem.id &&
    activeData !== undefined &&
    'laneIndex' in activeData &&
    (activeData as { laneIndex?: number }).laneIndex === laneIndex;

  const { setNodeRef, isOver } = useDroppable({
    id: laneId,
    disabled: isDraggingFromThisLane,
    data: {
      type: 'breakout-lane',
      parentId: parentItem.id,
      laneIndex,
    },
  });

  // A person or team dropped on the room goes into it (and into the breakout's own persons).
  const peopleDrag = usePeopleDrag();
  const peopleDrop = isOver && peopleDrag && !readOnly
    ? resolvePeopleDrop(peopleDrag, { kind: 'room', breakoutId: parentItem.id, laneIndex }, { items: [parentItem], persons, teams })
    : null;
  const peopleDropState = peopleDropStateOf(peopleDrop);

  const laneChildrenDurationSum = laneChildren
    .filter((child) => child)
    .reduce((sum, child) => sum + child.duration, 0);
  const laneDurationDifference = parentItem.duration - laneChildrenDurationSum;

  // An empty room adds a block wherever it is clicked; the hover shows on its add button.
  const addOnRoomClick = onAddChild && laneChildren.length === 0;
  // A room with blocks: from lg on with a pointer that can hover, a "+ Block" pill on its bottom
  // edge; otherwise (touch, small screens) the add button below its blocks.
  const showAddEdge = !!onAddChild && laneChildren.length > 0 && isLg && canHover;

  const canRemoveRoom = !!onRemoveBreakoutRoom && (parentItem.lanes || DEFAULT_LANES) > MIN_LANES;

  const defaultRoomName = `${t('block.room')} ${laneIndex + 1}`;
  const roomName = getRoomName(parentItem, laneIndex) ?? defaultRoomName;
  // The name being typed while the room is renamed; null while it shows its name.
  const [draftName, setDraftName] = useState<string | null>(null);
  const commitRoomName = () => {
    const update = draftName === null ? undefined : renameBreakoutLane(parentItem, laneIndex, draftName);
    if (update) {
      onUpdateChild?.(parentItem.id, update);
    }
    setDraftName(null);
  };

  const lanePersonIds = parentItem.lanePersons?.[laneIndex] || [];
  const availablePersons = parentItem.personIds
    ? persons.filter((p) => parentItem.personIds?.includes(p.id))
    : [];

  return (
    <div
      ref={setNodeRef}
      data-wide-room={wideRoom ? '' : undefined}
      data-people-drop-inset={peopleDropState === 'add' || peopleDropState === 'already' ? peopleDropState : undefined}
      onClick={addOnRoomClick ? () => onAddChild('block', laneIndex) : undefined}
      className={cn(
        'group/lane relative min-w-0 space-y-2 px-1 md:px-2 py-2 rounded border-2 border-dashed flex flex-col',
        // Block drags; a person or team shows its own state (data-people-drop-inset).
        isOver && !peopleDrag ? 'border-none bg-block-breakout/10' : 'border-transparent',
        addOnRoomClick && 'group/room cursor-pointer',
      )}
    >
      <div className="group/room-title flex justify-center items-center gap-2 mb-2 min-w-0">
        {canRemoveRoom && (
          <Button
            variant="plain"
            size="none"
            type="button"
            aria-label={t('dialog.removeRoom')}
            title={t('dialog.removeRoom')}
            onClick={(e) => {
              e.stopPropagation();
              // The next room moves under the pointer: a double click must not remove it too.
              if (e.detail > 1) return;
              onRemoveBreakoutRoom?.(parentItem.id, laneIndex);
            }}
            className={cn(
              // Before the name, so that it never sits next to the name's pencil.
              // Only on devices that can hover (touch uses the stepper), after the same hover delay as the add-room strip;
              // `invisible` keeps it unclickable until it shows. The stepper stays the keyboard route.
              // Negative margins: close to the name, and the reserved space barely pushes the name off centre.
              'room-no-add -ml-3 -mr-2.5 hidden h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground print:hidden',
              '[@media(hover:hover)]:inline-flex',
              'invisible opacity-0 transition-[opacity,visibility] delay-0',
              'group-hover/room-title:visible group-hover/room-title:opacity-100 group-hover/room-title:delay-300',
              'hover:bg-accent hover:text-foreground',
            )}
          >
            <X className="h-3 w-3" />
          </Button>
        )}
        {draftName !== null ? (
          <span className="room-no-add contents" onClick={(e) => e.stopPropagation()}>
            <RenameInput
              value={draftName}
              label={t('block.renameRoom')}
              placeholder={defaultRoomName}
              maxLength={MAX_ROOM_NAME_LENGTH}
              onChange={setDraftName}
              onCommit={commitRoomName}
              onCancel={() => setDraftName(null)}
              className="h-6 w-40 min-w-0 px-1.5 py-0 text-center font-medium md:text-xs"
            />
          </span>
        ) : onUpdateChild ? (
          <button
            type="button"
            title={t('block.renameRoom')}
            onClick={(e) => {
              e.stopPropagation();
              setDraftName(getRoomName(parentItem, laneIndex) ?? '');
            }}
            className="room-no-add editable-field min-w-0 max-w-full cursor-text truncate px-1 text-xs text-center font-medium text-muted-foreground"
          >
            {roomName}
            <EditableFieldPencil className="ml-1" />
          </button>
        ) : (
          <div className="min-w-0 truncate text-xs text-center font-medium text-muted-foreground">{roomName}</div>
        )}
        {/* Assigning rooms only makes sense when there is a choice of people */}
        {readOnly && <PersonAvatarList personIds={lanePersonIds} persons={persons} compact />}
        {availablePersons.length > 1 && !readOnly && (
          // Its popover renders in a portal, but React events still bubble up to the room.
          <span className="room-no-add contents" onClick={(e) => e.stopPropagation()}>
            <LanePersonPicker
              persons={availablePersons}
              teams={teams}
              selectedIds={lanePersonIds}
              onToggle={(personId) => {
                const currentLanePersons = parentItem.lanePersons || {};
                const currentIds = currentLanePersons[laneIndex] || [];
                const newIds = currentIds.includes(personId)
                  ? currentIds.filter((id) => id !== personId)
                  : [...currentIds, personId];

                onUpdateChild?.(parentItem.id, {
                  lanePersons: {
                    ...currentLanePersons,
                    [laneIndex]: newIds,
                  },
                });
              }}
            />
          </span>
        )}
      </div>
      {laneChildren.length > 0 ? (
        <>
          <SortableContext
            items={laneChildren.map((c) => c.id)}
            strategy={sortingStrategy}
          >
            <div className="space-y-2 flex-1">
              {laneChildren.map((child, laneChildIndex) => {
                const actualChildIndex = parentItem.children?.indexOf(child) || 0;
                const gapMinutes = laneChildIndex === 0
                  ? calculateFixedStartGap(child.fixedStartTime, parentTimeDisplay)
                  : calculateFixedStartGap(
                      child.fixedStartTime,
                      onCalculateChildTime?.(parentItem, parentItem.children!.indexOf(laneChildren[laneChildIndex - 1])),
                      laneChildren[laneChildIndex - 1].duration,
                    );

                return (
                  <Fragment key={child.id}>
                    <GapIndicator minutes={gapMinutes ?? 0} size="sm" />
                    <BlockCard
                      {...bindChildBlockActions(child, childCallbacks)}
                      item={child}
                      blockType={blockTypes.find((bt) => bt.id === child.blockTypeId)}
                      blockTypes={blockTypes}
                      persons={persons}
                      showFullPreviewText={showFullPreviewText}
                      stackPreviewFields={!wideRoom}
                      stackTimeAboveTitle={true}
                      timeDisplay={onCalculateChildTime?.(parentItem, actualChildIndex) || null}
                      parentId={parentItem.id}
                      parentType="breakout"
                      isNested={true}
                      playState={childPlayStates?.get(child.id)}
                    />
                  </Fragment>
                );
              })}
            </div>
          </SortableContext>

          {laneDurationDifference !== 0 && (
            <div className="mt-2">
              <GapIndicator minutes={laneDurationDifference} size="sm" />
            </div>
          )}
        </>
      ) : (
        <div className="text-center py-4 border-t text-muted-foreground text-xs flex flex-col items-center justify-center min-h-[60px] flex-1">
          <p>{t('block.noBlocks')}</p>
          {!readOnly && <p className="opacity-70 mt-0.5">{t('block.dragHere')}</p>}
        </div>
      )}

      {onAddChild && !showAddEdge && (
        <Button
          onClick={(e) => {
            e.stopPropagation();
            onAddChild?.('block', laneIndex);
          }}
          variant="ghost"
          size="sm"
          className={cn(
            'w-full mt-2 h-7 text-xs print:hidden',
            laneChildren.length > 0 && 'text-muted-foreground',
            // Not while the pointer is on a title control: a click there doesn't add a block.
            addOnRoomClick && 'group-hover/room:bg-accent group-hover/room:text-accent-foreground',
            addOnRoomClick && 'group-has-[.room-no-add:hover]/room:bg-transparent group-has-[.room-no-add:hover]/room:text-current',
          )}
        >
          <Plus className="h-3 w-3 mr-1" />
          <span className="truncate">{t('block.addBlock')}</span>
        </Button>
      )}
      {showAddEdge && (
        <AddChildEdge
          scope="lane"
          label={t('block.addBlockToRoom', { room: roomName })}
          text={t('block.addBlockShort')}
          onAdd={() => onAddChild('block', laneIndex)}
        />
      )}
      <PeopleDropChip drop={peopleDrop} persons={persons} />
    </div>
  );
};
