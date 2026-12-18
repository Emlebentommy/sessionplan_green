import { Copy, Library, MoreVertical, Palette, Pencil, Plus, SquareSplitHorizontal, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/primitives/button';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import type { ItemConversionKind, ItemConversionOption } from '@/lib/item-conversions';
import { findPresetColor, PRESET_COLORS } from '@/lib/colorPresets';
import { containerColorOf, DEFAULT_CONTAINER_COLORS, type ContainerKind } from '@/lib/theme/containerColor';
import { CONVERSION_ICONS, conversionLabelKey } from './conversionDisplay';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';

interface ItemActionsMenuProps {
  onEditDetails: () => void;
  onDuplicate: () => void;
  onSaveToLibrary: () => void;
  /** Conversions of the item; a blocked one is shown disabled with its reason. */
  conversions?: ItemConversionOption[];
  onConvert?: (kind: ItemConversionKind) => void;
  onDelete: () => void;
  /**
   * Groups and breakouts: a "Farbe" submenu with "Standard" and the preset
   * colours (other colours are picked in the details dialog).
   */
  colorOptions?: {
    kind: ContainerKind;
    /** The item's own colour; absent for the default. */
    value: string | undefined;
    onChange: (color: string | undefined) => void;
  };
  /** Containers: adds a block at the end ("Block hinzufügen"); the touch and keyboard way next to the hover edge. */
  onAddBlock?: () => void;
  /** Groups: adds a breakout at the end ("Breakout hinzufügen"). */
  onAddBreakout?: () => void;
  className?: string;
}

const DEFAULT_COLOR_VALUE = 'default';

/** A small round colour sample for menu entries (decorative: the entry names the colour). */
const Swatch = ({ color }: { color: string }) => (
  <span aria-hidden className="mr-2 h-3.5 w-3.5 shrink-0 rounded-full border border-border" style={{ backgroundColor: color }} />
);

/**
 * Three-dot dropdown menu with standard item actions. A read-only planner,
 * where all of them change the plan, shows none.
 * Used in BlockCard, GroupCard, and BreakoutCard.
 */
export const ItemActionsMenu = ({
  onEditDetails,
  onDuplicate,
  onSaveToLibrary,
  conversions = [],
  onConvert,
  onDelete,
  colorOptions,
  onAddBlock,
  onAddBreakout,
  className,
}: ItemActionsMenuProps) => {
  const { t } = useTranslation('common');
  const readOnly = usePlannerReadOnly();
  if (readOnly) return null;

  const stop = (cb: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    cb();
  };

  // Only a valid colour is shown or put into styles; an invalid one counts as the default.
  const ownColor = colorOptions ? containerColorOf(colorOptions.value) : null;
  const ownPreset = findPresetColor(ownColor);
  const isCustomColor = ownColor !== null && !ownPreset;

  return (
  <div className={cn('print:hidden', className)}>
    <DropdownMenu>
      <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
        <Button aria-label={t('actions.menu')} variant="ghost" size="icon" className="h-8 w-8 shrink-0 print:hidden">
          <MoreVertical className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="bg-popover">
        {(onAddBlock || onAddBreakout) && (
          <>
            {onAddBlock && (
              <DropdownMenuItem onClick={stop(onAddBlock)}>
                <Plus className="h-4 w-4 mr-2" />
                {t('block.addBlock')}
              </DropdownMenuItem>
            )}
            {onAddBreakout && (
              <DropdownMenuItem onClick={stop(onAddBreakout)}>
                <SquareSplitHorizontal className="h-4 w-4 mr-2" />
                {t('sidebar.addBreakout')}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onClick={stop(onEditDetails)}>
          <Pencil className="h-4 w-4 mr-2" />
          {t('actions.editDetails')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={stop(onDuplicate)}>
          <Copy className="h-4 w-4 mr-2" />
          {t('actions.duplicate')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={stop(onSaveToLibrary)}>
          <Library className="h-4 w-4 mr-2" />
          {t('actions.saveToLibrary')}
        </DropdownMenuItem>
        {colorOptions && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger onClick={(e) => e.stopPropagation()}>
              <Palette className="h-4 w-4 mr-2" />
              {t('actions.color')}
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto">
                <DropdownMenuRadioGroup
                  value={ownPreset?.value ?? ownColor ?? DEFAULT_COLOR_VALUE}
                  onValueChange={(value) => colorOptions.onChange(value === DEFAULT_COLOR_VALUE ? undefined : value)}
                >
                  <DropdownMenuRadioItem value={DEFAULT_COLOR_VALUE} onClick={(e) => e.stopPropagation()}>
                    <Swatch color={DEFAULT_CONTAINER_COLORS[colorOptions.kind]} />
                    {t('actions.defaultColor')}
                  </DropdownMenuRadioItem>
                  {isCustomColor && (
                    <DropdownMenuRadioItem value={ownColor} onClick={(e) => e.stopPropagation()}>
                      <Swatch color={ownColor} />
                      {t('sidebar.customColor')}
                    </DropdownMenuRadioItem>
                  )}
                  {PRESET_COLORS.map((preset) => (
                    <DropdownMenuRadioItem
                      key={preset.value}
                      value={preset.value}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Swatch color={preset.value} />
                      {t(`colors.${preset.key}`)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
        )}
        {onConvert && conversions.length > 0 && (
          <>
            <DropdownMenuSeparator />
            {conversions.map(({ kind, from, blockedBy }) => {
              const Icon = CONVERSION_ICONS[kind];
              return (
                <DropdownMenuItem key={kind} disabled={!!blockedBy} onClick={stop(() => onConvert(kind))} className="items-start">
                  <Icon className="h-4 w-4 mr-2 mt-0.5 shrink-0" />
                  <span className="flex flex-col">
                    {t(`actions.convert.${conversionLabelKey({ kind, from })}`)}
                    {blockedBy && (
                      <span className="text-xs text-muted-foreground">{t(`actions.convertBlocked.${blockedBy}`)}</span>
                    )}
                  </span>
                </DropdownMenuItem>
              );
            })}
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={stop(onDelete)}
          className="text-destructive-text focus:text-destructive-text"
        >
          <Trash2 className="h-4 w-4 mr-2" />
          {t('actions.delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
  );
};
