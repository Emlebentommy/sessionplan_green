/**
 * One session in the overview: title (opens the planner), event date and
 * size, who changed it when, sharing indicators and the action menu.
 */
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  CalendarDays,
  CalendarRange,
  Copy,
  Eye,
  Globe,
  Link2,
  Loader2,
  LogOut,
  MoreHorizontal,
  Pencil,
  Share2,
  Trash2,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { SessionSummary } from '@/lib/api/types';
import { sessionPath } from '@/lib/routes';
import { formatDuration } from '@/lib/workshopStorage';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import { Button } from '@/components/primitives/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { formatEventDate, formatTimestamp, formatWhen } from './sessionListModel';

export interface SessionRowActions {
  onRename(session: SessionSummary): void;
  onDuplicate(session: SessionSummary): void;
  onShare(session: SessionSummary): void;
  /** Delete (own session). */
  onDelete(session: SessionSummary): void;
  /** Remove from my list (shared session). */
  onLeave(session: SessionSummary): void;
}

export interface SessionRowProps extends SessionRowActions {
  session: SessionSummary;
  /** Title as shown (translated default title). */
  title: string;
  /** Id of the logged-in person, for "von dir". */
  currentUserId: number | null;
  /** Reference time for "vor 5 Minuten" (ms). */
  now: number;
  dateLocale: string;
  /** A request for this entry is running (e.g. being duplicated). */
  busy: boolean;
}

function Indicator({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
      <Icon className="h-3 w-3" aria-hidden="true" />
      {children}
    </span>
  );
}

export function SessionRow({
  session,
  title,
  currentUserId,
  now,
  dateLocale,
  busy,
  onRename,
  onDuplicate,
  onShare,
  onDelete,
  onLeave,
}: SessionRowProps) {
  const { t } = useTranslation('dashboard');
  const { t: tCommon } = useTranslation('common');
  const isOwner = session.permission === 'owner';
  const canEdit = session.permission !== 'view';
  // For people it is shared with, the count would include themselves.
  const sharedWithPeople = isOwner && session.shareCount > 0;
  const when = formatWhen(session.updatedAt, now, dateLocale, t);
  const editor = session.updatedBy;
  const changed = !editor
    ? t('row.changed', { when })
    : editor.id === currentUserId
      ? t('row.changedByYou', { when })
      : t('row.changedBy', { when, name: editor.name });

  return (
    <li className="relative flex items-start gap-3 p-4 transition-colors hover:bg-accent/50 sm:gap-4">
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to={sessionPath(session.id)}
            className="min-w-0 break-words font-medium text-foreground after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-none focus-visible:after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          >
            {title}
          </Link>
          {session.permission === 'edit' && <Indicator icon={Pencil}>{t('permission.edit')}</Indicator>}
          {session.permission === 'view' && <Indicator icon={Eye}>{t('permission.view')}</Indicator>}
        </div>

        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {session.date && (
            <span className="inline-flex items-center gap-1">
              <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only">{t('row.eventDate')}: </span>
              {formatEventDate(session.date, dateLocale)}
            </span>
          )}
          {session.dayCount !== null && session.dayCount > 1 && (
            <span className="inline-flex items-center gap-1">
              <CalendarRange className="h-3.5 w-3.5" aria-hidden="true" />
              {t('row.days', { count: session.dayCount })}
            </span>
          )}
          <span>{t('row.items', { count: session.itemCount })}</span>
          {session.totalDuration > 0 && <span>{formatDuration(session.totalDuration, tCommon)}</span>}
        </p>

        <p className="text-xs text-muted-foreground">
          {!isOwner && (
            <>
              <UserAvatar user={session.owner} size="xs" className="mr-1 align-middle" />
              {t('row.ownedBy', { name: session.owner.name })} ·{' '}
            </>
          )}
          <time dateTime={session.updatedAt} title={formatTimestamp(session.updatedAt, dateLocale)}>
            {changed}
          </time>
        </p>

        {(session.isPublic || session.hasEditLink || sharedWithPeople) && (
          <p className="flex flex-wrap gap-1.5">
            {session.isPublic && <Indicator icon={Globe}>{t('sharing.public')}</Indicator>}
            {session.hasEditLink && <Indicator icon={Link2}>{t('sharing.editLink')}</Indicator>}
            {sharedWithPeople && <Indicator icon={Users}>{t('sharing.people', { count: session.shareCount })}</Indicator>}
          </p>
        )}
      </div>

      <div className="relative z-10 flex shrink-0 items-center gap-1">
        {busy && (
          <span role="status" className="text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span className="sr-only">{t('row.duplicating')}</span>
          </span>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t('row.actions', { title })}>
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            {canEdit && (
              <DropdownMenuItem className="gap-2" onSelect={() => onRename(session)}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                {t('actions.rename')}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem className="gap-2" disabled={busy} onSelect={() => onDuplicate(session)}>
              <Copy className="h-4 w-4" aria-hidden="true" />
              {t('actions.duplicate')}
            </DropdownMenuItem>
            <DropdownMenuItem className="gap-2" onSelect={() => onShare(session)}>
              <Share2 className="h-4 w-4" aria-hidden="true" />
              {t('actions.share')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {isOwner ? (
              <DropdownMenuItem className="gap-2 text-destructive-text focus:text-destructive-text" onSelect={() => onDelete(session)}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {t('actions.delete')}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem className="gap-2" onSelect={() => onLeave(session)}>
                <LogOut className="h-4 w-4" aria-hidden="true" />
                {t('actions.leave')}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}
