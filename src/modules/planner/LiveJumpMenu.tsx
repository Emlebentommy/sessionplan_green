/**
 * LiveJumpMenu — "Springen zu …": every step of the live day, to continue at one now.
 *
 * The keyboard and touch way to jump (the cards' buttons need a hover on
 * desktop). Steps are listed in order under their group's title, with their
 * projected start; the running one is marked, finished ones are dimmed.
 * Used by: PlayModeBar
 */
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { useLocale } from '@/contexts/LocaleContext';
import { formatClockTime } from '@/lib/liveFormat';
import { describeStep, type LiveSchedule, type LiveStep } from '@/lib/liveSchedule';
import { cn } from '@/lib/utils';

interface LiveJumpMenuProps {
  schedule: LiveSchedule;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onJump: (stepId: string) => void;
  /** The button that opens the menu. */
  children: ReactNode;
}

const groupKey = (step: LiveStep) => step.containers.map((container) => container.id).join('/');

export const LiveJumpMenu = ({ schedule, open, onOpenChange, onJump, children }: LiveJumpMenuProps) => {
  const { t } = useTranslation('live');
  const { dateLocale } = useLocale();
  const untitled = t('untitled');

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[min(70vh,32rem)] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto">
        <DropdownMenuLabel>{t('jump.title')}</DropdownMenuLabel>
        {schedule.steps.map((entry, index) => {
          const { step } = entry;
          const key = groupKey(step);
          const startsGroup = key !== '' && (index === 0 || groupKey(schedule.steps[index - 1].step) !== key);
          const endsGroup = key === '' && index > 0 && groupKey(schedule.steps[index - 1].step) !== '';
          const isCurrent = entry.state === 'current';
          const name = step.kind === 'breakout'
            ? describeStep({ ...step, containers: [] }, untitled)
            : step.title.trim() || untitled;
          return (
            <Fragment key={step.id}>
              {(startsGroup || endsGroup) && <DropdownMenuSeparator />}
              {startsGroup && (
                <DropdownMenuLabel className="pb-0 text-xs font-semibold text-muted-foreground">
                  {step.containers.map((container) => container.title.trim() || untitled).join(' → ')}
                </DropdownMenuLabel>
              )}
              <DropdownMenuItem
                data-live-jump-step={step.id}
                aria-current={isCurrent ? 'step' : undefined}
                onSelect={() => onJump(step.id)}
                className={cn('gap-3', key !== '' && 'pl-4', entry.state === 'past' && 'text-muted-foreground')}
              >
                <span className="w-11 shrink-0 text-xs tabular-nums text-muted-foreground">
                  {formatClockTime(entry.startMs, dateLocale)}
                </span>
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {isCurrent && (
                  <span className="shrink-0 rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">
                    {t('jump.running')}
                  </span>
                )}
              </DropdownMenuItem>
            </Fragment>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
