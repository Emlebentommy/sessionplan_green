import type { ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { cn } from '@/lib/utils';

export interface SidebarRowAction {
  key: string;
  /** Accessible name, tooltip and menu entry; names the row's entry ("„Technik“ löschen"). */
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  destructive?: boolean;
  disabled?: boolean;
}

interface SidebarRowActionsProps {
  actions: SidebarRowAction[];
  /** Name of the "…" menu on touch screens ("Aktionen für „Technik“"). */
  menuLabel: string;
}

/**
 * The actions of a sidebar row without taking room from its name.
 *
 * - Mouse and trackpad: small icon buttons that lie over the end of the row
 *   while it is hovered or has focus (the row needs `relative group/row`);
 *   otherwise the name has the whole width. Disabled actions are left out
 *   instead of showing as greyed icons on a row that is not hovered.
 * - Touch: one "…" button (44px) with the actions as a menu, instead of up to
 *   four 44px buttons that left no room for the name.
 */
export const SidebarRowActions = ({ actions, menuLabel }: SidebarRowActionsProps) => {
  return (
    <>
      <div
        data-sidebar-row-actions=""
        className={cn(
          'absolute inset-y-0 right-0 hidden items-center gap-0.5 rounded-r-lg pl-6 pr-1',
          'bg-gradient-to-l from-card via-card to-transparent',
          '[@media(hover:hover)_and_(pointer:fine)]:flex',
          'opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100',
        )}
      >
        {actions.map((action) => (
          <Button
            key={action.key}
            variant="plain"
            size="none"
            disabled={action.disabled}
            onClick={(event) => {
              event.stopPropagation();
              action.onSelect();
            }}
            className={cn(
              'rounded p-1 disabled:hidden',
              action.destructive ? 'hover:bg-destructive/10' : 'hover:bg-muted-foreground/10',
            )}
            title={action.label}
            aria-label={action.label}
          >
            {action.icon}
          </Button>
        ))}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="plain"
            size="none"
            className="shrink-0 rounded p-1 hover:bg-muted-foreground/10 [@media(hover:hover)_and_(pointer:fine)]:hidden"
            aria-label={menuLabel}
            title={menuLabel}
            onClick={(event) => event.stopPropagation()}
          >
            <MoreHorizontal className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" aria-label={menuLabel}>
          {actions.map((action) => (
            <DropdownMenuItem
              key={action.key}
              disabled={action.disabled}
              onSelect={action.onSelect}
              className={cn('gap-2', action.destructive && 'text-destructive-text focus:text-destructive-text')}
            >
              <span aria-hidden="true" className="inline-flex">{action.icon}</span>
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
};
