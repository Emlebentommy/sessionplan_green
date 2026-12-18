/**
 * AddRows — the rows of „Hinzufügen“ (SIDEBAR_SPEC §3.4): a category, „Ohne
 * Kategorie“, the Gruppe and Breakout tiles, a block template.
 *
 * Every row is a real button: click, Enter or Space appends at the end of
 * the active day (a held Enter appends once). From lg it can also be dragged
 * onto the plan by the pointer (the same drag data as before, so the drop
 * handling stays); dnd-kit's keyboard drag is left out (keyboard users
 * append and move the card by its own handle).
 */
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { cn } from '@/lib/utils';
import type { ActiveData } from '@/types/dnd';

interface DraggableToolRowProps {
  /** dnd-kit id (`blocktype-…`, `special-…`, `library-…`). */
  dragId: string;
  dragData: ActiveData;
  dragEnabled: boolean;
  onAppend: () => void;
  label: string;
  title?: string;
  className?: string;
  style?: CSSProperties;
  attributes?: Record<string, string | number | boolean | undefined>;
  children: ReactNode;
}

/** A held Enter on a focused button repeats its click: appends once. */
const ignoreRepeatedEnter = (event: KeyboardEvent<HTMLButtonElement>) => {
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
};

export const DraggableToolRow = ({
  dragId,
  dragData,
  dragEnabled,
  onAppend,
  label,
  title,
  className,
  style,
  attributes,
  children,
}: DraggableToolRowProps) => {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: dragId, data: dragData, disabled: !dragEnabled });
  // Pointer only: no keyboard drag (Enter and Space append).
  const { onKeyDown: _keyboardDrag, ...pointerListeners } = (dragEnabled ? listeners : undefined) ?? {};
  return (
    <button
      type="button"
      ref={setNodeRef}
      {...pointerListeners}
      {...attributes}
      data-tool-row=""
      aria-label={label}
      title={title}
      onClick={onAppend}
      onKeyDown={ignoreRepeatedEnter}
      style={style}
      className={cn(
        'tools-row tools-add-row ui-focus group/add relative flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md text-left',
        dragEnabled && 'cursor-grab touch-pan-y select-none active:cursor-grabbing [-webkit-touch-callout:none]',
        isDragging && 'opacity-50',
        className,
      )}
    >
      {children}
    </button>
  );
};
