import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Plus, Search, Users } from 'lucide-react';
import { PopoverContent } from '@/components/primitives/popover';
import { Input } from '@/components/primitives/input';
import { InactivePersonBadge } from '@/components/atoms/InactivePersonBadge';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import {
  MAX_PERSON_NAME_INPUT,
  normalizePersonName,
  personDisplay,
  personForMember,
  personPickerModel,
  teamColor,
  type PersonPickerOption,
  type PersonPickerSection,
} from '@/lib/people';
import { avatarColor } from '@/lib/userAvatar';
import { cn } from '@/lib/utils';
import { usePlanMembers } from '@/modules/planner/planMembers';
import { usePlanPeopleActions } from '@/modules/planner/planPeople';
import { usePlanTeams } from '@/modules/planner/planTeams';
import type { Person, WorkshopItem } from '@/types/workshop';

interface AssignPersonsPopoverProps {
  item: Pick<WorkshopItem, 'id' | 'title' | 'personIds'>;
  persons: Person[];
}

/**
 * The picker of the "+" on cards (inside AssignPersonsButton's Popover):
 * a search field (combobox) over one multi-select listbox with a group per
 * team (its „Ganzes Team“ entry and members), "Ohne Team", the accounts with
 * access that no person stands for yet, and „„Name“ neu anlegen“. Every pick
 * is one undo step (planPeople actions) and keeps the picker open; a status
 * region announces it. Arrow keys move, Enter picks, Escape first clears the
 * search, then closes. Events stay inside: the card under it must not open
 * its details.
 */
export const AssignPersonsPopover = ({ item, persons }: AssignPersonsPopoverProps) => {
  const { t } = useTranslation('common');
  const teams = usePlanTeams();
  const planMembers = usePlanMembers();
  const actions = usePlanPeopleActions();
  const baseId = useId();
  const headingId = `${baseId}-heading`;
  const listId = `${baseId}-list`;
  const inputId = `${baseId}-search`;
  const [query, setQuery] = useState('');
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const contentRef = useRef<HTMLDivElement>(null);

  const canCreate = !!actions.createPersonOnItem;
  // Accounts only once known (and only when a person can be added for them).
  const members = planMembers.loaded && canCreate ? planMembers.list : null;
  const selectedIds = item.personIds;
  const model = useMemo(
    () => personPickerModel({
      persons,
      teams,
      members,
      currentUserId: planMembers.currentUserId,
      selectedIds: selectedIds ?? [],
      query,
      canCreate,
    }),
    [persons, teams, members, planMembers.currentUserId, selectedIds, query, canCreate],
  );
  const hasQuery = query.trim() !== '';
  // While typing, the first entry is active (Enter takes the only match or creates the name) until the
  // arrow keys or the pointer pick another one.
  const chosenIndex = model.options.findIndex((option) => option.key === activeKey);
  const activeIndex = chosenIndex >= 0 ? chosenIndex : hasQuery && model.options.length > 0 ? 0 : -1;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  // The keyboard and a new or linked person bring the active entry into view (with its group's heading when it
  // is the group's first entry); the pointer does not, or the list would move under it.
  const revealRef = useRef(false);
  const reveal = (key: string | null) => {
    revealRef.current = true;
    setActiveKey(key);
  };
  useEffect(() => {
    if (!revealRef.current || activeIndex < 0) return;
    revealRef.current = false;
    const option = document.getElementById(optionId(activeIndex));
    const heading = option?.previousElementSibling;
    if (heading?.getAttribute('role') === 'presentation') heading.scrollIntoView?.({ block: 'nearest' });
    option?.scrollIntoView?.({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, model]);

  const title = item.title.trim();
  const heading = title ? t('people.assign.heading', { title }) : t('people.assign.headingUntitled');

  const pick = (option: PersonPickerOption) => {
    switch (option.kind) {
      case 'person': {
        const changed = option.selected
          ? actions.unassignPersons?.(item.id, [option.person.id])
          : actions.assignPersons?.(item.id, [option.person.id]);
        if (changed) {
          setStatus(t(option.selected ? 'people.assign.removed' : 'people.assign.added', { name: option.person.name }));
        }
        break;
      }
      case 'team': {
        const changed = option.selected
          ? actions.unassignPersons?.(item.id, option.memberIds)
          : actions.assignTeam?.(item.id, option.team.id);
        if (changed) {
          setStatus(t(option.selected ? 'people.assign.teamRemoved' : 'people.assign.teamAdded', { team: option.team.name }));
        }
        break;
      }
      case 'member': {
        // The account becomes a person (once) and is assigned; the entry moves into the persons above.
        const result = actions.createPersonOnItem?.(item.id, personForMember(option.member));
        if (result) {
          reveal(`person:${result.personId}`);
          setStatus(t('people.assign.added', { name: option.member.name }));
        }
        break;
      }
      case 'create': {
        const name = normalizePersonName(option.name);
        const result = actions.createPersonOnItem?.(item.id, { name, color: avatarColor(name) });
        if (result) {
          setQuery('');
          reveal(`person:${result.personId}`);
          setStatus(t('people.assign.created', { name }));
        }
        break;
      }
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const count = model.options.length;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        if (count === 0) return;
        const down = event.key === 'ArrowDown';
        const next = activeIndex < 0 ? (down ? 0 : count - 1) : (activeIndex + (down ? 1 : -1) + count) % count;
        reveal(model.options[next].key);
        break;
      }
      case 'Enter': {
        event.preventDefault();
        const option = activeIndex >= 0 ? model.options[activeIndex] : count === 1 ? model.options[0] : undefined;
        if (option) pick(option);
        break;
      }
    }
  };

  const renderOption = (option: PersonPickerOption): ReactNode => {
    const index = model.options.indexOf(option);
    const active = index === activeIndex;
    const selected = option.kind === 'person' || option.kind === 'team' ? option.selected : false;
    let content: ReactNode;
    let label: string | undefined;
    switch (option.kind) {
      case 'team':
        label = t('dialog.wholeTeamOf', { team: option.team.name });
        content = (
          <>
            <span className="flex h-5 w-5 shrink-0 items-center justify-center" aria-hidden="true">
              <Users className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1 truncate">{t('dialog.wholeTeam')}</span>
          </>
        );
        break;
      case 'person': {
        const shown = personDisplay(option.person, teams, planMembers.byId, t, planMembers.loaded);
        content = (
          <>
            <span className="shrink-0" aria-hidden="true">
              <PersonAvatar
                name={option.person.name}
                color={option.person.color}
                imageUrl={shown.imageUrl}
                size="xs"
                title=""
                className={shown.inactive ? 'person-avatar--inactive' : undefined}
              />
            </span>
            <span className={cn('min-w-0 flex-1 truncate', shown.inactive && 'person-name--inactive')}>{option.person.name}</span>
            {/* Still assignable: the person stays in the plan, only its account has no access any more. */}
            {shown.inactive && <InactivePersonBadge />}
          </>
        );
        break;
      }
      case 'member':
        content = (
          <>
            <span className="shrink-0" aria-hidden="true">
              <UserAvatar user={option.member} size="xs" />
            </span>
            <span className="min-w-0 flex-1 truncate">
              {option.isYou ? t('dialog.memberYou', { name: option.member.name }) : option.member.name}
              {option.viewOnly && (
                <span className="text-xs text-muted-foreground"> <span aria-hidden="true">·</span> {t('dialog.memberViewOnly')}</span>
              )}
            </span>
          </>
        );
        break;
      case 'create':
        label = t('people.assign.createLong', { name: option.name });
        content = (
          <>
            <span className="flex h-5 w-5 shrink-0 items-center justify-center" aria-hidden="true">
              <Plus className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1 truncate">{t('people.assign.create', { name: option.name })}</span>
          </>
        );
        break;
    }
    return (
      <div
        key={option.key}
        id={optionId(index)}
        role="option"
        aria-selected={selected}
        aria-label={label}
        data-option={option.key}
        // Keep the focus in the search field (a click must not blur it first).
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          setActiveKey(option.key);
          pick(option);
        }}
        onPointerMove={() => !active && setActiveKey(option.key)}
        className={cn(
          'flex min-h-8 [@media(pointer:coarse)]:min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-sm',
          active && 'bg-accent text-accent-foreground',
          option.kind === 'create' && 'font-medium',
        )}
      >
        {content}
        {selected && <Check className="h-3.5 w-3.5 shrink-0 text-primary-text" aria-hidden="true" />}
      </div>
    );
  };

  const sectionHeading = (section: PersonPickerSection): ReactNode => {
    if (section.kind === 'team' && section.team) {
      return (
        <>
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: teamColor(section.team) }} aria-hidden="true" />
          <span className="truncate">{section.team.name}</span>
        </>
      );
    }
    if (section.kind === 'noTeam') return t('sidebar.noTeam');
    if (section.kind === 'members') return t('dialog.members');
    return null;
  };

  const createOption = model.options.find((option) => option.kind === 'create');

  return (
    <PopoverContent
      ref={contentRef}
      side="bottom"
      align="end"
      sideOffset={6}
      collisionPadding={8}
      tabIndex={-1}
      aria-labelledby={headingId}
      data-assign-persons=""
      className="flex w-72 max-h-[min(26rem,var(--radix-popover-content-available-height))] flex-col p-0"
      // Touch: no keyboard popping up just to tick someone; the content takes the focus instead.
      onOpenAutoFocus={(event) => {
        if (window.matchMedia('(pointer: coarse)').matches) {
          event.preventDefault();
          contentRef.current?.focus();
        }
      }}
      onEscapeKeyDown={(event) => {
        if (query !== '') {
          event.preventDefault();
          setQuery('');
          setActiveKey(null);
        }
      }}
      // Portal events still bubble through React to the card, which opens its details on click.
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="space-y-2 border-b p-3 pb-2">
        <p id={headingId} className="truncate text-sm font-medium">{heading}</p>
        <div className="relative">
          <label htmlFor={inputId} className="sr-only">{t('people.assign.search')}</label>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            id={inputId}
            type="text"
            role="combobox"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="done"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
            maxLength={MAX_PERSON_NAME_INPUT}
            placeholder={t('people.assign.searchPlaceholder')}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              reveal(null);
            }}
            onKeyDown={handleKeyDown}
            className="h-9 pl-8"
          />
        </div>
      </div>
      <div
        id={listId}
        role="listbox"
        aria-labelledby={headingId}
        aria-multiselectable="true"
        className="min-h-0 flex-1 overflow-y-auto p-1"
      >
        {model.sections.map((section) => {
          const sectionHeadingId = `${baseId}-${section.key}`;
          const hintId = `${sectionHeadingId}-hint`;
          return (
            <div
              key={section.key}
              role="group"
              aria-labelledby={section.kind === 'flat' ? undefined : sectionHeadingId}
              aria-describedby={section.kind === 'members' ? hintId : undefined}
              data-section={section.kind}
              className="py-0.5"
            >
              {section.kind !== 'flat' && (
                <div
                  id={sectionHeadingId}
                  role="presentation"
                  className="flex items-center gap-1.5 px-2 pb-0.5 pt-1.5 text-xs font-medium text-muted-foreground"
                >
                  {sectionHeading(section)}
                </div>
              )}
              {section.options.map(renderOption)}
              {section.kind === 'members' && (
                <div id={hintId} role="presentation" className="px-2 pb-1 pt-0.5 text-xs text-muted-foreground">
                  {t('dialog.membersHint')}
                </div>
              )}
            </div>
          );
        })}
        {createOption && (
          <div role="presentation" className={cn(model.sections.length > 0 && 'mt-1 border-t pt-1')}>
            {renderOption(createOption)}
          </div>
        )}
      </div>
      {(model.empty && !hasQuery) || (hasQuery && model.options.length === 0) ? (
        <p className="px-3 pb-3 pt-1 text-sm text-muted-foreground">
          {hasQuery ? t('people.assign.noMatches') : t('people.assign.empty')}
        </p>
      ) : null}
      <span className="sr-only" role="status" aria-live="polite">{status}</span>
    </PopoverContent>
  );
};
