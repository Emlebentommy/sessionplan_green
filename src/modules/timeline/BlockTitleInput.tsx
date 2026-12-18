import { useTranslation } from 'react-i18next';
import { WorkshopItem } from '@/types/workshop';
import { EditableFieldPencil } from '@/components/atoms/EditableFieldPencil';
import { cn } from '@/lib/utils';
import { isBlankItem } from '@/lib/workshopUtils';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';
import { usePlanFields } from '@/modules/planner/planFields';
import { usePlannerTextBurst } from '@/modules/planner/plannerTextBurst';

interface BlockTitleInputProps {
  item: WorkshopItem;
  onUpdate: (updates: Partial<WorkshopItem>) => void;
  onCreateBelow?: (item: WorkshopItem) => void;
  onDeleteAndFocusPrev?: (item: WorkshopItem) => void;
  placeholderKey?: 'block.titlePlaceholder' | 'block.groupTitlePlaceholder' | 'block.breakoutTitlePlaceholder';
  className?: string;
  testIdAttr?: boolean;
  onClick?: (e: React.MouseEvent) => void;
}

export const BlockTitleInput = ({
  item,
  onUpdate,
  onCreateBelow,
  onDeleteAndFocusPrev,
  placeholderKey = 'block.titlePlaceholder',
  className,
  testIdAttr = true,
  onClick,
}: BlockTitleInputProps) => {
  const { t } = useTranslation('common');
  const readOnly = usePlannerReadOnly();
  const { hasHiddenFields } = usePlanFields();
  // Typing a title is one undo step per burst (pause, 15 s, or leaving the field).
  const burst = usePlannerTextBurst();

  if (readOnly) {
    // Same font and offsets as the field; an empty title keeps the field's placeholder look.
    return (
      <span className={cn('block w-full truncate font-medium mt-[2px]', !item.title && 'text-muted-foreground', className)}>
        {item.title || t(placeholderKey)}
      </span>
    );
  }

  // Backspace in an empty title removes the item only when nothing would be lost: no notes,
  // own field values, people or content – and no fields hidden from this person, whose
  // values the item might hold without showing them.
  const canDeleteOnBackspace = item.title === '' && !hasHiddenFields && isBlankItem(item);

  return (
    <div className="relative w-full">
      <input
        type="text"
        value={item.title}
        onChange={(e) => onUpdate({ title: e.target.value })}
        onFocus={() => burst.begin(item.id, 'title')}
        onBlur={() => burst.end()}
        onClick={onClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onCreateBelow?.(item);
          } else if (e.key === 'Backspace' && !e.repeat && canDeleteOnBackspace) {
            e.preventDefault();
            onDeleteAndFocusPrev?.(item);
          }
        }}
        className={cn(
          'w-full font-medium bg-transparent border-none outline-none rounded px-1 mt-[2px] -mx-1 truncate editable-field',
          className,
        )}
        placeholder={t(placeholderKey)}
        {...(testIdAttr && {
          'data-block-title-input': true,
          'data-block-id': item.id,
        })}
      />
      {/* Invisible sizer mirroring the input's text (same font, padding and
          truncation), carrying the hover pencil so it sits right after the
          text end. Absolute + pointer-events-none: layout, hit target and
          focus behaviour of the input are unchanged. Must stay AFTER the
          input for the `.editable-field:hover ~` CSS hook. */}
      <span
        aria-hidden
        className="editable-field-sizer invisible pointer-events-none absolute top-0 left-0 -mx-1 mt-[2px] px-1 font-medium truncate"
      >
        {item.title || t(placeholderKey)}
        <EditableFieldPencil className="ml-1 visible" />
      </span>
    </div>
  );
};
