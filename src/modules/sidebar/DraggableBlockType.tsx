import { Button } from '@/components/primitives/button';
import { useDraggable } from '@dnd-kit/core';
import { useTranslation } from 'react-i18next';
import { Pencil } from 'lucide-react';
import { BlockType } from '@/types/workshop';
import { getBlockTypeName, isValidDefaultDuration } from '@/lib/workshopUtils';
import { cn } from '@/lib/utils';
import { useShortcutLabels } from '@/hooks/useShortcutLabels';

interface DraggableBlockTypeProps {
  type: BlockType;
  onModify: () => void;
  onAdd: () => void;
  shortcutDigit?: number;
}

export const DraggableBlockType = ({
  type,
  onModify,
  onAdd,
  shortcutDigit,
}: DraggableBlockTypeProps) => {
  const { t } = useTranslation('common');
  const { withHint, hintAttrs } = useShortcutLabels();
  const name = getBlockTypeName(type, t);
  // Shown only when the category has its own default; without one new blocks get 15 minutes, as always.
  const defaultDuration = isValidDefaultDuration(type.defaultDuration) ? type.defaultDuration : null;
  const label = defaultDuration !== null ? `${name} · ${t('sidebar.defaultDurationTitle', { count: defaultDuration })}` : name;
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `blocktype-${type.id}`,
    data: { type: 'blocktype', blockType: type },
  });

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      onClick={(e) => {
        e.stopPropagation();
        onAdd();
      }}
      title={shortcutDigit ? withHint(label, 'addBlockOfType', shortcutDigit) : defaultDuration !== null ? label : undefined}
      {...(shortcutDigit ? hintAttrs('addBlockOfType', shortcutDigit) : {})}
      className={cn(
        'sidebar-item group cursor-grab active:cursor-grabbing lg:cursor-grab cursor-pointer',
        isDragging && 'opacity-50'
      )}
    >
      <span
        className="w-3 h-3 rounded-full shrink-0"
        style={{ backgroundColor: type.color }}
      />
      <span className="flex-1 truncate">{name}</span>
      {defaultDuration !== null && (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums" data-default-duration={defaultDuration}>
          {t('units.minutes', { count: defaultDuration })}
        </span>
      )}
      <Button variant="plain" size="none"
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
          onModify();
        }}
        className="sidebar-action p-1 hover:bg-muted-foreground/10 rounded transition-opacity"
        title={t('sidebar.modify')}
        aria-label={t('sidebar.modify')}
      >
        <Pencil className="h-3 w-3 text-muted-foreground" />
      </Button>
    </div>
  );
};
