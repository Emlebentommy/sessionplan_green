import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { WorkshopItem, BlockType, type Person, type Team } from '@/types/workshop';
import { findItemById, getBlockTypeName, getDefaultDuration } from '@/lib/workshopUtils';
import { DEFAULT_BLOCK_DURATION, DEFAULT_BREAKOUT_DURATION, GROUP_OVERLAY_COLOR, BREAKOUT_OVERLAY_COLOR } from '@/lib/workshopDefaults';
import type { ActiveData } from '@/types/dnd';
import { containerColorOf } from '@/lib/theme/containerColor';
import { isPeopleDragData, type PeopleDrop } from '@/lib/peopleDrop';
import { PeopleDragOverlay } from './PeopleDragOverlay';

interface DragOverlayContentProps {
  activeId: string;
  activeData: ActiveData | undefined;
  items: WorkshopItem[];
  blockTypes: BlockType[];
  /** Alt/Option is held: the drop copies the item instead of moving it. */
  isDuplicating?: boolean;
  /** Persons and teams dragged from „Mitwirkende“, and what dropping where the pointer is would do. */
  persons?: readonly Person[];
  teams?: readonly Team[];
  peopleDropPreview?: PeopleDrop | null;
}

const NO_PERSONS: readonly Person[] = [];
const NO_TEAMS: readonly Team[] = [];

const OverlayCard = ({
  color,
  icon,
  children,
  width = 'w-full',
  isDuplicating = false,
}: {
  color?: string;
  icon?: string;
  children: React.ReactNode;
  width?: string;
  isDuplicating?: boolean;
}) => (
  <div className={`relative ${isDuplicating ? 'cursor-copy' : 'cursor-grabbing'} ${width}`}>
    <div className="block-card w-full opacity-90 shadow-lg">
      {color ? (
        <div className="block-type-indicator" style={{ backgroundColor: color }} />
      ) : null}
      <div className="flex items-start gap-3 p-4 pl-5">
        {icon ? <span className="text-xl mt-0.5">{icon}</span> : null}
        <div className="flex-1">{children}</div>
      </div>
    </div>
    {isDuplicating ? (
      <span
        aria-hidden="true"
        className="absolute -left-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md"
      >
        <Plus className="h-4 w-4" strokeWidth={2.5} />
      </span>
    ) : null}
  </div>
);

export const DragOverlayContent = ({
  activeId,
  activeData,
  items,
  blockTypes,
  isDuplicating = false,
  persons = NO_PERSONS,
  teams = NO_TEAMS,
  peopleDropPreview = null,
}: DragOverlayContentProps) => {
  const { t } = useTranslation('common');

  const overlayContent = useMemo(() => {
    if (isPeopleDragData(activeData)) {
      return <PeopleDragOverlay drag={activeData} persons={persons} teams={teams} preview={peopleDropPreview} />;
    }

    if (activeData?.type === 'blocktype') {
      const blockType = activeData.blockType;
      return (
        <OverlayCard color={blockType.color} width="w-full min-w-[200px] max-w-3xl">
          <div className="font-medium">{getBlockTypeName(blockType, t)}</div>
          <div className="text-sm text-muted-foreground mt-1">
            {t('units.minutes', { count: getDefaultDuration(blockType) })}
          </div>
        </OverlayCard>
      );
    }

    if (activeData?.type === 'library') {
      const item = activeData.item;
      const blockType = blockTypes.find((bt) => bt.id === item.blockTypeId);
      const ownColor = item.type === 'block' ? null : containerColorOf(item.color);
      return (
        <OverlayCard color={ownColor ?? blockType?.color} width="w-full max-w-3xl">
          <div className="font-medium">{item.title}</div>
          <div className="text-sm text-muted-foreground mt-1">
            {t('units.minutes', { count: item.duration })}
          </div>
        </OverlayCard>
      );
    }

    if (activeData?.type === 'new-block') {
      return (
        <OverlayCard width="w-[250px]">
          <div className="font-medium">{t('block.newBlock')}</div>
          <div className="text-sm text-muted-foreground mt-1">
            {t('units.minutes', { count: DEFAULT_BLOCK_DURATION })}
          </div>
        </OverlayCard>
      );
    }

    if (activeData?.type === 'new-group') {
      return (
        <OverlayCard color={GROUP_OVERLAY_COLOR} icon="📁" width="w-[250px]">
          <div className="font-medium">{t('block.newGroup')}</div>
          <div className="text-sm text-muted-foreground mt-1">{t('units.minutes', { count: 0 })}</div>
        </OverlayCard>
      );
    }

    if (activeData?.type === 'new-breakout') {
      return (
        <OverlayCard color={BREAKOUT_OVERLAY_COLOR} icon="🔀" width="w-[250px]">
          <div className="font-medium">{t('block.newBreakout')}</div>
          <div className="text-sm text-muted-foreground mt-1">
            {t('units.minutes', { count: DEFAULT_BREAKOUT_DURATION })}
          </div>
        </OverlayCard>
      );
    }

    // Timeline item drag
    const item = findItemById(items, activeId);
    if (!item) return null;

    const blockType = blockTypes.find((bt) => bt.id === item.blockTypeId);
    const isContainer = item.type === 'group' || item.type === 'breakout';
    // A group or breakout shows its own colour (only a valid one), else its default.
    const containerColor = isContainer
      ? containerColorOf(item.color) ?? (item.type === 'group' ? GROUP_OVERLAY_COLOR : BREAKOUT_OVERLAY_COLOR)
      : undefined;

    return (
      <OverlayCard
        color={blockType && item.type === 'block' ? blockType.color : containerColor}
        icon={isContainer ? (item.type === 'group' ? '📁' : '🔀') : undefined}
        isDuplicating={isDuplicating}
      >
        <div className="font-medium">{item.title}</div>
        <div className="text-sm text-muted-foreground mt-1">
          {t('units.minutes', { count: item.duration })}
        </div>
      </OverlayCard>
    );
  }, [activeId, activeData, items, blockTypes, t, isDuplicating, persons, teams, peopleDropPreview]);

  return <>{overlayContent}</>;
};
