import { NumberInput } from '@/components/atoms/NumberInput';
import { cn } from '@/lib/utils';
import { ComponentProps } from 'react';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';

type DurationInputProps = ComponentProps<typeof NumberInput>;

/**
 * Minutes field of blocks, groups and breakouts: compact, without spinners,
 * never below 0. May be empty while typing (see NumberInput). Carries the
 * inline-edit hover outline (.editable-outline) in every layout, including
 * the ones without the `.duration-input` styling. A read-only planner shows
 * the number as text in the same box.
 */
export const DurationInput = ({ className, min = 0, ...props }: DurationInputProps) => {
  const readOnly = usePlannerReadOnly();
  if (readOnly) {
    return (
      <span className={cn('inline-flex items-center justify-center px-1 text-center text-xs tabular-nums', className)}>
        {props.value}
      </span>
    );
  }

  return (
    <NumberInput
      className={cn(
        'editable-outline px-1 text-center text-xs [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [-moz-appearance:textfield]',
        className,
      )}
      min={min}
      {...props}
    />
  );
};
