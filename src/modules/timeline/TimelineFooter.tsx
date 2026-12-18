import { useTranslation } from 'react-i18next';
import { calculateEffectiveDuration, calculateEndTime } from '@/lib/workshopUtils';
import type { WorkshopItem } from '@/types/workshop';
import { useIsLg } from '@/hooks/use-lg';
import { DropZone } from './DropZone';
import { GapIndicator } from './atoms/GapIndicator';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';

interface TimelineFooterProps {
  items: WorkshopItem[];
  startTime: string | null;
  targetDuration?: number;
  durationLocked?: boolean;
}

/**
 * End of the timeline: bottom drop zone, end time and target difference. An
 * empty day points to „Hinzufügen“ (left from lg, in the bottom bar below):
 * adding at the end lives there and in the keys N, G, B and Enter.
 */
export const TimelineFooter = ({
  items,
  startTime,
  targetDuration,
  durationLocked,
}: TimelineFooterProps) => {
  const { t } = useTranslation('common');
  const readOnly = usePlannerReadOnly();
  const isLg = useIsLg();
  const endTime = calculateEndTime(startTime, items);

  return (
    <>
      <div className="timeline-column px-0 md:px-6">
        {items.length === 0 && (
          <p className="mt-12 rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground sm:ml-24">
            {t(readOnly ? 'days.emptyDayReadOnly' : isLg ? 'days.emptyDay' : 'days.emptyDayNarrow')}
          </p>
        )}
        <DropZone id="drop-zone-bottom" position="bottom" />

        <div className="flex gap-4 mt-1">
          {endTime ? (
            <div className="hidden sm:flex flex-col items-end w-20 shrink-0 pt-1 print:flex">
              <span className="time-badge font-medium text-primary-text">
                {endTime}
              </span>
            </div>
          ) : (
            <div className="hidden sm:block w-20 shrink-0 print:block" />
          )}
          <div className="flex-1 mb-4">
            {endTime && (
              <span className="time-badge font-medium text-primary-text sm:hidden mb-2 block print:hidden">
                {endTime}
              </span>
            )}
            {durationLocked && !!targetDuration && (
              <GapIndicator minutes={targetDuration - calculateEffectiveDuration(items, startTime)} size="md" />
            )}
          </div>
        </div>
      </div>

    </>
  );
};
