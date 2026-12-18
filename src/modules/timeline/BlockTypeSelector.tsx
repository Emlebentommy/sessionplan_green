import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { CategoryStripe } from '@/components/atoms/CategoryStripe';
import { categoryIdOfOption, categoryOptionValue, NO_CATEGORY_OPTION } from '@/lib/categoryOptions';
import { changeBlockTypeUpdate, findBlockType, getBlockTypeName } from '@/lib/workshopUtils';
import type { BlockType, WorkshopItem } from '@/types/workshop';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';

interface BlockTypeSelectorProps {
  blockTypes: BlockType[];
  selectedId: string | null;
  /** The block's duration: it follows the new category's default while it is still the old one's. */
  duration: number;
  onUpdate: (updates: Partial<WorkshopItem>) => void;
}

/**
 * The category chip on a block card and its menu: one option per category
 * with the category's colour as the left edge (like the card), then
 * „Keine Kategorie“. A deleted (dangling) category counts as none.
 */
export const BlockTypeSelector = ({ blockTypes, selectedId, duration, onUpdate }: BlockTypeSelectorProps) => {
  const { t } = useTranslation('common');
  const selected = findBlockType(blockTypes, selectedId);
  const readOnly = usePlannerReadOnly();

  if (readOnly) {
    return selected ? (
      <span className="inline-flex items-center rounded-md px-3 h-7 text-xs bg-muted/50">{getBlockTypeName(selected, t)}</span>
    ) : null;
  }

  const choose = (value: string) => {
    const nextId = categoryIdOfOption(value);
    // A menu radio group also reports a click on the checked option: the
    // same choice must not write, log or add an undo step. „Keine Kategorie“
    // on a dangling id stays a no-op too (the block already shows none).
    if (nextId === (selected?.id ?? null)) return;
    onUpdate(changeBlockTypeUpdate({ blockTypeId: selectedId, duration }, nextId, blockTypes));
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="plain"
          size="none"
          className="flex items-center justify-between rounded-md px-3 py-2 w-auto h-7 text-xs gap-2 border-none bg-muted/50 hover:bg-accent active:bg-accent-active data-[state=open]:bg-accent"
          aria-label={selected ? t('block.categoryTrigger', { name: getBlockTypeName(selected, t) }) : undefined}
        >
          <span>{selected ? getBlockTypeName(selected, t) : t('block.typePlaceholder')}</span>
          <ChevronDown className="h-4 w-4 opacity-50 print:hidden" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-h-96 max-w-[min(24rem,var(--radix-dropdown-menu-content-available-width))] overflow-y-auto bg-popover">
        <DropdownMenuRadioGroup value={categoryOptionValue(selected)} onValueChange={choose}>
          {blockTypes.map((type) => (
            <DropdownMenuRadioItem
              key={type.id}
              value={categoryOptionValue(type)}
              indicator="check"
              indicatorPosition="right"
              className="category-option pl-3 data-[state=checked]:font-medium"
            >
              <CategoryStripe color={type.color} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{getBlockTypeName(type, t)}</span>
            </DropdownMenuRadioItem>
          ))}
          {blockTypes.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuRadioItem
            value={NO_CATEGORY_OPTION}
            indicator="check"
            indicatorPosition="right"
            className="pl-3 text-muted-foreground focus:text-accent-foreground data-[state=checked]:font-medium"
          >
            {t('block.noCategory')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
