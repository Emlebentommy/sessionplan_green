/**
 * The list of sessions in the overview, and its placeholder while loading.
 */
import { useTranslation } from 'react-i18next';
import type { SessionSummary } from '@/lib/api/types';
import { Skeleton } from '@/components/primitives/skeleton';
import { SessionRow, type SessionRowActions } from './SessionRow';

export interface SessionListProps extends SessionRowActions {
  sessions: readonly SessionSummary[];
  /** Title as shown (translated default title). */
  titleOf(session: SessionSummary): string;
  currentUserId: number | null;
  now: number;
  dateLocale: string;
  busyIds: ReadonlySet<string>;
}

export function SessionList({ sessions, titleOf, currentUserId, now, dateLocale, busyIds, ...actions }: SessionListProps) {
  const { t } = useTranslation('dashboard');
  return (
    <ul aria-label={t('list.label')} className="divide-y overflow-hidden rounded-lg border bg-card shadow-sm">
      {sessions.map((session) => (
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
      ))}
    </ul>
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
