/**
 * What the overview shows instead of the list: no sessions yet, nothing that
 * matches the search or filter (with a way into the archive when archived
 * sessions would match), an empty archive, or a failed load.
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Archive, FileUp, Inbox, LayoutTemplate, Loader2, Plus, SearchX, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import type { SessionFilter } from './sessionListModel';

function EmptyFrame({
  icon: Icon,
  title,
  children,
  actions,
  tone = 'muted',
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  tone?: 'muted' | 'warning';
}) {
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed bg-card px-6 py-12 text-center">
      <span
        className={
          tone === 'warning'
            ? 'flex h-12 w-12 items-center justify-center rounded-full bg-warning/10 text-warning-text'
            : 'flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary-text'
        }
      >
        <Icon className="h-6 w-6" aria-hidden="true" />
      </span>
      <h2 className="mt-4 text-lg font-semibold">{title}</h2>
      {children && <div className="mt-1 max-w-md text-sm text-muted-foreground">{children}</div>}
      {actions && <div className="mt-6 flex flex-wrap justify-center gap-2">{actions}</div>}
    </div>
  );
}

export interface NoSessionsProps {
  onCreate(): void;
  onFromTemplate(): void;
  onImport(): void;
  isCreating: boolean;
}

/** The person has no sessions at all yet (none own, none shared). */
export function NoSessions({ onCreate, onFromTemplate, onImport, isCreating }: NoSessionsProps) {
  const { t } = useTranslation('dashboard');
  return (
    <EmptyFrame
      icon={Inbox}
      title={t('empty.none.title')}
      actions={(
        <>
          <Button onClick={onCreate} disabled={isCreating}>
            {isCreating ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
            {t('new.button')}
          </Button>
          <Button variant="outline" onClick={onFromTemplate} disabled={isCreating}>
            <LayoutTemplate aria-hidden="true" />
            {t('new.fromTemplate')}
          </Button>
          <Button variant="outline" onClick={onImport} disabled={isCreating}>
            <FileUp aria-hidden="true" />
            {t('new.importFile')}
          </Button>
        </>
      )}
    >
      <p>{t('empty.none.text')}</p>
    </EmptyFrame>
  );
}

/**
 * „n passende Sessions im Archiv – Im Archiv anzeigen“: outside the archive,
 * when archived sessions match the search. Switching keeps the search.
 */
export function ArchivedMatchesHint({ count, onShowArchive }: { count: number; onShowArchive(): void }) {
  const { t } = useTranslation('dashboard');
  if (count <= 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      <Archive className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{t('list.archivedMatches', { count })}</span>
      <Button variant="link" size="sm" className="h-auto p-0" onClick={onShowArchive}>
        {t('list.showArchived')}
      </Button>
    </p>
  );
}

export interface NoMatchesProps {
  query: string;
  filter: SessionFilter;
  onReset(): void;
  onCreate(): void;
  isCreating: boolean;
  /** Archived sessions that match search and filter (outside the archive view). */
  archivedMatches?: number;
  /** Switches to the archive (the search stays). */
  onShowArchive?(): void;
}

/** The search or filter hides every session. */
export function NoMatches({
  query,
  filter,
  onReset,
  onCreate,
  isCreating,
  archivedMatches = 0,
  onShowArchive = () => {},
}: NoMatchesProps) {
  const { t } = useTranslation('dashboard');
  if (!query.trim() && filter === 'archived') {
    return (
      <EmptyFrame icon={Archive} title={t('empty.noArchived.title')}>
        <p>{t('empty.noArchived.text')}</p>
      </EmptyFrame>
    );
  }
  if (!query.trim() && archivedMatches > 0) {
    // Everything of this filter is archived: say so instead of "nothing found".
    return (
      <EmptyFrame
        icon={Archive}
        title={t(`empty.allArchived.${filter === 'mine' ? 'mine' : filter === 'shared' ? 'shared' : 'all'}`)}
        actions={(
          <>
            <Button variant="outline" onClick={onShowArchive}>
              <Archive aria-hidden="true" />
              {t('empty.allArchived.show')}
            </Button>
            {filter !== 'shared' && (
              <Button onClick={onCreate} disabled={isCreating}>
                {isCreating ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
                {t('new.button')}
              </Button>
            )}
          </>
        )}
      >
        <p>{t('empty.allArchived.text')}</p>
      </EmptyFrame>
    );
  }
  if (!query.trim() && filter === 'shared') {
    return (
      <EmptyFrame icon={Users} title={t('empty.noShared.title')}>
        <p>{t('empty.noShared.text')}</p>
      </EmptyFrame>
    );
  }
  if (!query.trim() && filter === 'mine') {
    return (
      <EmptyFrame
        icon={Inbox}
        title={t('empty.noMine.title')}
        actions={(
          <Button onClick={onCreate} disabled={isCreating}>
            {isCreating ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
            {t('new.button')}
          </Button>
        )}
      >
        <p>{t('empty.noMine.text')}</p>
      </EmptyFrame>
    );
  }
  return (
    <EmptyFrame
      icon={SearchX}
      title={t('empty.noMatches.title')}
      actions={(
        <>
          {filter !== 'archived' && archivedMatches > 0 && (
            <Button variant="outline" onClick={onShowArchive}>
              <Archive aria-hidden="true" />
              {t('list.showArchived')}
            </Button>
          )}
          <Button variant="outline" onClick={onReset}>{t('empty.noMatches.reset')}</Button>
        </>
      )}
    >
      <p>{t('empty.noMatches.text', { query: query.trim() })}</p>
      {filter !== 'archived' && archivedMatches > 0 && <p className="mt-1">{t('list.archivedMatches', { count: archivedMatches })}</p>}
    </EmptyFrame>
  );
}

/** The first load failed. */
export function LoadFailed({ message, onRetry }: { message: string | null; onRetry(): void }) {
  const { t } = useTranslation('dashboard');
  return (
    <div role="alert">
      <EmptyFrame
        icon={AlertTriangle}
        tone="warning"
        title={t('errors.loadFailed')}
        actions={<Button onClick={onRetry}>{t('errors.retry')}</Button>}
      >
        {message && <p>{message}</p>}
      </EmptyFrame>
    </div>
  );
}
