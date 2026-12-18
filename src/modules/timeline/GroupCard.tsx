import { useState, Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { useSortable, SortableContext } from '@dnd-kit/sortable';
import { useDroppable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import { WorkshopItem, BlockType, Person, type ItemUpdate } from '@/types/workshop';
import { Plus, SquareSplitHorizontal } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { containerId } from '@/lib/dndConstants';
import { bindChildActions, bindChildBlockActions, type ChildItemCallbacks } from '@/lib/timelineItemProps';
import { calculateChildrenDuration, calculateFixedStartGap, calculateNestedBlockTime } from '@/lib/workshopUtils';
import { ContainerDurationInput } from './atoms/ContainerDurationInput';
import { DragHandle } from './atoms/DragHandle';
import { DurationLockButton } from './atoms/DurationLockButton';
import { ExpandToggle } from './atoms/ExpandToggle';
import { ItemStartTime } from './atoms/ItemStartTime';
import { cn } from '@/lib/utils';
import { BlockPreview } from './BlockPreview';
import { useDragDropContext, useSortingStrategy } from '@/hooks/useDragDropContext';
import { BlockCard } from './BlockCard';
import { BreakoutCard } from './BreakoutCard';
import { PlayState } from '@/lib/playModeUtils';
import { PersonAvatarList } from './atoms/PersonAvatarList';
import { ItemActionsMenu } from './ItemActionsMenu';
import { getItemConversions, type ItemConversionKind } from '@/lib/item-conversions';
import { GapIndicator } from './atoms/GapIndicator';
import { BlockTitleInput } from './BlockTitleInput';
import { ItemHeader } from './atoms/ItemHeader';
import { LiveCardStatus } from './atoms/LiveCardStatus';
import { AddChildEdge } from './atoms/AddChildEdge';
import { useRevealExpand } from '@/lib/itemReveal';
import { useIsLg } from '@/hooks/use-lg';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { containerColorAttributes } from '@/lib/theme/containerColor';
import { useHoverHighlightHandlers } from '@/hooks/useHoverHighlight';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';
import { useCardPersonAssign } from '@/hooks/useCardPersonAssign';
import { AssignPersonsButton } from './atoms/AssignPersonsButton';
import { PeopleDropChip } from './atoms/PeopleDropChip';
import { usePeopleDropTarget } from '@/hooks/usePeopleDropTarget';

interface GroupCardProps extends ChildItemCallbacks {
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
  onAddToChild?: (childId: string, type: 'block' | 'group' | 'breakout', laneIndex?: number) => void;
  onCreateBelow?: (item: WorkshopItem) => void;
  /** Enter in the title while open: a block at the top of this container. */
  onCreateInside?: (item: WorkshopItem) => void;
  onDeleteAndFocusPrev?: (item: WorkshopItem) => void;
  parentId?: string | null;
  playState?: PlayState;
  childPlayStates?: Map<string, PlayState>;
}

export const GroupCard = ({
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
  onAddToChild,
  onCreateBelow,
  onCreateInside,
  onDeleteAndFocusPrev,
  parentId = null,
  playState,
  childPlayStates,
  ...childCallbacks
}: GroupCardProps) => {
  const [isExpanded, setIsExpanded] = useState(true);
  // „Im Plan zeigen“ (activity log) opens the group around a shown block.
  useRevealExpand(item.id, setIsExpanded);
  const { t } = useTranslation('common');
  const { activeParentId: contextActiveParentId, isDuplicating = false } = useDragDropContext();
  const sortingStrategy = useSortingStrategy();
  const isLg = useIsLg();
  const canHover = useMediaQuery('(hover: hover)');
  const readOnly = usePlannerReadOnly();
  const assignMode = useCardPersonAssign();
  // Cross-highlight with the time-visualization strip: hovering the group's
  // title card brightens the group's line in the strip (same mechanism as
  // BlockCard/BreakoutCard).
  const hoverHandlers = useHoverHighlightHandlers(item.id);
  // Persons and teams are dropped on the title card only (never the children area: a miss between
  // two blocks must not assign them to the whole group).
  const peopleTarget = usePeopleDropTarget(item, persons);
  
  const { setNodeRef: setDroppableRef, isOver } = useDroppable({
    id: containerId(item.id),
    disabled: !isExpanded || contextActiveParentId === item.id,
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
    },
  });
  // A copying (Alt) drag leaves the original in place, so it stays visible.
  const isDragging = isDragSource && !isDuplicating;

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0 : 1,
  };

  const durationDifference = item.duration - calculateChildrenDuration(item.children);
  const totalBlocks = item.children?.length || 0;
  const startTimeProps = {
    isFixed: !!item.fixedStartTime,
    onUnlock: () => onUpdate({ fixedStartTime: undefined }),
    onChange: (time: string) => onUpdate({ fixedStartTime: time }),
  };
  const handleToggleDurationLock = () => onUpdate({ durationLocked: !item.durationLocked });
  const { onCalculateChildTime } = childCallbacks;
  const conversions = onConvert ? getItemConversions(item, parentId !== null) : [];
  const { style: colorStyle, ...colorAttributes } = containerColorAttributes(item.color, 'group');

  const isEmpty = !item.children || item.children.length === 0;
  // Adding opens a collapsed group, so the new block (which takes the focus) is visible.
  const addChild = onAddChild && !readOnly
    ? (type: 'block' | 'breakout') => {
        setIsExpanded(true);
        onAddChild(type);
      }
    : undefined;
  // Pointer devices from lg on: a "+ Block" pill on the bottom edge while hovering (an open empty
  // group shows its buttons instead). Touch and smaller screens: the buttons below the children.
  const showAddEdge = !!addChild && isLg && canHover && !(isExpanded && isEmpty);
  const showAddButtons = !!addChild && (!isLg || !canHover || isEmpty);

  return (
    <div 
      ref={setNodeRef}
      style={{ ...style, ...colorStyle }}
      {...colorAttributes}
      className={cn(
        'group-container group/container fade-in -mx-6 sm:-mx-8 my-6 print:mx-0',
        isDragging && 'opacity-50',
        playState === 'past' && 'is-past',
        // Live Mode: a ring, not the border colour (a group may be blue itself).
        playState === 'current' && 'rounded-lg ring-2 ring-primary ring-offset-2 ring-offset-background',
      )}
    >
      {/* Title area with background */}
      <div className="px-0">
        {/* Title card */}
        <div
          ref={peopleTarget.setNodeRef}
          data-people-drop={peopleTarget.state === 'add' || peopleTarget.state === 'already' ? peopleTarget.state : undefined}
          onClick={onEditDetails}
          {...hoverHandlers}
          // Live Mode scrolls an empty group (a step itself) into view by this.
          data-live-anchor={item.id}
          className={cn(
            // group/item: hovering or focusing the title card reveals its empty-field slots (BlockPreview).
            'group-title-area group group/item bg-block-group-bg border-2 border-dashed border-block-group p-4 hover:bg-block-group/10 transition-colors print:border-gray-200 print:pr-1',
            'relative',
            !readOnly && 'cursor-pointer',
            isExpanded ? 'rounded-t-lg border-b-block-group/40' : 'rounded-lg',
          )}
          style={{ borderBottomStyle: isExpanded ? 'solid' : 'dashed', borderBottomWidth: isExpanded ? '.5px' : '2px' }}
        >

          <div className="flex items-start gap-3 pl-2 mt-2 print:pl-0 print:mt-0">
            {/* Mobile: toggle stacked under the drag handle to free horizontal space */}
            <div className="flex flex-col items-start shrink-0 sm:contents print:hidden">
              <DragHandle
                label={t('actions.move')}
                attributes={attributes}
                listeners={listeners}
                // Its time row is a little taller than a block's: keep the icon centred on it
                className="max-sm:[@media(pointer:coarse)]:mt-0"
              />
              <ExpandToggle isExpanded={isExpanded} onToggle={() => setIsExpanded(!isExpanded)} stacked className="sm:hidden" />
            </div>

            {/* Duration elements - desktop only */}
            <div className="hidden sm:flex flex-col items-end shrink-0 -mt-2 mr-5 print:hidden">
              {timeDisplay && (
                <ItemStartTime
                  {...startTimeProps}
                  time={timeDisplay}
                  className="flex items-center gap-1"
                  unlockButtonClassName="inline-flex items-center justify-center rounded-md p-1.5 text-primary-text hover:text-foreground transition-colors print:hidden -mr-1"
                  lockIconClassName="h-3 w-3"
                  timeButtonClassName="text-xs font-medium text-primary-text mr-1 time-badge is-editable"
                />
              )}
              <div className="flex items-center gap-1 mt-1">
                <DurationLockButton
                  isLocked={!!item.durationLocked}
                  onToggle={handleToggleDurationLock}
                  className="inline-flex items-center justify-center rounded-md p-1.5 text-muted-foreground hover:text-foreground transition-colors print:hidden"
                  iconClassName="h-3 w-3"
                />
                <ContainerDurationInput item={item} onUpdate={onUpdate} className="w-10 h-6" />
              </div>
            <span className="text-xs text-muted-foreground mr-2">{t('units.min')}</span>
            <LiveCardStatus itemId={item.id} title={item.title} isGroup variant="column" className="mr-2" />
            </div>

            {/* Expand/collapse - desktop position */}
            <ExpandToggle isExpanded={isExpanded} onToggle={() => setIsExpanded(!isExpanded)} className="hidden sm:inline-flex" />

            {/* Content */}
            <div className="flex-1 min-w-0">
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
                      <DurationLockButton
                        isLocked={!!item.durationLocked}
                        onToggle={handleToggleDurationLock}
                        className="inline-flex items-center justify-center rounded-md p-1.5 text-muted-foreground hover:text-foreground transition-colors print:hidden"
                        iconClassName="h-3.5 w-3.5"
                      />
                      <ContainerDurationInput item={item} onUpdate={onUpdate} className="w-12 h-6 print:w-8" />
                      <span className="text-muted-foreground">{t('units.min')}</span>
                    </div>
                    <LiveCardStatus itemId={item.id} title={item.title} isGroup variant="inline" />
                  </div>
                }
                title={
                  <BlockTitleInput
                    item={item}
                    onUpdate={onUpdate}
                    onCreateBelow={isExpanded ? onCreateInside : onCreateBelow}
                    onDeleteAndFocusPrev={onDeleteAndFocusPrev}
                    placeholderKey="block.groupTitlePlaceholder"
                    onClick={(e) => e.stopPropagation()}
                  />
                }
                extra={
                  // Mobile: pill text flush with the title above
                  <span className="inline-block -ml-2 sm:ml-0 text-xs px-2 py-0.5 rounded-full font-medium bg-block-group-bg text-block-group-foreground">
                    {t('sidebar.group')}
                    {totalBlocks > 0 && (
                      <>
                        {' • '}
                        {t('block.count', { count: totalBlocks })}
                      </>
                    )}
                  </span>
                }
                persons={<PersonAvatarList personIds={item.personIds || []} persons={persons} />}
                assign={assignMode !== 'off' && (
                  <AssignPersonsButton item={item} persons={persons} held={assignMode === 'held'} />
                )}
                actions={
                  <ItemActionsMenu
                    onEditDetails={onEditDetails}
                    onDuplicate={onDuplicate}
                    onSaveToLibrary={onSaveToLibrary}
                    conversions={conversions}
                    onConvert={onConvert}
                    onDelete={onDelete}
                    onAddBlock={addChild && (() => addChild('block'))}
                    onAddBreakout={addChild && (() => addChild('breakout'))}
                    colorOptions={{ kind: 'group', value: item.color, onChange: (color) => onUpdate({ color }) }}
                  />
                }
                classNames={{ meta: 'sm:hidden print:block print:mb-0' }}
              />

              <BlockPreview item={item} showFullText={showFullPreviewText} onUpdate={onUpdate} />
            </div>
          </div>
          <PeopleDropChip drop={peopleTarget.drop} persons={persons} />
        </div>
      </div>

      {/* Children area - extended with dashed border */}
      {isExpanded && (
        <div 
          ref={setDroppableRef}
          className={cn(
            'group-children-area pt-6 pb-4 px-[1.375rem] sm:px-8 print:px-0 print:pr-1',
            'border-2 border-dashed border-block-group border-t-0 rounded-b-lg  print:border-gray-200',
            'bg-block-group-bg',
            isOver && 'border-solid bg-block-group/10',
            (!item.children || item.children.length === 0) && 'min-h-[120px] sm:pl-40 '
          )}
        >
          {item.children && item.children.length > 0 ? (
            <SortableContext
              items={item.children.map(c => c.id)}
              strategy={sortingStrategy}
            >
              <div className="space-y-4">
                {item.children.map((child, childIndex) => {
                  const childTimeDisplay = onCalculateChildTime?.(item, childIndex) || null;
                  const gapMinutes = childIndex === 0
                    ? calculateFixedStartGap(child.fixedStartTime, timeDisplay)
                    : calculateFixedStartGap(
                        child.fixedStartTime,
                        onCalculateChildTime?.(item, childIndex - 1),
                        item.children![childIndex - 1].duration,
                      );

                  return (
                    <Fragment key={child.id}>
                      <GapIndicator minutes={gapMinutes ?? 0} size="sm" />
                      {child.type === 'breakout' ? (
                        <BreakoutCard
                          {...childCallbacks}
                          {...bindChildActions(child, childCallbacks)}
                          onCreateBelow={() => childCallbacks.onCreateBelowChild?.(child.id)}
                          onCreateInside={() => childCallbacks.onCreateInsideChild?.(child.id)}
                          onCreateBelowChild={undefined}
                          onDeleteChildAndFocusPrev={undefined}
                          item={child}
                          blockTypes={blockTypes}
                          persons={persons}
                          showFullPreviewText={showFullPreviewText}
                          timeDisplay={childTimeDisplay}
                          // The rooms count from the breakout's own start, not from the group's.
                          onCalculateChildTime={(breakout, index) => calculateNestedBlockTime(childTimeDisplay, breakout, index)}
                          onAddChild={(type, laneIndex) => onAddToChild?.(child.id, type, laneIndex)}
                          parentId={item.id}
                          playState={childPlayStates?.get(child.id)}
                          childPlayStates={childPlayStates}
                        />
                      ) : (
                        <BlockCard
                          {...bindChildBlockActions(child, childCallbacks)}
                          item={child}
                          blockType={blockTypes.find((bt) => bt.id === child.blockTypeId)}
                          blockTypes={blockTypes}
                          persons={persons}
                          showFullPreviewText={showFullPreviewText}
                          timeDisplay={childTimeDisplay}
                          parentId={item.id}
                          parentType="group"
                          playState={childPlayStates?.get(child.id)}
                        />
                      )}
                    </Fragment>
                  );
                })}
              </div>
            </SortableContext>
          ) : (
            <div className="text-center pt-8 pb-5 text-muted-foreground text-sm flex flex-col items-center justify-center">
              <p className="font-medium">{t('block.noBlocksInGroup')}</p>
              {!readOnly && <p className="text-xs mt-1 opacity-70">{t('block.dragHereGroup')}</p>}
            </div>
          )}
          
          {/* Duration difference indicator */}
          {item.children && item.children.length > 0 && durationDifference !== 0 && (
            <div className="mt-4">
              <GapIndicator minutes={durationDifference} size="md" />
            </div>
          )}
          
          {/* Add child buttons */}
          {showAddButtons && (
            <div className="my-3 print:hidden">
              <div className="flex gap-2 justify-center">
                {([
                  { type: 'block', icon: Plus, label: t('block.addBlock') },
                  { type: 'breakout', icon: SquareSplitHorizontal, label: t('sidebar.addBreakout') },
                ] as const).map(({ type, icon: Icon, label }) => (
                  <Button
                    key={type}
                    variant="ghost"
                    size="sm"
                    className={cn(
                      "gap-2 text-xs hover:text-foreground",
                      item.children.length > 0 ? "text-muted-foreground" : "text-foreground"
                    )}
                    onClick={(e) => {
                      e.stopPropagation();
                      addChild(type);
                    }}
                  >
                    <Icon className="h-4 w-4" />
                    {label}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {showAddEdge && (
        <AddChildEdge
          scope="container"
          label={item.title.trim() ? t('block.addBlockToGroupNamed', { title: item.title.trim() }) : t('block.addBlockToGroup')}
          text={t('block.addBlockShort')}
          onAdd={() => addChild('block')}
        />
      )}
    </div>
  );
};
