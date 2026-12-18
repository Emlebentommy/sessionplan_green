import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Label } from '@/components/primitives/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/primitives/select';
import { CategoryStripe } from '@/components/atoms/CategoryStripe';
import { categoryIdOfOption, categoryOptionValue, NO_CATEGORY_OPTION } from '@/lib/categoryOptions';
import { cn } from '@/lib/utils';
import { changeBlockTypeUpdate, findBlockType, getBlockTypeName } from '@/lib/workshopUtils';
import type { BlockType, WorkshopItem } from '@/types/workshop';

interface BlockCategorySelectProps {
  blockTypes: readonly BlockType[];
  blockTypeId: string | null;
  /** The form's duration: it follows the new category's default while it is still the old one's. */
  duration: number;
  /** One update per choice (category and maybe duration), so one save and one undo step. */
  onChange: (updates: Partial<WorkshopItem>) => void;
}

/**
 * The category field of the details dialog/drawer: the label names the
 * combobox, the trigger shows the chosen category's colour as its left edge
 * (like the block card), every option shows its colour the same way, and
 * „Keine Kategorie“ clears it. A deleted (dangling) category counts as none.
 */
export const BlockCategorySelect = ({ blockTypes, blockTypeId, duration, onChange }: BlockCategorySelectProps) => {
  const { t } = useTranslation('common');
  const fieldId = useId();
  const selected = findBlockType(blockTypes, blockTypeId);

  const choose = (value: string) => {
    const nextId = categoryIdOfOption(value);
    if (nextId === (selected?.id ?? null)) return;
    onChange(changeBlockTypeUpdate({ blockTypeId, duration }, nextId, blockTypes));
  };

  return (
    <div className="space-y-2">
      <Label htmlFor={fieldId}>{t('dialog.blockType')}</Label>
      <Select value={categoryOptionValue(selected)} onValueChange={choose}>
        <SelectTrigger id={fieldId} className={cn(selected && 'relative overflow-hidden pl-4')}>
          {selected && <CategoryStripe color={selected.color} />}
          <SelectValue>
            {selected
              ? getBlockTypeName(selected, t)
              : <span className="text-muted-foreground">{t('dialog.selectType')}</span>}
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="max-w-[var(--radix-select-content-available-width)]">
          {blockTypes.map((type) => (
            <SelectItem
              key={type.id}
              value={categoryOptionValue(type)}
              indicatorPosition="right"
              leading={<CategoryStripe color={type.color} />}
              className="category-option pl-3 data-[state=checked]:font-medium"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">{getBlockTypeName(type, t)}</span>
            </SelectItem>
          ))}
          {blockTypes.length > 0 && <SelectSeparator />}
          <SelectItem
            value={NO_CATEGORY_OPTION}
            indicatorPosition="right"
            className="pl-3 text-muted-foreground focus:text-accent-foreground data-[state=checked]:font-medium"
          >
            {t('block.noCategory')}
          </SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
};
