/**
 * UserSearchField — Combobox to pick a person of this instance by name or
 * e-mail (`GET /api/users?q=`, debounced). Arrow keys move through the
 * results, Enter picks, Escape closes the list. A surrounding dialog should
 * ignore that Escape (ShareDialog checks for an expanded combobox).
 * Used by: PeopleSection (add a person), TransferSection (new owner).
 */
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Search } from 'lucide-react';
import { Input } from '@/components/primitives/input';
import { Label } from '@/components/primitives/label';
import { useUserSearch } from '@/hooks/useSessionSharing';
import type { UserSearchResult } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { PersonInitials } from './ShareParts';

interface UserSearchFieldProps {
  label: string;
  placeholder?: string;
  /** People who are listed but cannot be picked, with the reason shown next to them. */
  unavailable?: ReadonlyMap<number, string>;
  onPick(user: UserSearchResult): void;
  disabled?: boolean;
  /** Shown to the right of the field (e.g. the permission for new people). */
  addon?: ReactNode;
  autoFocus?: boolean;
}

export function UserSearchField({ label, placeholder, unavailable, onPick, disabled, addon, autoFocus }: UserSearchFieldProps) {
  const { t } = useTranslation('share');
  const inputId = useId();
  const listId = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const { users, isSearching, failed } = useUserSearch(query);

  const hasQuery = query.trim() !== '';
  const showPopup = open && hasQuery;
  const isPickable = (user: UserSearchResult) => !unavailable?.has(user.id);
  const active = activeIndex >= 0 && activeIndex < users.length ? users[activeIndex] : undefined;
  const optionId = (user: UserSearchResult) => `${listId}-${user.id}`;

  const pick = (user: UserSearchResult) => {
    if (!isPickable(user)) return;
    onPick(user);
    setQuery('');
    setOpen(false);
    setActiveIndex(-1);
  };

  /** Next pickable result from `from` in `direction`, wrapping around; -1 if none. */
  const step = (from: number, direction: 1 | -1) => {
    for (let offset = 1; offset <= users.length; offset += 1) {
      const index = (from + direction * offset + users.length * 2) % users.length;
      if (isPickable(users[index])) return index;
    }
    return -1;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        if (!hasQuery) return;
        event.preventDefault();
        setOpen(true);
        const down = event.key === 'ArrowDown';
        // Without an active result, down starts at the first one and up at the last one.
        const from = activeIndex >= 0 ? activeIndex : down ? -1 : 0;
        if (users.length > 0) setActiveIndex(step(from, down ? 1 : -1));
        break;
      }
      case 'Enter':
        if (showPopup && active) {
          event.preventDefault();
          pick(active);
        }
        break;
      case 'Escape':
        if (showPopup) {
          setOpen(false);
          setActiveIndex(-1);
        }
        break;
    }
  };

  let status: string | null = null;
  if (showPopup) {
    if (failed) status = t('search.failed');
    else if (isSearching && users.length === 0) status = t('search.searching');
    else if (!isSearching && users.length === 0) status = t('search.noResults');
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor={inputId}>{label}</Label>
      <div className="flex items-start gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            id={inputId}
            type="text"
            role="combobox"
            enterKeyHint="search"
            autoComplete="off"
            spellCheck={false}
            aria-autocomplete="list"
            aria-expanded={showPopup}
            aria-controls={listId}
            aria-activedescendant={showPopup && active ? optionId(active) : undefined}
            placeholder={placeholder}
            value={query}
            disabled={disabled}
            autoFocus={autoFocus}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
              setActiveIndex(-1);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onKeyDown={handleKeyDown}
            className="h-9 pl-9 pr-9"
          />
          {showPopup && isSearching && (
            <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-hidden="true" />
          )}
        </div>
        {addon}
      </div>
      <div hidden={!showPopup} className="overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-sm">
        <ul id={listId} role="listbox" aria-label={label} className="max-h-60 overflow-y-auto p-1">
          {showPopup && users.map((user, index) => {
            const note = unavailable?.get(user.id);
            return (
              <li
                key={user.id}
                id={optionId(user)}
                role="option"
                aria-selected={index === activeIndex}
                aria-disabled={note ? true : undefined}
                // Keep the focus in the field: blurring would close the list before the click.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(user)}
                onMouseMove={() => note === undefined && index !== activeIndex && setActiveIndex(index)}
                className={cn(
                  'flex cursor-pointer items-center gap-3 rounded-sm px-2 py-1.5 text-sm',
                  index === activeIndex && 'bg-accent text-accent-foreground',
                  note !== undefined && 'cursor-default opacity-60',
                )}
              >
                <PersonInitials name={user.name} className="h-7 w-7" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{user.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
                </span>
                {note && <span className="shrink-0 text-xs text-muted-foreground">{note}</span>}
              </li>
            );
          })}
        </ul>
        {status && <p className="px-3 py-2 text-sm text-muted-foreground">{status}</p>}
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {showPopup && !isSearching && !failed ? t('search.resultCount', { count: users.length }) : ''}
      </span>
    </div>
  );
}
