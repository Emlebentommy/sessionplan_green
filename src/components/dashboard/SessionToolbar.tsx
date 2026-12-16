/**
 * Search, filter (all / mine / shared with me / archive) and order of the
 * overview. The archive chip only appears while something is archived (or
 * the archive is shown), so most people keep the short toolbar; below `sm`
 * it shows only its icon and count.
 */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, ArrowDownUp, Search, X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { Input } from '@/components/primitives/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/primitives/toggle-group';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import {
  isSessionFilter,
  isSessionSort,
  SESSION_FILTERS,
  SESSION_SORTS,
  type SessionFilter,
  type SessionSort,
} from './sessionListModel';

export interface SessionToolbarProps {
  query: string;
  onQueryChange(query: string): void;
  filter: SessionFilter;
  onFilterChange(filter: SessionFilter): void;
  /** Number of sessions per filter (before searching). */
  counts: Record<SessionFilter, number>;
  sort: SessionSort;
  onSortChange(sort: SessionSort): void;
}

export function SessionToolbar({ query, onQueryChange, filter, onFilterChange, counts, sort, onSortChange }: SessionToolbarProps) {
  const { t } = useTranslation('dashboard');
  const searchId = useId();

  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-center">
      <div className="relative md:w-72 lg:w-80">
        <label htmlFor={searchId} className="sr-only">{t('toolbar.search')}</label>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          id={searchId}
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.preventDefault();
              onQueryChange('');
            }
          }}
          placeholder={t('toolbar.searchPlaceholder')}
          autoComplete="off"
          className="pl-9 pr-9 [&::-webkit-search-cancel-button]:hidden"
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="absolute right-1 top-1/2 h-8 w-8 -translate-y-1/2 text-muted-foreground"
            aria-label={t('toolbar.clearSearch')}
            onClick={() => onQueryChange('')}
          >
            <X aria-hidden="true" />
          </Button>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 md:flex-1">
        <ToggleGroup
          type="single"
          value={filter}
          onValueChange={(value) => {
            // Clicking the active option would clear the selection; keep it instead.
            if (isSessionFilter(value)) onFilterChange(value);
          }}
          aria-label={t('toolbar.filter')}
          className="min-w-0 justify-start gap-0.5 overflow-x-auto rounded-md border bg-muted/50 p-0.5"
        >
          {SESSION_FILTERS.filter((option) => option !== 'archived' || counts.archived > 0 || filter === 'archived').map((option) => (
            <ToggleGroupItem
              key={option}
              value={option}
              size="sm"
              className="h-8 shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-muted-foreground hover:bg-background/60 hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm"
            >
              {option === 'archived' ? (
                <>
                  <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">{t('filter.archived')}</span>
                </>
              ) : (
                t(`filter.${option}`)
              )}{' '}
              <span className="tabular-nums text-xs text-muted-foreground">{counts[option]}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="shrink-0" aria-label={t('toolbar.sortBy', { order: t(`sort.${sort}`) })}>
              <ArrowDownUp aria-hidden="true" />
              <span className="hidden sm:inline">{t(`sort.${sort}`)}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>{t('toolbar.sort')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={sort}
              onValueChange={(value) => {
                if (isSessionSort(value)) onSortChange(value);
              }}
            >
              {SESSION_SORTS.map((option) => (
                <DropdownMenuRadioItem key={option} value={option}>
                  {t(`sort.${option}`)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
