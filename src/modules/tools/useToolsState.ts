/**
 * useToolsState — which tool panel of the planner is open, whether the tool
 * bar is collapsed, and everything that opens or closes them
 * (SIDEBAR_SPEC §5 and §15).
 *
 * - One panel at a time: a tool button opens its panel, closes it when it is
 *   the open one, switches otherwise. On ≥ lg the last explicitly opened or
 *   closed panel is remembered on the device (`plannerPanel`) and restored;
 *   docks and the setup dialog (< lg) are never remembered or restored.
 * - A stored session that loads without any item opens „Hinzufügen“ (≥ md;
 *   on tablets the start-plan flow of a new session wins), without writing
 *   the preference and without expanding a collapsed bar.
 * - Live changes nothing here (§15.1): the bar, an open panel and H/M/S stay.
 * - The bar collapses and expands by hand only (`plannerToolsCollapsed`,
 *   §15.2). Collapsing closes an open panel and moves the focus to the
 *   expand handle; expanding moves it to the first tool button; H/M/S
 *   while collapsed expand the bar and open their panel.
 * - Losing edit rights closes everything (the focus goes to „Nur lesen“).
 * - Crossing lg: a desktop „Einrichten“ closes (its view stays), everything
 *   else keeps its tool in the new placement.
 * - H/M/S (`shortcut`): closed → open and focus inside; open with the focus
 *   elsewhere → focus inside; open with the focus inside → close and return
 *   the focus to where it was before opening.
 * Focus moves after the render (DOM queries on `[data-planner-tool]`,
 * `[data-tools-expand]` and `#tool-panel-{id}`).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getPlannerPanel,
  getPlannerToolsCollapsed,
  setPlannerPanel,
  setPlannerToolsCollapsed,
} from '@/lib/workshopLocalStorage';
import { isToolId, placementOf, TOOL_IDS, type DockSize, type ToolId, type ToolPlacement } from './toolsLayout';

export interface UseToolsStateArgs {
  /** Editors of a loaded plan: the tool bar exists. */
  available: boolean;
  /**
   * The plan has loaded (for anyone, also without edit rights). The defaults
   * (empty session → „Hinzufügen“, remembered panel) apply only when the plan
   * loads editable; edit rights gained later show the bar without opening a
   * panel (§5.9). Default: `available`.
   */
  loaded?: boolean;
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
  | { kind: 'expandHandle' };

export interface OpenOptions {
  /** Keyboard: the focus goes to the panel's first control. */
  focusInside?: boolean;
  /** Not written to the device preference (defaults, restores). */
  remember?: boolean;
}

export interface ToolsState {
  active: ToolId | null;
  /** The tool bar exists (editors of a loaded plan), collapsed or not. */
  visible: boolean;
  /** Collapsed by hand: only the expand handle (≥ lg) or the floating button (< lg) shows. */
  collapsed: boolean;
  /** Where the open tool shows (null: none is open). */
  placement: ToolPlacement | null;
  dockSize: DockSize;
  setDockSize: (size: DockSize) => void;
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
  /** „Werkzeugleiste einklappen“: closes the open panel, the focus goes to the expand handle. */
  collapse: () => void;
  /** „Werkzeugleiste ausklappen“: the focus goes to the first tool button. */
  expand: () => void;
  /** The tool's button (for focus returns). */
  toolButton: (tool: ToolId) => HTMLElement | null;
}

const toolButtonOf = (tool: ToolId): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-planner-tool="${tool}"]`);

const panelOf = (tool: ToolId): HTMLElement | null => document.getElementById(`tool-panel-${tool}`);

const isInsideTools = (element: Element | null): boolean =>
  !!element?.closest('[data-planner-tools], [data-setup-dialog]');

/** The panel's first control: its search field, else its first row's tab stop, else the first button of its body or footer (an empty list). */
export const firstControlOf = (tool: ToolId): HTMLElement | null => {
  const panel = panelOf(tool);
  if (!panel) return null;
  return panel.querySelector<HTMLElement>('input[type="search"]')
    ?? panel.querySelector<HTMLElement>('[data-tool-row][tabindex="0"]')
    ?? panel.querySelector<HTMLElement>('[data-tool-row]')
    ?? panel.querySelector<HTMLElement>('[data-panel-body] button, [data-panel-body] [href], [data-panel-body] input, [data-panel-footer] button');
};

export const useToolsState = ({ available, loaded = available, isLg, isMd, emptySession, startPlan }: UseToolsStateArgs): ToolsState => {
  const [active, setActive] = useState<ToolId | null>(null);
  const [collapsed, setCollapsed] = useState<boolean>(getPlannerToolsCollapsed);
  const [dockSize, setDockSize] = useState<DockSize>('normal');
  const [focusTick, setFocusTick] = useState(0);
  const focusRequestRef = useRef<FocusRequest | null>(null);
  /** Where the focus was before a shortcut opened the panel. */
  const beforeOpenRef = useRef<HTMLElement | null>(null);
  const initializedRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const isLgRef = useRef(isLg);
  isLgRef.current = isLg;
  const availableRef = useRef(available);
  /**
   * The focus was last moved into the tools. Kept when the focused element
   * goes away with a re-render (no focus event then): losing edit rights or
   * crossing lg can remove it before the effects below run.
   */
  const focusInToolsRef = useRef(false);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      focusInToolsRef.current = isInsideTools(event.target instanceof Element ? event.target : null);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);
  const focusWasInTools = useCallback(() => {
    const focused = document.activeElement;
    if (isInsideTools(focused)) return true;
    return focusInToolsRef.current && (!focused || focused === document.body);
  }, []);

  const requestFocus = useCallback((request: FocusRequest) => {
    focusRequestRef.current = request;
    setFocusTick((tick) => tick + 1);
  }, []);

  const remember = useCallback((tool: ToolId | null) => {
    if (isLgRef.current) setPlannerPanel(tool);
  }, []);

  // When the plan has loaded, once: if it is editable then, the empty-session default, else the
  // remembered panel (≥ lg). Rights gained later open nothing (the effect below shows the bar).
  useEffect(() => {
    if (!loaded || initializedRef.current) return;
    initializedRef.current = true;
    if (!available) return;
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
  }, [loaded, available]);

  // Rights lost: everything closes, the focus goes to „Nur lesen“. Gained: the bar shows, nothing opens.
  useEffect(() => {
    if (availableRef.current === available) return;
    const lost = availableRef.current && !available;
    availableRef.current = available;
    if (!lost) return;
    if (focusWasInTools()) requestFocus({ kind: 'readOnly' });
    setActive(null);
  }, [available, focusWasInTools, requestFocus]);

  // Crossing lg: a desktop „Einrichten“ closes; the focus inside goes to the tool button of the new placement.
  const lgRef = useRef(isLg);
  useEffect(() => {
    if (lgRef.current === isLg) return;
    const wasLg = lgRef.current;
    lgRef.current = isLg;
    const current = activeRef.current;
    const focusInside = focusWasInTools();
    if (wasLg && !isLg && current === 'setup') setActive(null);
    if (focusInside && current) requestFocus({ kind: 'tool', tool: current });
  }, [isLg, focusWasInTools, requestFocus]);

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
          document.querySelector<HTMLElement>('[data-readonly-info]')?.focus();
          return;
        case 'expandHandle':
          document.querySelector<HTMLElement>('[data-tools-expand]')?.focus();
          return;
        default:
          return;
      }
    };
    // Radix dialogs move the focus themselves first; a frame later the panel's DOM is in place.
    const frame = window.requestAnimationFrame(run);
    return () => window.cancelAnimationFrame(frame);
  }, [focusTick]);

  /** Expands a collapsed bar (written: it is always an explicit action). */
  const expandBar = useCallback(() => {
    if (!collapsedRef.current) return;
    collapsedRef.current = false;
    setCollapsed(false);
    setPlannerToolsCollapsed(false);
  }, []);

  const open = useCallback((tool: ToolId, options: OpenOptions = {}) => {
    if (!availableRef.current) return;
    expandBar();
    setActive(tool);
    if (options.remember !== false) remember(tool);
    if (options.focusInside) requestFocus({ kind: 'first', tool });
  }, [expandBar, remember, requestFocus]);

  const close = useCallback((options: { focusTool?: boolean } = {}) => {
    const current = activeRef.current;
    if (!current) return;
    setActive(null);
    remember(null);
    if (options.focusTool) requestFocus({ kind: 'tool', tool: current });
  }, [remember, requestFocus]);

  const toggle = useCallback((tool: ToolId, options: { keyboard?: boolean } = {}) => {
    if (activeRef.current === tool && !collapsedRef.current) {
      // Closed by its own button: the focus stays there.
      setActive(null);
      remember(null);
      return;
    }
    beforeOpenRef.current = null;
    open(tool, { focusInside: options.keyboard });
  }, [open, remember]);

  const shortcut = useCallback((tool: ToolId) => {
    if (!availableRef.current) return;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const inside = isInsideTools(focused);
    if (activeRef.current === tool && !collapsedRef.current) {
      if (inside) {
        const back = beforeOpenRef.current;
        beforeOpenRef.current = null;
        setActive(null);
        remember(null);
        // Nothing focused before (the page itself) or gone since: the tool's button.
        const returnable = back && back !== document.body && back.isConnected;
        requestFocus(returnable ? { kind: 'element', element: back } : { kind: 'tool', tool });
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
    if (!availableRef.current) return;
    expandBar();
    setActive('setup');
    remember('setup');
    requestFocus({ kind: 'section', tool: 'setup', section });
  }, [expandBar, remember, requestFocus]);

  const collapse = useCallback(() => {
    if (collapsedRef.current) return;
    collapsedRef.current = true;
    setCollapsed(true);
    setPlannerToolsCollapsed(true);
    if (activeRef.current) {
      setActive(null);
      remember(null);
    }
    requestFocus({ kind: 'expandHandle' });
  }, [remember, requestFocus]);

  const expand = useCallback(() => {
    if (!collapsedRef.current) return;
    expandBar();
    requestFocus({ kind: 'tool', tool: TOOL_IDS[0] });
  }, [expandBar, requestFocus]);

  const toggleDockSize = useCallback(() => setDockSize((size) => (size === 'normal' ? 'large' : 'normal')), []);

  const shown = available && !collapsed ? active : null;
  return {
    active: shown,
    visible: available,
    collapsed,
    placement: shown ? placementOf(shown, isLg) : null,
    dockSize,
    setDockSize,
    toggleDockSize,
    toggle,
    open,
    close,
    shortcut,
    openSetupAt,
    collapse,
    expand,
    toolButton: toolButtonOf,
  };
};
