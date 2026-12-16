/**
 * AgendaView — The Ablauf-Link (`/a/:token`): a compact, read-only agenda for the audience.
 *
 * Shows only what the link carries (api/_lib/agenda.php): a flat,
 * chronological list of the blocks with start time, title, duration and
 * category. Blocks of a breakout run side by side with the same time and
 * their room; a small day heading appears only when the session has more
 * than one day. No groups, people, notes, material or fields, and no
 * export or copy: the print button prints the list.
 *
 * Follows the session like the public link (useAgendaSession polls) and its
 * Live Mode (useLiveDay with the same schedule as the planner): the running
 * block(s) say „Jetzt“, the time left sits prominently at the top, and the
 * list scrolls once to the running block (instantly with reduced motion).
 * Made for phones first (390 px).
 * Used by: AgendaSessionPage
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { MapPin, Printer } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { DynamicLinkErrorPage } from '@/components/sections/DynamicLinkErrorPage';
import { useLiveDay, type PlayModeState } from '@/hooks/useLiveDay';
import { usePageTitle } from '@/hooks/usePageTitle';
import { useReadOnlyNotice } from '@/hooks/useReadOnlyNotice';
import { formatClockTime } from '@/lib/liveFormat';
import type { LiveChannel } from '@/lib/liveSync';
import type { PlayState } from '@/lib/liveSchedule';
import { tokenNoticeKey } from '@/lib/readOnlyNoticeStore';
import { cn } from '@/lib/utils';
import { getDayLabel, getDays, formatShortDate } from '@/lib/workshop-days';
import type { AgendaSource } from '@/lib/workshopServer';
import { formatDuration } from '@/lib/workshopStorage';
import { getBlockTypeName, getWorkshopTitle } from '@/lib/workshopUtils';
import { LiveCountdown } from '@/modules/planner/LiveCountdown';
import { LiveTabTitle } from '@/modules/planner/LiveTabTitle';
import { PlannerLoadingScreen } from '@/modules/planner/PlannerLoadingScreen';
import { ReadOnlyBadge } from '@/modules/planner/ReadOnlyBadge';
import { ReadOnlyNotice } from '@/modules/planner/ReadOnlyNotice';
import type { ReadOnlyNoticeContent } from '@/modules/planner/readOnlyNotice';
import { LinkRevokedBanner } from '@/modules/planner/SessionBanners';
import type { WorkshopData } from '@/types/workshop';
import { agendaRows, buildAgenda, type AgendaDay, type AgendaRow } from './agendaModel';
import { useAgendaSession } from './useAgendaSession';

const prefersReducedMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const rowSelector = (id: string) => {
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&');
  return `[data-agenda-row="${escaped}"]`;
};

/** Long date of the session ("Montag, 1. März 2027"); null without a valid date. */
const formatLongDate = (date: string | null, locale: string): string | null => {
  if (!date) return null;
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
};

interface AgendaViewProps {
  token: string;
}

export const AgendaView = ({ token }: AgendaViewProps) => {
  const { t } = useTranslation('common');
  const agenda = useAgendaSession(token);
  usePageTitle(
    agenda.status === 'loading'
      ? null
      : agenda.error
        ? t(`errors.link.${agenda.error}.title`)
        : getWorkshopTitle(agenda.title, t) || t('planner.titlePlaceholder'),
  );

  if (agenda.status === 'loading') return <PlannerLoadingScreen />;
  if (agenda.status === 'error' || !agenda.plan) {
    return <DynamicLinkErrorPage kind={agenda.error ?? 'server'} onRetry={agenda.retry} />;
  }
  return (
    <AgendaContent
      token={token}
      plan={agenda.plan}
      title={getWorkshopTitle(agenda.title, t) || t('planner.titlePlaceholder')}
      liveChannel={agenda.liveChannel}
      revoked={agenda.revoked}
    />
  );
};

interface AgendaContentProps {
  token: string;
  plan: WorkshopData;
  title: string;
  liveChannel: LiveChannel;
  revoked: boolean;
}

const AgendaContent = ({ token, plan, title, liveChannel, revoked }: AgendaContentProps) => {
  const { t, i18n } = useTranslation('common');
  const locale = i18n.language;
  const [source] = useState<AgendaSource>(() => ({ kind: 'agenda', token }));
  const days = useMemo(() => buildAgenda(plan), [plan]);
  const rows = useMemo(() => agendaRows(days), [days]);
  const rowsById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const multiDay = days.length > 1;
  const hasClock = rows.some((row) => row.clock !== null);

  // Live Mode exactly as the planner computes it, following the shared run (or the scheduled window).
  const { playMode } = useLiveDay(plan, days[0].id, { soundsEnabled: false, source, canEdit: false, liveChannel });
  const live = playMode.isActive && !!playMode.schedule && !playMode.schedule.ended;
  const states = live ? playMode.blockPlayStates : null;
  const currentIds = useMemo(
    () => (states ? rows.filter((row) => states.get(row.id) === 'current').map((row) => row.id) : []),
    [rows, states],
  );

  // Once: bring the running block into view.
  const scrolledRef = useRef(false);
  const firstCurrentId = currentIds[0] ?? null;
  useEffect(() => {
    if (scrolledRef.current || !firstCurrentId) return;
    scrolledRef.current = true;
    document.querySelector<HTMLElement>(rowSelector(firstCurrentId))?.scrollIntoView?.({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [firstCurrentId]);

  const stripRef = useRef<HTMLDivElement | null>(null);
  const [noticeKey] = useState(() => tokenNoticeKey('a', token));
  const notice = useReadOnlyNotice({ storageKey: revoked ? null : noticeKey, chromeRef: stripRef });
  const noticeContent: ReadOnlyNoticeContent = { title: t('agenda.noticeTitle'), hint: t('agenda.noticeHint') };

  const longDate = formatLongDate(days[0].date, locale);
  // Each part stays in one piece on narrow screens („2 Tage“ never splits).
  const subtitleParts = [longDate, multiDay ? t('agenda.dayCount', { count: days.length }) : null].filter((part): part is string => !!part);

  return (
    <div className="min-h-dvh bg-background text-foreground print:bg-white">
      {live && <LiveTabTitle playMode={playMode} title={title} />}
      <header className="mx-auto flex max-w-2xl items-start gap-2 px-4 pb-2 pt-4">
        <div className="min-w-0 flex-1">
          {/* Long German compounds break with a hyphen, not anywhere (the page is lang="de"). */}
          <h1 className="hyphens-auto break-words text-xl font-semibold leading-tight">{title}</h1>
          {subtitleParts.length > 0 && (
            <p className="mt-0.5 text-sm text-muted-foreground">
              {subtitleParts.map((part, index) => (
                <span key={part} className="whitespace-nowrap">
                  {index > 0 && ' · '}
                  {part}
                </span>
              ))}
            </p>
          )}
        </div>
        {/* Paper shows only title, date and the list. */}
        <div className="flex shrink-0 items-center gap-1 print:hidden">
          <ReadOnlyBadge label={t('agenda.badge')} notice={noticeContent} pulse={notice.justCollapsed} />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => window.print()}
            aria-label={t('agenda.print')}
            title={t('agenda.print')}
          >
            <Printer className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      </header>

      {revoked && (
        <div className="mx-auto max-w-2xl">
          <LinkRevokedBanner />
        </div>
      )}

      {live && <LiveStrip stripRef={stripRef} playMode={playMode} rowsById={rowsById} currentIds={currentIds} locale={locale} />}

      {/* Below the sticky Live strip, as in the planner: it is read (and collapses) in the open page. */}
      <div className="mx-auto max-w-2xl">
        <ReadOnlyNotice notice={notice} content={noticeContent} />
      </div>

      <main className="mx-auto max-w-2xl px-4 pb-12 pt-2">
        {rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{t('agenda.empty')}</p>
        ) : (
          days.map((day, index) => (
            <AgendaDaySection
              key={day.id}
              day={day}
              heading={multiDay ? dayHeading(plan, day, index, t, locale) : null}
              states={states}
              playMode={playMode}
              showClock={hasClock}
              locale={locale}
            />
          ))
        )}
      </main>
    </div>
  );
};

type Translate = ReturnType<typeof useTranslation>['t'];

const dayHeading = (plan: WorkshopData, day: AgendaDay, index: number, t: Translate, locale: string): string => {
  const label = getDayLabel(getDays(plan), day.id, t) || t('days.label', { index: index + 1 });
  const date = formatShortDate(day.date, locale);
  return date ? `${label} · ${date}` : label;
};

interface AgendaDaySectionProps {
  day: AgendaDay;
  /** Day title and date; null for a single-day session. */
  heading: string | null;
  states: Map<string, PlayState> | null;
  playMode: PlayModeState;
  showClock: boolean;
  locale: string;
}

const AgendaDaySection = ({ day, heading, states, playMode, showClock, locale }: AgendaDaySectionProps) => {
  const { t } = useTranslation('common');
  if (day.entries.length === 0 && !heading) return null;
  const headingId = `agenda-day-${day.id}`;
  const rowProps = { states, playMode, showClock, locale };
  return (
    <section aria-labelledby={heading ? headingId : undefined} aria-label={heading ? undefined : t('agenda.listLabel')}>
      {heading && (
        <h2 id={headingId} className="mb-1 mt-6 text-sm font-semibold text-muted-foreground first:mt-2 print:mt-4">
          {heading}
        </h2>
      )}
      {day.entries.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">{t('agenda.emptyDay')}</p>
      ) : (
        <ol className="divide-y divide-border">
          {day.entries.map((entry) =>
            entry.kind === 'row' ? (
              <AgendaRowItem key={entry.row.id} row={entry.row} {...rowProps} />
            ) : (
              <li key={entry.id} className="py-1.5 break-inside-avoid">
                <p className="pt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t('agenda.parallel', { count: new Set(entry.rows.map((row) => row.room?.index)).size })}
                </p>
                <ol className="ml-1 border-l-2 border-border pl-3">
                  {entry.rows.map((row) => (
                    <AgendaRowItem key={row.id} row={row} {...rowProps} nested />
                  ))}
                </ol>
              </li>
            ),
          )}
        </ol>
      )}
    </section>
  );
};

interface AgendaRowItemProps {
  row: AgendaRow;
  states: Map<string, PlayState> | null;
  playMode: PlayModeState;
  showClock: boolean;
  locale: string;
  nested?: boolean;
}

const AgendaRowItem = ({ row, states, playMode, showClock, locale, nested = false }: AgendaRowItemProps) => {
  const { t } = useTranslation('common');
  const state = states?.get(row.id) ?? null;
  const current = state === 'current';
  const projected = state === 'future' ? playMode.itemInfo.get(row.id)?.projectedStartMs ?? null : null;
  const roomLabel = row.room ? row.room.name ?? `${t('block.room')} ${row.room.index + 1}` : null;

  return (
    <li
      data-agenda-row={row.id}
      data-state={state ?? undefined}
      aria-current={current ? 'step' : undefined}
      className={cn(
        'flex scroll-mt-28 items-start gap-3 break-inside-avoid',
        nested ? 'py-2' : 'py-3',
        current && '-mx-2 rounded-lg bg-primary/10 px-2 ring-1 ring-primary/30 print:mx-0 print:bg-transparent print:px-0 print:ring-0',
        state === 'past' && 'text-muted-foreground',
      )}
    >
      {showClock && (
        <div className="w-12 shrink-0 pt-px text-sm font-semibold tabular-nums">
          {row.clock}
          {projected !== null && (
            <span className="block text-[11px] font-normal text-muted-foreground print:hidden">
              {t('agenda.expected', { time: formatClockTime(projected, locale) })}
            </span>
          )}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="break-words font-medium leading-snug">{row.title.trim() || t('agenda.untitled')}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>{formatDuration(row.duration, t)}</span>
          {row.blockType && (
            <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border px-2 py-0.5">
              <span
                className="size-2.5 shrink-0 rounded-full [print-color-adjust:exact]"
                style={{ backgroundColor: row.blockType.color }}
                aria-hidden
              />
              <span className="truncate">{getBlockTypeName(row.blockType, t)}</span>
            </span>
          )}
          {roomLabel && (
            <span className="inline-flex items-center gap-1">
              <MapPin className="size-3 shrink-0" aria-hidden />
              {roomLabel}
            </span>
          )}
        </div>
      </div>
      {current && (
        <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground print:hidden">
          {t('agenda.now')}
        </span>
      )}
    </li>
  );
};

interface LiveStripProps {
  stripRef: RefObject<HTMLDivElement | null>;
  playMode: PlayModeState;
  rowsById: Map<string, AgendaRow>;
  currentIds: string[];
  locale: string;
}

/** The time left of the running block(s), sticky at the top while Live Mode runs. */
const LiveStrip = ({ stripRef, playMode, rowsById, currentIds, locale }: LiveStripProps) => {
  const { t } = useTranslation('common');
  const { schedule, skewMs } = playMode;
  if (!schedule) return null;

  const describe = (ids: string[]) =>
    ids
      .map((id) => rowsById.get(id))
      .filter((row): row is AgendaRow => !!row)
      .map((row) => {
        const name = row.title.trim() || t('agenda.untitled');
        const room = row.room ? row.room.name ?? `${t('block.room')} ${row.room.index + 1}` : null;
        return room ? `${name} (${room})` : name;
      })
      .join(' · ');
  // The ids a step stands for: its own, or the blocks a breakout starts with in its rooms.
  const idsOfStep = (index: number | null): string[] => {
    if (index === null) return [];
    const { step } = schedule.steps[index];
    return step.lanes && step.lanes.length > 0 ? step.lanes.filter((lane) => lane.offsetMin === 0).map((lane) => lane.id) : [step.id];
  };

  const running = currentIds.length > 0;
  const headline = running ? describe(currentIds) : describe(idsOfStep(schedule.upcoming));
  const nextIndex = running ? schedule.upcoming : null;
  const next = nextIndex !== null ? describe(idsOfStep(nextIndex)) : '';
  const nextAt = nextIndex !== null ? formatClockTime(schedule.steps[nextIndex].startMs, locale) : null;

  return (
    <div
      ref={stripRef}
      data-agenda-live=""
      className="sticky top-0 z-20 border-y border-border bg-background/95 backdrop-blur print:hidden"
    >
      <div className="mx-auto flex max-w-2xl items-center gap-4 px-4 py-2">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-primary-text">
            {t(running ? 'agenda.now' : 'agenda.upNext')}
          </p>
          <p className="line-clamp-2 break-words font-semibold leading-snug">{headline || t('agenda.untitled')}</p>
          {next && (
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              {t('agenda.next', { title: next, time: nextAt })}
            </p>
          )}
        </div>
        <LiveCountdown schedule={schedule} skewMs={skewMs} className="w-28 shrink-0 items-end text-right" />
      </div>
    </div>
  );
};
