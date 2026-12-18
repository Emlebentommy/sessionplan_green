import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { Popover, PopoverAnchor, PopoverTrigger } from '@/components/primitives/popover';
import { cn } from '@/lib/utils';
import type { Person, WorkshopItem } from '@/types/workshop';
import { AssignPersonsPopover } from '../AssignPersonsPopover';

interface AssignPersonsButtonProps {
  item: Pick<WorkshopItem, 'id' | 'title' | 'personIds'>;
  /** The plan's persons. */
  persons: Person[];
  /** Live Mode: invisible, not focusable, its place kept. */
  held?: boolean;
}

/** Something floating-ui can position against: the card header, and its element for scroll and resize tracking. */
interface HeaderAnchor {
  getBoundingClientRect(): DOMRect;
  readonly contextElement?: Element;
}

/**
 * The round "+" on block, group and breakout cards (ItemHeader's `assign`
 * slot): opens a picker to assign persons and whole teams, to take over
 * accounts with access, or to create a person by typing a name. It always
 * keeps its place and only fades in when the card is hovered or something in
 * it has the focus, so nothing moves under the pointer. The picker is
 * anchored to the header's right edge, which stays put while avatars are
 * added (the "+" itself moves left with every avatar).
 */
export const AssignPersonsButton = ({ item, persons, held = false }: AssignPersonsButtonProps) => {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(false);
  const descriptionId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const headerAnchor = useRef<HeaderAnchor>({
    getBoundingClientRect: () => {
      const trigger = triggerRef.current;
      return (trigger?.closest('.item-header') ?? trigger)?.getBoundingClientRect() ?? new DOMRect();
    },
    get contextElement() {
      return triggerRef.current?.closest('.item-header') ?? triggerRef.current ?? undefined;
    },
  });

  // Live Mode started while the picker was open: it goes with the "+".
  useEffect(() => {
    if (held) setOpen(false);
  }, [held]);

  const title = item.title.trim();
  // Screen readers hear who is assigned (the card's avatars only have tooltips).
  const assignedNames = useMemo(() => {
    const byId = new Map(persons.map((person) => [person.id, person.name]));
    return [...new Set(item.personIds ?? [])].flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  }, [item.personIds, persons]);
  const label = title ? t('people.assign.buttonNamed', { title }) : t('people.assign.button');

  return (
    <Popover open={open && !held} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-person-add=""
          aria-label={label}
          title={label}
          aria-describedby={held ? undefined : descriptionId}
          aria-hidden={held || undefined}
          tabIndex={held ? -1 : undefined}
          // The card opens its details on click; Radix still toggles (nothing is prevented).
          onClick={(event) => event.stopPropagation()}
          className={cn(
            'item-person-add ui-focus relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full',
            'border border-dashed border-muted-foreground/60 bg-card text-muted-foreground',
            'hover:border-solid hover:border-primary hover:bg-accent hover:text-foreground',
            'data-[state=open]:border-solid data-[state=open]:border-primary data-[state=open]:text-foreground',
            'opacity-0 transition-opacity duration-100 motion-reduce:transition-none',
            'group-hover/item:opacity-100 group-focus-within/item:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100',
            // Touch screens cannot hover: always there, in the resting style.
            '[@media(hover:none)]:opacity-100',
            // Devices that can hover: an invisible "+" must not catch a click meant for the card.
            '[@media(hover:hover)]:pointer-events-none group-hover/item:pointer-events-auto focus-visible:pointer-events-auto data-[state=open]:pointer-events-auto',
            // Phones use the details drawer (the hook renders nothing there; this covers the first paint).
            'max-md:hidden print:hidden',
            held && 'invisible',
          )}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      {/* After the trigger: Radix first anchors to the trigger, and only a later anchor replaces it. */}
      <PopoverAnchor virtualRef={headerAnchor} />
      {!held && (
        <span id={descriptionId} className="sr-only">
          {assignedNames.length > 0
            ? t('people.assign.assigned', { names: assignedNames.join(', ') })
            : t('people.assign.noneAssigned')}
        </span>
      )}
      {open && !held && <AssignPersonsPopover item={item} persons={persons} />}
    </Popover>
  );
};
