import { Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { usePlanFields } from '@/modules/planner/planFields';
import type { PlanField } from '@/types/workshop';

interface FieldLockBadgeProps {
  field: PlanField;
  /**
   * Show the audience as visible text next to the lock (details dialog;
   * touch devices have no tooltips). Otherwise only the lock with a tooltip
   * and the text for screen readers.
   */
  showText?: boolean;
  className?: string;
}

/**
 * The lock of a restricted field (`visibleTo`): who besides the owner may
 * read it. Nothing for fields everyone sees, and outside a planner.
 * Used by: the cards (CustomFieldValue), the details dialog (FieldEditor),
 * the Fields panel.
 */
export const FieldLockBadge = ({ field, showText = false, className }: FieldLockBadgeProps) => {
  const text = usePlanFields().fieldAudience?.(field) ?? null;
  if (!text) return null;
  // As text: on its own line below the field name and wrapped, never cut off – half and third
  // width fields are narrow, and there is no tooltip on touch devices.
  return (
    <span
      className={cn(
        'inline-flex min-w-0 gap-1 text-muted-foreground',
        showText ? 'basis-full items-start' : 'items-center',
        className,
      )}
      title={text}
      data-field-lock=""
    >
      <Lock className={cn('h-3 w-3 shrink-0', showText && 'mt-0.5')} aria-hidden="true" />
      {showText
        ? <span className="min-w-0 whitespace-normal break-words text-xs font-normal" data-field-lock-text="">{text}</span>
        : <span className="sr-only">{text}</span>}
    </span>
  );
};
