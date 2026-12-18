import { memo } from 'react';
import type { BlockType, Person, WorkshopItem } from '@/types/workshop';
import type { PlayState } from '@/lib/playModeUtils';
import { bindContainerCardProps, type TimelineItemHandlers } from '@/lib/timelineItemProps';
import { BlockCard } from './BlockCard';
import { BreakoutCard } from './BreakoutCard';
import { GroupCard } from './GroupCard';
import { GapIndicator } from './atoms/GapIndicator';

interface TimelineItemRowProps {
  item: WorkshopItem;
  /** Start time shown on the card (Timeline computes it from the items before). */
  timeDisplay: string | null;
  /** Minutes of the gap before a fixed start time; null or 0 = none. */
  gapMinutes: number | null;
  blockTypes: BlockType[];
  persons: Person[];
  showFullPreviewText: boolean;
  /** A drag would drop right before this item: the drop line. */
  showDropBefore: boolean;
  blockPlayStates?: Map<string, PlayState>;
  /** Stable (Timeline): calls the latest callbacks. */
  handlers: TimelineItemHandlers;
  /** Stable (Timeline): finds an item of the day at any depth, in the latest items. */
  findItem: (id: string) => WorkshopItem | null;
}

/**
 * A top-level timeline entry: the gap before it, its drop indicator and its
 * card. Memoized: typing into one card renders that card only. Its props are
 * the item (the same object while it is unchanged, see `updateItemInTree`),
 * values computed by Timeline and stable callbacks.
 */
export const TimelineItemRow = memo(function TimelineItemRow({
  item,
  timeDisplay,
  gapMinutes,
  blockTypes,
  persons,
  showFullPreviewText,
  showDropBefore,
  blockPlayStates,
  handlers,
  findItem,
}: TimelineItemRowProps) {
  const renderCard = () => {
    if (item.type === 'block') {
      return (
        <BlockCard
          item={item}
          blockType={blockTypes.find((type) => type.id === item.blockTypeId)}
          blockTypes={blockTypes}
          persons={persons}
          showFullPreviewText={showFullPreviewText}
          timeDisplay={timeDisplay}
          onUpdate={(updates) => handlers.onUpdateItem(item.id, updates)}
          onDelete={() => handlers.onDeleteItem(item.id)}
          onDuplicate={() => handlers.onDuplicate(item)}
          onSaveToLibrary={() => handlers.onSaveToLibrary(item)}
          onEditDetails={() => handlers.openEditDialog(item)}
          onConvert={(kind) => handlers.onConvertItem(item.id, kind)}
          onCreateBelow={handlers.onCreateBelow}
          onDeleteAndFocusPrev={handlers.onDeleteAndFocusPrev}
          playState={blockPlayStates?.get(item.id)}
        />
      );
    }
    const cardProps = bindContainerCardProps(item, timeDisplay, findItem, handlers, {
      blockTypes,
      persons,
      showFullPreviewText,
      blockPlayStates,
    });
    return item.type === 'group' ? <GroupCard {...cardProps} /> : <BreakoutCard {...cardProps} />;
  };

  return (
    <>
      {gapMinutes !== null && gapMinutes !== 0 && (
        <div className="timeline-column px-0 md:px-6 print:hidden">
          <div className="flex gap-4">
            <div className="hidden sm:block w-20 shrink-0" />
            <div className="flex-1">
              <GapIndicator minutes={gapMinutes} size="md" />
            </div>
          </div>
        </div>
      )}
      <div className="relative timeline-column px-0 md:px-6">
        {showDropBefore && (
          <div className="absolute -top-1.5 left-0 right-0 h-0.5 bg-primary z-10 rounded-full">
            <div className="absolute left-0 top-1/2 -translate-y-1/2 w-2 h-2 bg-primary rounded-full" />
          </div>
        )}
        {renderCard()}
      </div>
    </>
  );
});
