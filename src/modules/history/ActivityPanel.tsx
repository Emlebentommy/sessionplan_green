/**
 * ActivityPanel — the „Aktivität“ tab of the history sheet: who changed what,
 * newest first, grouped by day, with a person filter, paging and live
 * refresh. Lines that point to something that still exists (a block, a day,
 * a version) are buttons that show it.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, ArrowUpRight, Bot, Loader2, RotateCw, UserX } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/primitives/select';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import type { ActivityActor, ActivityEntry } from '@/lib/api/types';
import { prefersReducedMotion } from '@/lib/itemReveal';
import { cn } from '@/lib/utils';
import { ARROW_TOKEN, describeChange, type ChangeLine, type ChangeTarget } from './activityText';
import { actorName, actorVia, formatDayHeading, formatEntryTime, localDayKey, type HistoryT } from './historyFormat';
import type { SessionHistory } from './useSessionHistory';

/** Changes shown before „+ n weitere Änderungen“. */
const COLLAPSED_CHANGES = 3;
/** Scrolled further than this: new entries are announced with a pill instead of just appearing. */
const SCROLLED_PX = 80;
const ALL = '__all__';

export interface ActivityPanelProps {
  history: SessionHistory;
  /** `useTranslation(['history', 'common', 'fields']).t`. */
  t: HistoryT;
  locale: string;
  now: number;
  currentUserId: number | null;
  hasItem: (itemId: string) => boolean;
  hasDay: (dayId: string) => boolean;
  hasVersion: (versionId: number) => boolean;
  onShowTarget: (target: NonNullable<ChangeTarget>) => void;
}

/** The arrow of "from → to" with a spoken word for screen readers; everything else stays text. */
export const ChangeText = ({ text, arrowWord }: { text: string; arrowWord: string }) => {
  const parts = text.split(ARROW_TOKEN);
  return (
    <>
      {parts.map((part, index) => (
        <span key={index}>
          {index > 0 && (
            <>
              <span aria-hidden="true">→</span>
              <span className="sr-only">{arrowWord}</span>
            </>
          )}
          {part}
        </span>
      ))}
    </>
  );
};

const ActorAvatar = ({ actor }: { actor: ActivityActor }) => {
  if (actor.user) return <UserAvatar user={actor.user} size="sm" className="mt-0.5 shrink-0" />;
  const Icon = actor.via === 'system' ? Bot : UserX;
  return (
    <span aria-hidden="true" className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
      <Icon className="h-4 w-4" />
    </span>
  );
};

const targetHint = (target: NonNullable<ChangeTarget>, t: HistoryT) =>
  t(target.kind === 'item' ? 'activity.showInPlan' : target.kind === 'day' ? 'activity.showDay' : 'activity.showVersion');

export const ChangeLineView = ({ line, t, onShowTarget }: { line: ChangeLine; t: HistoryT; onShowTarget?: (target: NonNullable<ChangeTarget>) => void }) => {
  const arrowWord = t('activity.arrowSr');
  const content = (
    <span className="min-w-0 break-words">
      <ChangeText text={line.text} arrowWord={arrowWord} />
      {line.day && (
        <span className="ml-1.5 inline-block rounded bg-muted px-1.5 text-xs text-muted-foreground">{line.day}</span>
      )}
    </span>
  );
  if (!line.target || !onShowTarget) return <span className="flex px-1 py-0.5">{content}</span>;
  const target = line.target;
  return (
    <button
      type="button"
      onClick={() => onShowTarget(target)}
      className="ui-focus group flex w-full items-start justify-between gap-2 rounded px-1 py-0.5 text-left hover:bg-muted [@media(pointer:coarse)]:min-h-11"
      data-history-target={target.kind}
    >
      {content}
      <span className="sr-only"> {targetHint(target, t)}</span>
      <ArrowUpRight aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-60 group-hover:opacity-100" />
    </button>
  );
};

interface EntryProps {
  entry: ActivityEntry;
  t: HistoryT;
  locale: string;
  now: number;
  currentUserId: number | null;
  describe: (change: ActivityEntry['changes'][number]) => ChangeLine[];
  onShowTarget: (target: NonNullable<ChangeTarget>) => void;
}

const ActivityEntryItem = ({ entry, t, locale, now, currentUserId, describe, onShowTarget }: EntryProps) => {
  const [expanded, setExpanded] = useState(false);
  const listId = `activity-entry-${entry.id}`;
  const time = formatEntryTime(entry.startedAt, entry.endedAt, now, locale, t);
  const via = actorVia(entry.actor, t);
  const shown = expanded ? entry.changes : entry.changes.slice(0, COLLAPSED_CHANGES);
  const lines = shown.flatMap((change, index) => describe(change).map((line, part) => ({ line, key: `${index}:${part}` })));
  const canExpand = entry.changes.length > COLLAPSED_CHANGES;
  const notListed = entry.changeCount - entry.changes.length;
  return (
    <li className="flex gap-3 py-2.5" data-activity-entry={entry.id}>
      <ActorAvatar actor={entry.actor} />
      <div className="min-w-0 flex-1 text-sm">
        <p className="text-muted-foreground">
          <span className="font-medium text-foreground">{actorName(entry.actor, currentUserId, t)}</span>
          {via && <> · {via}</>}
          {' · '}
          <time dateTime={entry.endedAt} title={time.title}>{time.label}</time>
        </p>
        <ul id={listId} className="mt-1 space-y-0.5">
          {lines.map(({ line, key }) => (
            <li key={key}><ChangeLineView line={line} t={t} onShowTarget={onShowTarget} /></li>
          ))}
        </ul>
        {canExpand && (
          <Button
            type="button"
            variant="link"
            size="none"
            className="mt-1 h-auto px-1 text-xs"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? t('activity.less') : t('activity.more', { count: entry.changeCount - COLLAPSED_CHANGES })}
          </Button>
        )}
        {(expanded || !canExpand) && notListed > 0 && (
          <p className="mt-1 px-1 text-xs text-muted-foreground">{t('activity.notListed', { count: notListed })}</p>
        )}
      </div>
    </li>
  );
};

export const StatusLine = ({ children, busy = true }: { children: ReactNode; busy?: boolean }) => (
  <p role="status" className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
    {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
    {children}
  </p>
);

export const LoadFailed = ({ message, retryLabel, onRetry }: { message: string; retryLabel: string; onRetry: () => void }) => (
  <div role="alert" className="space-y-3 py-3 text-sm">
    <p className="text-destructive-text">{message}</p>
    <Button type="button" variant="outline" size="sm" className="gap-2" onClick={onRetry}>
      <RotateCw className="h-4 w-4" aria-hidden="true" />
      {retryLabel}
    </Button>
  </div>
);

export function ActivityPanel({ history, t, locale, now, currentUserId, hasItem, hasDay, hasVersion, onShowTarget }: ActivityPanelProps) {
  const { activity } = history;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const [newCount, setNewCount] = useState(0);
  const firstIdRef = useRef<number | null>(null);
  const lastHeightRef = useRef(0);

  const scroller = () => rootRef.current?.closest<HTMLElement>('[role="tabpanel"]') ?? null;

  const describe = useMemo(() => {
    const ctx = { t, locale };
    const exists = { item: hasItem, day: hasDay, version: hasVersion };
    return (change: ActivityEntry['changes'][number]) => describeChange(change, ctx, exists);
  }, [t, locale, hasItem, hasDay, hasVersion]);

  // New entries on top: keep the reading position when scrolled down, and say so with a pill.
  useLayoutEffect(() => {
    const element = scroller();
    const first = activity.entries[0]?.id ?? null;
    const previousFirst = firstIdRef.current;
    if (element && previousFirst !== null && first !== null && first > previousFirst && element.scrollTop > SCROLLED_PX) {
      element.scrollTop += element.scrollHeight - lastHeightRef.current;
      const added = activity.entries.filter((entry) => entry.id > previousFirst).length;
      setNewCount((count) => count + added);
    }
    firstIdRef.current = first;
    lastHeightRef.current = element?.scrollHeight ?? 0;
  }, [activity.entries]);

  useEffect(() => {
    const element = scroller();
    if (!element) return;
    const onScroll = () => {
      lastHeightRef.current = element.scrollHeight;
      if (element.scrollTop <= SCROLLED_PX) setNewCount(0);
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => element.removeEventListener('scroll', onScroll);
  }, []);

  // Paging: the end of the list coming into view loads the next page (the button does the same).
  const { loadMoreActivity } = history;
  const canLoadMore = activity.status === 'ready' && activity.hasMore && !activity.loadingMore && !activity.moreFailed;
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !canLoadMore || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((records) => {
      if (records.some((record) => record.isIntersecting)) void loadMoreActivity();
    }, { root: scroller(), rootMargin: '200px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [canLoadMore, loadMoreActivity]);

  const groups = useMemo(() => {
    const result: { key: string; heading: string; entries: ActivityEntry[] }[] = [];
    for (const entry of activity.entries) {
      const time = Date.parse(entry.endedAt);
      const key = Number.isNaN(time) ? 'unknown' : localDayKey(time);
      const last = result.at(-1);
      if (last?.key === key) last.entries.push(entry);
      else result.push({ key, heading: Number.isNaN(time) ? '' : formatDayHeading(time, now, locale, t), entries: [entry] });
    }
    return result;
  }, [activity.entries, now, locale, t]);

  const showFilter = activity.actors.length >= 2 || activity.actor !== null;

  return (
    <div ref={rootRef} className="pb-2">
      {showFilter && (
        <div className="flex items-center gap-2 py-2">
          <span id="history-actor-filter" className="shrink-0 text-sm text-muted-foreground">{t('activity.filterLabel')}</span>
          <Select value={activity.actor ?? ALL} onValueChange={(value) => history.setActor(value === ALL ? null : value)}>
            <SelectTrigger aria-labelledby="history-actor-filter" className="h-9 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>{t('activity.filterAll')}</SelectItem>
              {activity.actors.map((actor) => {
                const via = actorVia(actor, t);
                return (
                  <SelectItem key={actor.key} value={actor.key}>
                    {actorName(actor, currentUserId, t)}{via ? ` · ${via}` : ''}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
      )}

      <div role="status" className="sticky top-1 z-10 flex justify-center">
        {newCount > 0 && (
          <Button
            type="button"
            size="sm"
            className="gap-1.5 rounded-full shadow"
            onClick={() => {
              // An explicit 'smooth' would override the global reduced-motion rule (scroll-behavior: auto).
              scroller()?.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
              setNewCount(0);
            }}
          >
            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
            {t('activity.newEntries', { count: newCount })}
          </Button>
        )}
      </div>

      {(activity.status === 'idle' || activity.status === 'loading') && <StatusLine>{t('activity.loading')}</StatusLine>}
      {activity.status === 'error' && (
        <LoadFailed message={t('activity.loadFailed')} retryLabel={t('activity.retry')} onRetry={history.retryActivity} />
      )}
      {activity.status === 'forbidden' && <p role="alert" className="py-3 text-sm text-destructive-text">{t('errors.forbidden')}</p>}
      {activity.status === 'ready' && activity.entries.length === 0 && (
        <p className="py-3 text-sm text-muted-foreground">{t(activity.actor ? 'activity.emptyFiltered' : 'activity.empty')}</p>
      )}

      {activity.status === 'ready' && groups.map((group) => (
        <section key={group.key} aria-labelledby={`activity-day-${group.key}`}>
          <h3
            id={`activity-day-${group.key}`}
            className="sticky top-0 z-[5] -mx-4 bg-background/95 px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur-sm"
          >
            {group.heading}
          </h3>
          <ol aria-busy={activity.loadingMore || undefined} className="divide-y">
            {group.entries.map((entry) => (
              <ActivityEntryItem
                key={entry.id}
                entry={entry}
                t={t}
                locale={locale}
                now={now}
                currentUserId={currentUserId}
                describe={describe}
                onShowTarget={onShowTarget}
              />
            ))}
          </ol>
        </section>
      ))}

      {activity.status === 'ready' && activity.entries.length > 0 && (
        <div className="pt-2">
          <div ref={sentinelRef} aria-hidden="true" />
          {activity.loadingMore && <StatusLine>{t('activity.loadingMore')}</StatusLine>}
          {activity.hasMore && !activity.loadingMore && (
            <Button type="button" variant="outline" size="sm" className={cn('w-full')} onClick={() => void history.loadMoreActivity()}>
              {t('activity.loadMore')}
            </Button>
          )}
          {!activity.hasMore && (
            <p className="py-2 text-xs text-muted-foreground">
              {activity.since
                ? t('activity.end', { date: new Date(activity.since).toLocaleDateString(locale, { dateStyle: 'long' }) })
                : t('activity.endUnknown')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
