/**
 * What the overview shows instead of the list: no sessions yet, nothing that
 * matches the search or filter, or a failed load.
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, FileUp, Inbox, LayoutTemplate, Loader2, Plus, SearchX, Users } from 'lucide-react';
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

export interface NoMatchesProps {
  query: string;
  filter: SessionFilter;
  onReset(): void;
  onCreate(): void;
  isCreating: boolean;
}

/** The search or filter hides every session. */
export function NoMatches({ query, filter, onReset, onCreate, isCreating }: NoMatchesProps) {
  const { t } = useTranslation('dashboard');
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
      actions={<Button variant="outline" onClick={onReset}>{t('empty.noMatches.reset')}</Button>}
    >
      <p>{t('empty.noMatches.text', { query: query.trim() })}</p>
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
