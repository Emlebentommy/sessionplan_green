import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

// Literal class names so Tailwind keeps the `.item-header-*` component rules.
const SLOT_CLASS = {
  meta: 'item-header-meta',
  title: 'item-header-title',
  extra: 'item-header-extra',
  persons: 'item-header-persons',
  actions: 'item-header-actions',
} as const;

type ItemHeaderSlot = keyof typeof SLOT_CLASS;

interface ItemHeaderProps {
  /** Start time & duration row. Hide it per breakpoint via `classNames.meta`. */
  meta?: ReactNode;
  title: ReactNode;
  /** Type selector, container badge or breakout controls. */
  extra?: ReactNode;
  persons?: ReactNode;
  actions?: ReactNode;
  /**
   * The "+" that assigns persons (AssignPersonsButton): in the persons slot
   * before the avatars (directly right of `extra`, the category selector), in
   * stacked headers too – there the title row gives up only the width of the
   * "+" and the avatars, and the time row keeps its room (in the actions slot
   * it widened the menu's track and squeezed both rows). Undefined renders
   * exactly as without it.
   */
  assign?: ReactNode;
  /** Narrow breakout lanes: keep the phone arrangement on every breakpoint; on phones the menu is hidden. */
  stacked?: boolean;
  /** From sm to below lg `extra` takes its own row under the title (breakout headers with their room controls). */
  extraRow?: boolean;
  /** Extra classes per slot wrapper, e.g. visibility (`sm:hidden`). */
  classNames?: Partial<Record<ItemHeaderSlot, string>>;
  className?: string;
}

/**
 * Shared header layout of block, group and breakout cards.
 *
 * One DOM order for all breakpoints — only the grid areas change (see
 * `.item-header` in index.css):
 * - phone / stacked: time row with the menu top-right, title with persons
 *   centred beside it, container controls on their own row
 * - sm+: title, controls, persons and menu on one line (with `extraRow`, the
 *   controls on their own row below lg)
 */
export const ItemHeader = ({
  meta,
  title,
  extra,
  persons,
  actions,
  assign,
  stacked = false,
  extraRow = false,
  classNames = {},
  className,
}: ItemHeaderProps) => {
  const slot = (name: ItemHeaderSlot, node: ReactNode) =>
    node ? <div className={cn(SLOT_CLASS[name], classNames[name])}>{node}</div> : null;
  // The "+" shares the persons slot, so the grid areas stay as they are.
  const withAssign = (node: ReactNode) =>
    assign ? <div className="flex items-center gap-2">{assign}{node}</div> : node;

  return (
    <div className={cn('item-header', stacked && 'item-header--stacked', extraRow && 'item-header--extra-row', className)}>
      {slot('meta', meta)}
      {slot('title', title)}
      {slot('extra', extra)}
      {slot('persons', withAssign(persons))}
      {slot('actions', actions)}
    </div>
  );
};
