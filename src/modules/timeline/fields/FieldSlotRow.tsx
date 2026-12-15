import { forwardRef, useState, type ButtonHTMLAttributes, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { FieldType, LinkValue } from '@/types/workshop';
import { LinkAddPopover } from './LinkAddPopover';

/** An empty field offered on a card: notes, material or one of the plan's own fields. */
export interface FieldSlot {
  /** `notes`, `material` or the field ID. */
  key: string;
  name: string;
  type: FieldType;
  icon: LucideIcon;
}

interface FieldSlotRowProps {
  slots: FieldSlot[];
  /** Title of the item the slots belong to (names the toolbar; empty = untitled). */
  itemTitle?: string;
  /** Narrow rooms: icons only (the name is the tooltip and the accessible name). */
  iconOnly?: boolean;
  /** Text fields: open the field's editor with the cursor in it. */
  onActivateText: (key: string) => void;
  onAddLink: (key: string, link: LinkValue) => void;
  onPickFiles: (key: string) => void;
}

interface SlotButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  field: FieldSlot;
  iconOnly: boolean;
  label: string;
}

const SlotButton = forwardRef<HTMLButtonElement, SlotButtonProps>(({ field: slot, iconOnly, label, className, onClick, ...props }, ref) => {
  const Icon = slot.icon;
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      data-field-slot={slot.key}
      onClick={(event) => {
        // The card itself opens the details dialog.
        event.stopPropagation();
        onClick?.(event);
      }}
      className={cn(
        'ui-focus inline-flex h-5 min-w-0 max-w-[11rem] items-center gap-1 rounded border border-dashed border-muted-foreground/30 px-1.5',
        '[@media(pointer:coarse)]:h-9',
        'text-xs text-muted-foreground transition-colors hover:border-muted-foreground/70 hover:bg-accent/60 hover:text-foreground',
        iconOnly && 'w-6 justify-center px-0 [@media(pointer:coarse)]:w-9',
        className,
      )}
      {...props}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      {!iconOnly && <span className="truncate">{slot.name}…</span>}
    </button>
  );
});
SlotButton.displayName = 'SlotButton';

/**
 * The row of empty fields at the bottom of a card. It always takes its place
 * (nothing jumps while the pointer moves) and fades in while the card is
 * hovered or anything in it has the keyboard focus; on touch screens it stays
 * faintly visible. Hidden while dragging (`[data-dnd-active]`) and on paper.
 * Each slot looks like an empty field: text slots put the cursor into the
 * field, link slots open the link form, file slots the file picker.
 * A toolbar with one tab stop per card (roving tabindex): ← / → (and Home /
 * End) move between the slots, so a plan of many cards is not dozens of Tab
 * presses long.
 */
export const FieldSlotRow = ({ slots, itemTitle = '', iconOnly = false, onActivateText, onAddLink, onPickFiles }: FieldSlotRowProps) => {
  const { t } = useTranslation('fields');
  const [activeIndex, setActiveIndex] = useState(0);
  if (slots.length === 0) return null;
  const tabStop = Math.min(activeIndex, slots.length - 1);
  const title = itemTitle.trim();

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-field-slot]'));
    const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (from === -1) return;
    const to = event.key === 'ArrowRight' ? (from + 1) % buttons.length
      : event.key === 'ArrowLeft' ? (from - 1 + buttons.length) % buttons.length
        : event.key === 'Home' ? 0
          : event.key === 'End' ? buttons.length - 1
            : null;
    if (to === null) return;
    event.preventDefault();
    // Not to the card (keyboard drag) or the planner's shortcuts.
    event.stopPropagation();
    setActiveIndex(to);
    buttons[to].focus();
  };
  const roving = (index: number) => ({
    tabIndex: index === tabStop ? 0 : -1,
    onFocus: () => setActiveIndex(index),
  });

  return (
    <div
      role="toolbar"
      aria-label={title ? t('slot.groupFor', { title }) : t('slot.group')}
      onKeyDown={handleKeyDown}
      data-field-slots=""
      className={cn(
        'item-field-slots flex flex-wrap items-center gap-1.5 pt-1.5 print:hidden',
        'opacity-0 transition-opacity duration-100 motion-reduce:transition-none',
        'group-hover/item:opacity-100 group-focus-within/item:opacity-100 focus-within:opacity-100',
        '[@media(hover:none)]:opacity-60',
      )}
    >
      {slots.map((slot, index) => {
        if (slot.type === 'link') {
          return (
            <LinkAddPopover key={slot.key} fieldName={slot.name} onAdd={(link) => onAddLink(slot.key, link)}>
              <SlotButton field={slot} iconOnly={iconOnly} label={t('slot.addLink', { name: slot.name })} {...roving(index)} />
            </LinkAddPopover>
          );
        }
        if (slot.type === 'file') {
          return (
            <SlotButton
              key={slot.key}
              field={slot}
              iconOnly={iconOnly}
              label={t('slot.addFile', { name: slot.name })}
              onClick={() => onPickFiles(slot.key)}
              {...roving(index)}
            />
          );
        }
        return (
          <SlotButton
            key={slot.key}
            field={slot}
            iconOnly={iconOnly}
            label={t('slot.addText', { name: slot.name })}
            onClick={() => onActivateText(slot.key)}
            {...roving(index)}
          />
        );
      })}
    </div>
  );
};
