/**
 * ReadOnlyBadge — The "Nur lesen" badge of a read-only view, with an (i) that
 * opens a popover: on tap, click, Enter and Space; Escape or a tap outside
 * closes it and the focus returns to the badge. The popover carries the same
 * text and action as the view's notice (`readOnlyNotice`), so both stay
 * reachable after the notice has collapsed. Without a notice (e.g. an alert
 * banner explains the situation instead) it shows a general sentence.
 *
 * Used by: HeaderActionButtons (and the Ablauf-Link view)
 */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { badgeVariants } from '@/components/primitives/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/primitives/popover';
import { cn } from '@/lib/utils';
import type { ReadOnlyNoticeContent } from '@/modules/planner/readOnlyNotice';

export interface ReadOnlyBadgeProps {
  /** The view's notice: title, hint and action. Absent or null: the general `description`. */
  notice?: ReadOnlyNoticeContent | null;
  /** Badge text; default „Nur lesen“. */
  label?: string;
  /** Text without a notice; default „Du kannst diesen Plan ansehen, aber nicht bearbeiten.“ */
  description?: string;
  /** Draws attention to the (i) for a moment, e.g. right after the notice collapsed by itself. */
  pulse?: boolean;
  className?: string;
}

export const ReadOnlyBadge = ({ notice, label, description, pulse = false, className }: ReadOnlyBadgeProps) => {
  const { t } = useTranslation('common');
  const titleId = useId();
  const badgeLabel = label ?? t('planner.readOnlyChip');

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="plain"
          size="none"
          data-readonly-info=""
          // Starts with the visible text (label in name).
          aria-label={t('planner.readOnlyView.infoTrigger', { label: badgeLabel })}
          className={cn(
            'group self-center shrink-0 rounded-full px-1 hover:bg-transparent active:bg-transparent print:hidden',
            className,
          )}
        >
          <span
            className={cn(
              badgeVariants({ variant: 'secondary' }),
              'gap-1 whitespace-nowrap font-normal text-muted-foreground transition-colors group-hover:bg-accent group-hover:text-foreground group-data-[state=open]:bg-accent group-data-[state=open]:text-foreground md:-translate-y-0.5',
            )}
          >
            {badgeLabel}
            <Info className={cn('h-3.5 w-3.5', pulse && 'motion-safe:animate-pulse')} aria-hidden />
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 max-w-[calc(100vw-1.5rem)] text-sm"
        aria-labelledby={notice ? titleId : undefined}
        aria-label={notice ? undefined : badgeLabel}
      >
        {notice ? (
          <p>
            <span id={titleId} className="font-medium text-primary-text">{notice.title}</span>
            {' '}
            {notice.hint}
          </p>
        ) : (
          <p>{description ?? t('planner.readOnlyChipDescription')}</p>
        )}
        {notice?.action && <div className="mt-3 flex flex-wrap items-center gap-2">{notice.action}</div>}
      </PopoverContent>
    </Popover>
  );
};
