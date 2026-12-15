import { Plus } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { cn } from '@/lib/utils';

interface AddChildEdgeProps {
  /** Accessible name and tooltip, e.g. "Block in Gruppe hinzufügen". */
  label: string;
  /** Visible text of the pill, e.g. "Block". */
  text: string;
  onAdd: () => void;
  /**
   * The named Tailwind group whose hover reveals the pill: `container` for a
   * group (`group/container` on its root), `lane` for a breakout room
   * (`group/lane`).
   */
  scope: 'container' | 'lane';
  /** `edge` (default): centred on the bottom edge; `inside`: just above it, for areas that clip overflow. */
  placement?: 'edge' | 'inside';
  className?: string;
}

/**
 * A "+ Block" pill on the bottom edge of a group or breakout room that adds a
 * block at its end. It fades in while the pointer rests on the container
 * (after the same delay as the add-room strip) and at once on keyboard focus:
 * it stays in the tab order, so keyboard users reach it with Tab. Absolutely
 * positioned, so showing it never moves the layout. Only on devices that can
 * hover; touch uses the inline add buttons and the item menu.
 */
export const AddChildEdge = ({ label, text, onAdd, scope, placement = 'edge', className }: AddChildEdgeProps) => (
  <Button
    variant="plain"
    size="none"
    type="button"
    data-add-child-edge
    aria-label={label}
    title={label}
    onClick={(e) => {
      e.stopPropagation();
      onAdd();
    }}
    className={cn(
      'absolute left-1/2 z-10 -translate-x-1/2 hidden h-6 items-center gap-1 rounded-full border border-border bg-card px-2.5 text-xs font-medium text-muted-foreground shadow-sm print:hidden',
      placement === 'edge' ? 'bottom-0 translate-y-1/2' : 'bottom-1',
      '[@media(hover:hover)]:flex',
      'opacity-0 transition-opacity delay-0',
      scope === 'container'
        ? 'group-hover/container:opacity-100 group-hover/container:delay-300'
        : 'group-hover/lane:opacity-100 group-hover/lane:delay-300',
      'hover:bg-accent hover:text-accent-foreground hover:opacity-100 hover:delay-0 active:bg-accent-active',
      'focus-visible:opacity-100 focus-visible:delay-0',
      className,
    )}
  >
    <Plus aria-hidden className="h-3.5 w-3.5 text-primary" />
    <span>{text}</span>
  </Button>
);
