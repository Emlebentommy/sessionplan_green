/**
 * useToolsState — which tool panel of the planner is open, and everything
 * that opens or closes it (SIDEBAR_SPEC §5).
 *
 * - One panel at a time: a tool button opens its panel, closes it when it is
 *   the open one, switches otherwise. On ≥ lg the last explicitly opened or
 *   closed panel is remembered on the device (`plannerPanel`) and restored;
 *   docks and the setup dialog (< lg) are never remembered or restored.
 * - A stored session that loads without any item opens „Hinzufügen“ (≥ md;
 *   on tablets the start-plan flow of a new session wins), without writing
 *   the preference.
 * - Live: the panel closes and the bar hides; afterwards the desktop panel
 *   comes back. Losing edit rights closes everything.
 * - Crossing lg: a desktop „Einrichten“ closes (its view stays), everything
 *   else keeps its tool in the new placement.
 * - H/M/S (`shortcut`): closed → open and focus inside; open with the focus
 *   elsewhere → focus inside; open with the focus inside → close and return
 *   the focus to where it was before opening.
 * Focus moves after the render (DOM queries on `[data-planner-tool]` and
 * `#tool-panel-{id}`).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getPlannerPanel, setPlannerPanel } from '@/lib/workshopLocalStorage';
import { isToolId, placementOf, type DockSize, type ToolId, type ToolPlacement } from './toolsLayout';

export interface UseToolsStateArgs {
  /** Editors of a loaded plan: the tool bar exists. */
  available: boolean;
  /** This person's Live view is shown: the bar hides and the panel closes (it comes back afterwards). */
  liveActive: boolean;
  isLg: boolean;
  /** At least 768 px wide (tablet). */
  isMd: boolean;
  /** The loaded stored session has no items at all (read once, when the plan becomes available). */
  emptySession: boolean;
  /** A new session's start-plan flow (first block, title focused) runs: on tablets it wins over the dock. */
  startPlan: boolean;
}

type FocusRequest =
  | { kind: 'first'; tool: ToolId }
  | { kind: 'tool'; tool: ToolId }
  | { kind: 'element'; element: HTMLElement | null }
  | { kind: 'section'; tool: ToolId; section: string }
  | { kind: 'readOnly' }
  | { kind: 'live' };

export interface OpenOptions {
  /** Keyboard: the focus goes to the panel's first control. */
  focusInside?: boolean;
  /** Not written to the device preference (defaults, restores). */
  remember?: boolean;
}

export interface ToolsState {
  active: ToolId | null;
  /** The tool bar is shown (editors, not in Live). */
  visible: boolean;
  /** Where the open tool shows (null: none is open). */
  placement: ToolPlacement | null;
  dockSize: DockSize;
  toggleDockSize: () => void;
  /** Tool button: opens, switches, or closes the open one (focus stays on the button). */
  toggle: (tool: ToolId, options?: { keyboard?: boolean }) => void;
  open: (tool: ToolId, options?: OpenOptions) => void;
  /** ✕, Esc: closes; `focusTool` moves the focus to the tool's button. */
  close: (options?: { focusTool?: boolean }) => void;
  /** H / M / S. */
  shortcut: (tool: ToolId) => void;
  /** „Kategorien bearbeiten“: opens Session einrichten at a section (< lg: the dialog). */
  openSetupAt: (section: string) => void;
  /** The tool's button (for focus returns). */
  toolButton: (tool: ToolId) => HTMLElement | null;
}

const toolButtonOf = (tool: ToolId): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-planner-tool="${tool}"]`);

const panelOf = (tool: ToolId): HTMLElement | null => document.getElementById(`tool-panel-${tool}`);

const isInsideTools = (element: Element | null): boolean =>
  !!element?.closest('[data-planner-tools], [data-setup-dialog]');

/** The panel's first control: its search field, else its first row's tab stop, else anything focusable. */
export const firstControlOf = (tool: ToolId): HTMLElement | null => {
  const panel = panelOf(tool) ?? document.querySelector<HTMLElement>(`[data-setup-dialog] #tool-panel-${tool}`);
  if (!panel) return null;
  return panel.querySelector<HTMLElement>('input[type="search"]')
    ?? panel.querySelector<HTMLElement>('[data-tool-row][tabindex="0"]')
    ?? panel.querySelector<HTMLElement>('[data-tool-row]')
    ?? panel.querySelector<HTMLElement>('[data-panel-body] button, [data-panel-body] [href], [data-panel-body] input');
};

export const useToolsState = ({ available, liveActive, isLg, isMd, emptySession, startPlan }: UseToolsStateArgs): ToolsState => {
  const [active, setActive] = useState<ToolId | null>(null);
  const [dockSize, setDockSize] = useState<DockSize>('normal');
  const [focusTick, setFocusTick] = useState(0);
  const focusRequestRef = useRef<FocusRequest | null>(null);
  /** Where the focus was before a shortcut opened the panel. */
  const beforeOpenRef = useRef<HTMLElement | null>(null);
  /** The desktop panel that Live closed. */
  const suspendedRef = useRef<ToolId | null>(null);
  const initializedRef = useRef(false);
  const visible = available && !liveActive;
  const activeRef = useRef(active);
  activeRef.current = active;
  const isLgRef = useRef(isLg);
  isLgRef.current = isLg;

  const requestFocus = useCallback((request: FocusRequest) => {
    focusRequestRef.current = request;
    setFocusTick((tick) => tick + 1);
  }, []);

  const remember = useCallback((tool: ToolId | null) => {
    if (isLgRef.current) setPlannerPanel(tool);
  }, []);

  // First time the plan is available: the empty-session default, else the remembered panel (≥ lg).
  useEffect(() => {
    if (!available || initializedRef.current) return;
    initializedRef.current = true;
    if (liveActive) return;
    if (emptySession && isMd) {
      // Tablets: the start-plan flow focuses the new block's title (on-screen keyboard) – no dock then.
      if (isLg || !startPlan) setActive('add');
      return;
    }
    if (!isLg) return;
    const stored = getPlannerPanel();
    if (isToolId(stored)) setActive(stored);
    // Read once, on the plan as it arrived (before the start-plan block is added).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available]);

  // Live: close (keep a desktop panel to bring back afterwards); after Live, it comes back.
  const liveRef = useRef(liveActive);
  useEffect(() => {
    if (liveRef.current === liveActive) return;
    liveRef.current = liveActive;
    if (liveActive) {
      const current = activeRef.current;
      suspendedRef.current = current && isLgRef.current ? current : null;
      if (current) {
        if (isInsideTools(document.activeElement)) requestFocus({ kind: 'live' });
        setActive(null);
      }
    } else if (suspendedRef.current && isLgRef.current) {
      setActive(suspendedRef.current);
      suspendedRef.current = null;
    } else {
      suspendedRef.current = null;
    }
  }, [liveActive, requestFocus]);

  // Rights lost: everything closes, the focus goes to „Nur lesen“. Gained: the bar shows, nothing opens.
  const availableRef = useRef(available);
  useEffect(() => {
    if (availableRef.current === available) return;
    const lost = availableRef.current && !available;
    availableRef.current = available;
    if (!lost) return;
    suspendedRef.current = null;
    if (isInsideTools(document.activeElement)) requestFocus({ kind: 'readOnly' });
    setActive(null);
  }, [available, requestFocus]);

  // Crossing lg: a desktop „Einrichten“ closes; the focus inside goes to the tool button of the new placement.
  const lgRef = useRef(isLg);
  useEffect(() => {
    if (lgRef.current === isLg) return;
    const wasLg = lgRef.current;
    lgRef.current = isLg;
    const current = activeRef.current;
    const focusInside = isInsideTools(document.activeElement);
    if (wasLg && !isLg && current === 'setup') setActive(null);
    if (focusInside && current) requestFocus({ kind: 'tool', tool: current });
  }, [isLg, requestFocus]);

  // Move the focus once the panel rendered.
  useEffect(() => {
    const request = focusRequestRef.current;
    if (!request) return;
    focusRequestRef.current = null;
    const run = () => {
      switch (request.kind) {
        case 'first':
          (firstControlOf(request.tool) ?? toolButtonOf(request.tool))?.focus();
          return;
        case 'tool':
          toolButtonOf(request.tool)?.focus();
          return;
        case 'element':
          if (request.element?.isConnected) request.element.focus();
          return;
        case 'section': {
          const heading = document.querySelector<HTMLElement>(`#tool-panel-${request.tool} [data-panel-section="${request.section}"]`);
          heading?.scrollIntoView?.({ block: 'start' });
          heading?.focus();
          return;
        }
        case 'readOnly':
          document.querySelector<HTMLElement>('[data-read-only-badge] button, [data-read-only-badge]')?.focus();
          return;
        case 'live':
          document.querySelector<HTMLElement>('[data-play-mode-trigger]')?.focus();
          return;
        default:
          return;
      }
    };
    // Radix dialogs move the focus themselves first; a frame later the panel's DOM is in place.
    const frame = window.requestAnimationFrame(run);
    return () => window.cancelAnimationFrame(frame);
  }, [focusTick]);

  const open = useCallback((tool: ToolId, options: OpenOptions = {}) => {
    if (!availableRef.current || liveRef.current) return;
    setActive(tool);
    if (options.remember !== false) remember(tool);
    if (options.focusInside) requestFocus({ kind: 'first', tool });
  }, [remember, requestFocus]);

  const close = useCallback((options: { focusTool?: boolean } = {}) => {
    const current = activeRef.current;
    if (!current) return;
    setActive(null);
    remember(null);
    if (options.focusTool) requestFocus({ kind: 'tool', tool: current });
  }, [remember, requestFocus]);

  const toggle = useCallback((tool: ToolId, options: { keyboard?: boolean } = {}) => {
    if (activeRef.current === tool) {
      // Closed by its own button: the focus stays there.
      setActive(null);
      remember(null);
      return;
    }
    beforeOpenRef.current = null;
    open(tool, { focusInside: options.keyboard });
  }, [open, remember]);

  const shortcut = useCallback((tool: ToolId) => {
    if (!availableRef.current || liveRef.current) return;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const inside = isInsideTools(focused);
    if (activeRef.current === tool) {
      if (inside) {
        const back = beforeOpenRef.current;
        beforeOpenRef.current = null;
        setActive(null);
        remember(null);
        requestFocus(back?.isConnected ? { kind: 'element', element: back } : { kind: 'tool', tool });
        return;
      }
      beforeOpenRef.current = focused;
      requestFocus({ kind: 'first', tool });
      return;
    }
    if (!inside) beforeOpenRef.current = focused;
    open(tool, { focusInside: true });
  }, [open, remember, requestFocus]);

  const openSetupAt = useCallback((section: string) => {
    if (!availableRef.current || liveRef.current) return;
    setActive('setup');
    remember('setup');
    requestFocus({ kind: 'section', tool: 'setup', section });
  }, [remember, requestFocus]);

  const toggleDockSize = useCallback(() => setDockSize((size) => (size === 'normal' ? 'large' : 'normal')), []);

  const shown = visible ? active : null;
  return {
    active: shown,
    visible,
    placement: shown ? placementOf(shown, isLg) : null,
    dockSize,
    toggleDockSize,
    toggle,
    open,
    close,
    shortcut,
    openSetupAt,
    toolButton: toolButtonOf,
  };
};
