/**
 * usePanelViews — the detail view open in each tool panel (a form that
 * replaces the panel's list: „Person bearbeiten“, „Neues Feld“ …).
 *
 * Kept per panel in PlannerTools, so an open view survives switching tools,
 * closing the panel and a change of placement (side card ↔ dock ↔ setup
 * dialog). Closing a view moves the focus back into the list: to the row it
 * was opened from, to a new row, or to a neighbour of a deleted one.
 */
import { useCallback, useState } from 'react';
import type { ToolId } from './toolsLayout';

export type PanelViewId =
  | 'category-new'
  | 'category-edit'
  | 'field-new'
  | 'field-edit'
  | 'notes'
  | 'person-new'
  | 'person-edit'
  | 'team-new'
  | 'team-edit'
  | 'merge';

export interface PanelViewState {
  view: PanelViewId;
  /** The category, field, person or team the view edits. */
  entityId?: string;
  /** „Neue Person“: the team chosen to begin with (team „…“ › Person hinzufügen …). */
  teamId?: string;
  /** „Neue Person“: the name to begin with (search without hits). */
  name?: string;
  /** Selector of the control that opened the view (focus goes back there). */
  origin?: string;
}

type Views = Record<ToolId, PanelViewState | null>;

const NO_VIEWS: Views = { add: null, people: null, setup: null };

/** Selector of a list row by its data attribute (`data-person-id="…"`). */
export const rowSelector = (attribute: string, id: string): string =>
  `[${attribute}="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id}"] [data-tool-row]`;

/** Focuses the first element that matches one of the selectors, inside the panel `tool` (after the next render). */
export const focusInPanel = (tool: ToolId, selectors: readonly (string | null | undefined)[]): void => {
  window.requestAnimationFrame(() => {
    const panel = document.getElementById(`tool-panel-${tool}`);
    if (!panel) return;
    for (const selector of selectors) {
      if (!selector) continue;
      const element = panel.querySelector<HTMLElement>(selector);
      if (element && !element.closest('[hidden]')) {
        element.focus();
        return;
      }
    }
  });
};

export interface PanelViews {
  views: Views;
  /** Opens a detail view in `tool`'s panel; its h2 gets the focus. */
  openView: (tool: ToolId, state: PanelViewState) => void;
  /** Back to the list; the focus goes to the first matching selector (default: where it was opened). */
  closeView: (tool: ToolId, focus?: readonly (string | null | undefined)[]) => void;
  /** All views back to their lists (edit rights lost). */
  reset: () => void;
}

export const usePanelViews = (): PanelViews => {
  const [views, setViews] = useState<Views>(NO_VIEWS);

  const openView = useCallback((tool: ToolId, state: PanelViewState) => {
    setViews((current) => ({ ...current, [tool]: state }));
  }, []);

  const closeView = useCallback((tool: ToolId, focus?: readonly (string | null | undefined)[]) => {
    let origin: string | undefined;
    setViews((current) => {
      origin = current[tool]?.origin;
      return current[tool] ? { ...current, [tool]: null } : current;
    });
    focusInPanel(tool, focus ?? [origin]);
  }, []);

  const reset = useCallback(() => setViews(NO_VIEWS), []);

  return { views, openView, closeView, reset };
};
