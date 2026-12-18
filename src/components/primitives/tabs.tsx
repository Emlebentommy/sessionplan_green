/**
 * Tabs — an accessible tablist with its panels (WAI-ARIA APG "Tabs with
 * automatic activation"), without a dependency: the arrow keys (and Home/End)
 * move between the tabs and show them, only the selected tab is in the tab
 * order, every tab controls its panel (`aria-controls`) and every panel is
 * labelled by its tab. Panels are focusable (`tabIndex=0`) so their content
 * can be scrolled by keyboard.
 *
 * Controlled: the caller keeps the selected value. Hidden panels render
 * nothing unless `keepMounted` (then they stay in the DOM, `hidden`).
 *
 * Used by McpClientInstructions and the history sheet („Aktivität“ / „Versionen“).
 */
import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface TabItem<T extends string> {
  value: T;
  label: ReactNode;
}

export interface TabsProps<T extends string> {
  items: readonly TabItem<T>[];
  value: T;
  onValueChange: (value: T) => void;
  /** Accessible name of the tablist. */
  label: string;
  /** Panel content of a tab (called for the selected one, or for all with `keepMounted`). */
  renderPanel: (value: T) => ReactNode;
  /** Hidden panels stay mounted (state such as an input survives switching). */
  keepMounted?: boolean;
  /** Prefix of the tab and panel ids (default: a generated one). */
  idBase?: string;
  listClassName?: string;
  tabClassName?: string;
  panelClassName?: string;
}

/** The segmented look of a tablist: tabs on a muted track, the selected one raised. */
export const tabListClassName = 'flex gap-1 rounded-md bg-muted p-1';

export const tabClassNames = (selected: boolean): string =>
  cn(
    'ui-focus min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-sm px-3 text-sm font-medium transition-colors',
    selected ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
  );

export function Tabs<T extends string>({
  items,
  value,
  onValueChange,
  label,
  renderPanel,
  keepMounted = false,
  idBase,
  listClassName,
  tabClassName,
  panelClassName,
}: TabsProps<T>) {
  const generatedId = useId();
  const baseId = idBase ?? generatedId;
  const tabRefs = useRef(new Map<T, HTMLButtonElement | null>());
  const tabId = (tab: T) => `${baseId}-tab-${tab}`;
  const panelId = (tab: T) => `${baseId}-panel-${tab}`;

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = items.findIndex((item) => item.value === value);
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next === null) return;
    event.preventDefault();
    const target = items[next].value;
    onValueChange(target);
    tabRefs.current.get(target)?.focus();
  };

  return (
    <>
      <div role="tablist" aria-label={label} aria-orientation="horizontal" className={cn(tabListClassName, listClassName)}>
        {items.map((item) => {
          const selected = item.value === value;
          return (
            <button
              key={item.value}
              ref={(element) => {
                tabRefs.current.set(item.value, element);
              }}
              type="button"
              role="tab"
              id={tabId(item.value)}
              aria-selected={selected}
              aria-controls={panelId(item.value)}
              tabIndex={selected ? 0 : -1}
              onClick={() => onValueChange(item.value)}
              onKeyDown={handleKeyDown}
              className={cn(tabClassNames(selected), tabClassName)}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      {items.map((item) => {
        const selected = item.value === value;
        return (
          <div
            key={item.value}
            role="tabpanel"
            id={panelId(item.value)}
            aria-labelledby={tabId(item.value)}
            hidden={!selected}
            tabIndex={0}
            className={cn('ui-focus', panelClassName)}
          >
            {(selected || keepMounted) && renderPanel(item.value)}
          </div>
        );
      })}
    </>
  );
}
