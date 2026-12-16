/**
 * DayStrip — Day selection of a multi-day plan on mobile: a tab strip inside the
 * header card, with the menu on the active day. Only shown once a plan has at
 * least two days. A read-only plan only switches days. At the day limit the
 * "+" stays tappable and says why in a toast (touch has no tooltips).
 * Used by: WorkshopPlanner
 */
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/primitives/button';
import { useDayTabs } from '@/hooks/useDayTabs';
import { formatShortDate } from '@/lib/workshop-days';
import { MAX_DAYS } from '@/types/workshop';
import { cn } from '@/lib/utils';
import { useShortcutLabels } from '@/hooks/useShortcutLabels';
import {
  DayButton,
  DayOptionsMenu,
  DayRenameInput,
  DeleteDayDialog,
  type DayTabsProps,
} from '@/modules/planner/DayTabParts';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';

export const DayStrip = (props: DayTabsProps) => {
  const { days, activeDayId, liveDayId, dateLocale, onAdd, onDuplicate, onRemove, onMove } = props;
  const { t } = useTranslation('common');
  const { withHint, hintAttrs } = useShortcutLabels();
  const tabs = useDayTabs(props);
  const readOnly = usePlannerReadOnly();
  const canAdd = days.length < MAX_DAYS;

  return (
    <div className="order-first flex items-end gap-1 border-b bg-muted/40 px-2 pt-1.5 print:hidden">
      {/* The scroller reaches over the border by 1px without clipping, so the
          active tab can replace that border and join the title row. */}
      <div
        role="group"
        aria-label={t('days.tabsLabel')}
        className="-mb-px flex min-w-0 items-end gap-1 overflow-x-auto pb-px [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {days.map((day, index) => {
          const isActive = day.id === activeDayId;
          const isRenaming = tabs.renamingId === day.id;
          const date = formatShortDate(day.date, dateLocale);

          return (
            <div
              key={day.id}
              className={cn(
                'flex shrink-0 items-center overflow-hidden rounded-t-lg border border-b-0 text-sm transition-colors',
                isActive ? '-mb-px border-border bg-card text-foreground' : 'border-transparent text-muted-foreground',
              )}
            >
              {isRenaming ? (
                <DayRenameInput
                  value={tabs.renameValue}
                  placeholder={t('days.label', { index: index + 1 })}
                  onChange={tabs.setRenameValue}
                  onCommit={tabs.commitRename}
                  onCancel={tabs.cancelRename}
                  className="mx-1 my-1 h-7 w-36 px-2 py-0 font-medium"
                />
              ) : (
                <DayButton
                  ref={tabs.registerDayButton(day.id)}
                  days={days}
                  index={index}
                  isActive={isActive}
                  isLive={day.id === liveDayId}
                  dateLocale={dateLocale}
                  onClick={() => (readOnly ? props.onSelect(day.id) : tabs.handleDayClick(day))}
                  onKeyDown={(event) => tabs.handleDayKeyDown(event, index)}
                  className={cn(
                    'rounded-t-lg py-1.5 pl-3',
                    isActive && 'hover:bg-transparent active:bg-transparent',
                    // The active day's menu follows right after its name.
                    isActive && !readOnly ? 'pr-1' : 'pr-3',
                  )}
                >
                  {date && <span className="hidden text-xs text-muted-foreground sm:inline">{date}</span>}
                </DayButton>
              )}
              {isActive && !isRenaming && !readOnly && (
                <DayOptionsMenu
                  days={days}
                  index={index}
                  triggerClassName="mr-1"
                  onRename={tabs.startRename}
                  onDuplicate={onDuplicate}
                  onMove={onMove}
                  onDelete={tabs.requestRemove}
                />
              )}
            </div>
          );
        })}
      </div>
      {!readOnly && (
        <Button
          variant="ghost"
          size="icon"
          aria-disabled={canAdd ? undefined : true}
          onClick={() => (canAdd ? onAdd() : toast.error(t('days.maxReached', { count: MAX_DAYS })))}
          className="mb-0 h-7 w-7 shrink-0 text-muted-foreground aria-disabled:opacity-50"
          title={canAdd ? withHint(t('days.add'), 'addDay') : t('days.maxReached', { count: MAX_DAYS })}
          aria-label={t('days.add')}
          {...hintAttrs('addDay')}
        >
          <Plus className="h-4 w-4" />
        </Button>
      )}
      <DeleteDayDialog days={days} day={tabs.confirmDay} onClose={tabs.closeDeleteDialog} onConfirm={onRemove} />
    </div>
  );
};
