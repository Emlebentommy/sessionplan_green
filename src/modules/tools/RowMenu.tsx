/**
 * RowMenu — the „…“ of a panel row (SIDEBAR_SPEC §3.5–§3.7): Bearbeiten,
 * account actions, moving a field, deleting. On a mouse it shows while the
 * row is hovered or has the focus; on touch it is always there (44 px).
 *
 * In the row's list it is the row's secondary control (→ from the row,
 * Shift+F10 opens it, `data-row-menu-trigger`). An item can say where the
 * focus goes once the menu closed (`focusAfter`): deleting moves it to the
 * neighbouring row instead of the vanished trigger.
 */
import { Fragment, useRef, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { cn } from '@/lib/utils';

export interface RowMenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  destructive?: boolean;
  disabled?: boolean;
  /** A separator above this item. */
  separatorBefore?: boolean;
  /**
   * Where the focus goes once the menu closed (instead of back to the „…“):
   * called before `onSelect` with the menu's trigger (to find neighbours
   * while the row still exists), returns what to focus afterwards.
   */
  focusAfter?: (trigger: HTMLElement | null) => () => void;
}

interface RowMenuProps {
  /** „Aktionen für „{{name}}““. */
  label: string;
  items: RowMenuItem[];
  className?: string;
}

export const RowMenu = ({ label, items, className }: RowMenuProps) => {
  const pendingFocusRef = useRef<(() => void) | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="plain"
          size="none"
          aria-label={label}
          title={label}
          tabIndex={-1}
          data-row-menu-trigger=""
          className={cn('tools-row-menu ui-focus shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-muted-foreground/10 hover:text-foreground', className)}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-label={label}
        collisionPadding={8}
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-44 overflow-y-auto"
        onCloseAutoFocus={(event) => {
          const focus = pendingFocusRef.current;
          pendingFocusRef.current = null;
          if (!focus) return;
          event.preventDefault();
          window.requestAnimationFrame(focus);
        }}
      >
        {items.map((item) => (
          <Fragment key={item.key}>
            {item.separatorBefore && <DropdownMenuSeparator />}
            <DropdownMenuItem
              disabled={item.disabled}
              onSelect={() => {
                pendingFocusRef.current = item.focusAfter ? item.focusAfter(triggerRef.current) : null;
                item.onSelect();
              }}
              className={cn('gap-2', item.destructive && 'text-destructive-text focus:text-destructive-text')}
              data-row-menu-item={item.key}
            >
              {item.icon && <span aria-hidden="true" className="inline-flex">{item.icon}</span>}
              {item.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
