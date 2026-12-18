import { cn } from '@/lib/utils';

/**
 * A category's colour as the left edge of its container (a picker option or
 * the dialog's trigger), like `.block-type-indicator` on a block card. The
 * container needs `position: relative` and `overflow: hidden` so its corners
 * clip the stripe (`.category-option`). Decorative: the name next to it
 * carries the meaning.
 */
export const CategoryStripe = ({ color, className }: { color: string; className?: string }) => (
  <span aria-hidden="true" data-category-stripe="" className={cn('category-stripe', className)} style={{ backgroundColor: color }} />
);
