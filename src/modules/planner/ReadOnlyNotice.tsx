/**
 * ReadOnlyNotice — The collapsible note of a read-only view: the info banner
 * with its X, in a wrapper that folds away (height and opacity, instant with
 * reduced motion) when `useReadOnlyNotice` collapses it. Render it outside any
 * sticky chrome, so it scrolls away with the page.
 *
 * Usage (planner and Ablauf-Link view alike):
 *   const notice = useReadOnlyNotice({ storageKey, chromeRef });
 *   <ReadOnlyBadge notice={content} pulse={notice.justCollapsed} />   // in the header
 *   <ReadOnlyNotice notice={notice} content={content} />              // below the header
 *
 * Used by: WorkshopPlanner (and the Ablauf-Link view)
 */
import { cn } from '@/lib/utils';
import type { ReadOnlyNoticeState } from '@/hooks/useReadOnlyNotice';
import { ReadOnlyViewBanner } from '@/modules/planner/SessionBanners';
import type { ReadOnlyNoticeContent } from '@/modules/planner/readOnlyNotice';

interface ReadOnlyNoticeProps {
  /** State from useReadOnlyNotice. */
  notice: ReadOnlyNoticeState;
  /** Title, hint and action; the same descriptor the badge's popover gets. */
  content: ReadOnlyNoticeContent;
  /** Accessible name of the X; default „Hinweis ausblenden“. */
  dismissLabel?: string;
  className?: string;
}

export const ReadOnlyNotice = ({ notice, content, dismissLabel, className }: ReadOnlyNoticeProps) => {
  if (!notice.rendered) return null;
  return (
    <div
      ref={notice.ref}
      data-readonly-notice=""
      // While it folds away it is no longer part of the page for assistive technology.
      aria-hidden={notice.expanded ? undefined : true}
      onTransitionEnd={notice.onTransitionEnd}
      style={{ gridTemplateRows: notice.expanded ? '1fr' : '0fr' }}
      className={cn(
        'grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none print:hidden',
        notice.expanded ? 'opacity-100' : 'opacity-0',
        className,
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <ReadOnlyViewBanner
          title={content.title}
          hint={content.hint}
          action={content.action}
          onDismiss={notice.dismiss}
          dismissLabel={dismissLabel}
        />
      </div>
    </div>
  );
};
