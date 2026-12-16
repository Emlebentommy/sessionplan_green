/**
 * The list of sessions in the overview, and its placeholder while loading.
 * With `pinFavorites`, favourites and the other sessions are two lists under
 * the headings „Favoriten“ and „Weitere Sessions“ (only when both have
 * entries; the order inside each comes from the caller).
 */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Star } from 'lucide-react';
import type { SessionSummary } from '@/lib/api/types';
import { Skeleton } from '@/components/primitives/skeleton';
import { SessionRow, type SessionRowActions } from './SessionRow';
import { splitFavorites } from './sessionListModel';

export interface SessionListProps extends SessionRowActions {
  sessions: readonly SessionSummary[];
  /** Title as shown (translated default title). */
  titleOf(session: SessionSummary): string;
  currentUserId: number | null;
  now: number;
  dateLocale: string;
  busyIds: ReadonlySet<string>;
  /** Show favourites as their own list above the others (not in the archive). */
  pinFavorites?: boolean;
}

const LIST_CLASS = 'divide-y overflow-hidden rounded-lg border bg-card shadow-sm';
const HEADING_CLASS = 'mb-2 flex items-center gap-1.5 text-sm font-semibold text-muted-foreground';

export function SessionList({
  sessions,
  titleOf,
  currentUserId,
  now,
  dateLocale,
  busyIds,
  pinFavorites = false,
  ...actions
}: SessionListProps) {
  const { t } = useTranslation('dashboard');
  const favoritesId = useId();
  const othersId = useId();
  const rows = (entries: readonly SessionSummary[]) =>
    entries.map((session) => (
      <SessionRow
        key={session.id}
        session={session}
        title={titleOf(session)}
        currentUserId={currentUserId}
        now={now}
        dateLocale={dateLocale}
        busy={busyIds.has(session.id)}
        {...actions}
      />
    ));

  const { favorites, others } = splitFavorites(sessions);
  if (!pinFavorites || favorites.length === 0 || others.length === 0) {
    return (
      <ul aria-label={t('list.label')} className={LIST_CLASS}>
        {rows(sessions)}
      </ul>
    );
  }
  return (
    <div className="space-y-6">
      <section aria-labelledby={favoritesId}>
        <h2 id={favoritesId} className={HEADING_CLASS}>
          <Star className="h-4 w-4 fill-current text-warning-text" aria-hidden="true" />
          {t('list.favorites')}
        </h2>
        <ul aria-labelledby={favoritesId} className={LIST_CLASS}>
          {rows(favorites)}
        </ul>
      </section>
      <section aria-labelledby={othersId}>
        <h2 id={othersId} className={HEADING_CLASS}>{t('list.others')}</h2>
        <ul aria-labelledby={othersId} className={LIST_CLASS}>
          {rows(others)}
        </ul>
      </section>
    </div>
  );
}

const SKELETON_ROWS = 4;

/** Shown until the first list arrives. */
export function SessionListSkeleton() {
  const { t } = useTranslation('dashboard');
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{t('list.loading')}</span>
      <ul aria-hidden="true" className="divide-y rounded-lg border bg-card shadow-sm">
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <li key={index} className="flex items-start gap-4 p-4">
            <div className="flex-1 space-y-2.5">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3.5 w-3/5" />
              <Skeleton className="h-3 w-1/3" />
            </div>
            <Skeleton className="h-8 w-8" />
          </li>
        ))}
      </ul>
    </div>
  );
}
