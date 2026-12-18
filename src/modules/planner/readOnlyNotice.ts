/**
 * readOnlyNotice — What a read-only view says about itself. One descriptor
 * feeds both places that show it: the collapsible notice (`ReadOnlyNotice`)
 * and the (i) popover of the "Nur lesen" badge (`ReadOnlyBadge`), so nothing
 * is lost once the notice has collapsed.
 *
 * Used by: WorkshopPlanner, HeaderActionButtons (and the Ablauf-Link view)
 */
import type { ReactNode } from 'react';

export interface ReadOnlyNoticeContent {
  /** Emphasised lead-in, e.g. „Öffentliche Ansicht.“ */
  title: string;
  /** The explanation after it. */
  hint: string;
  /** The view's way on, e.g. „Als Kopie speichern“ or the login; absent when there is none. */
  action?: ReactNode;
}
