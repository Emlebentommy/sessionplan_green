/**
 * toolsLayout — sizes, CSS variable names and drag IDs of the planner's tool
 * bar and tool panels (Hinzufügen, Mitwirkende, Session einrichten).
 *
 * From lg (1024 px) the tool bar sits at the left edge and a panel opens as a
 * card below the header, pushing the plan. Below lg the bar sits at the
 * bottom; Hinzufügen and Mitwirkende open as a non-modal dock above it, and
 * Session einrichten as a full-screen dialog.
 */
export { isPanelDragId } from '@/lib/peopleDrop';

export type ToolId = 'add' | 'people' | 'setup';
export const TOOL_IDS: readonly ToolId[] = ['add', 'people', 'setup'];

export const isToolId = (value: unknown): value is ToolId =>
  value === 'add' || value === 'people' || value === 'setup';

/** Where an open tool shows: side card (≥ lg), dock above the bottom bar, or the setup dialog (< lg). */
export type ToolPlacement = 'side' | 'dock' | 'dialog';

export const placementOf = (tool: ToolId, isLg: boolean): ToolPlacement =>
  isLg ? 'side' : tool === 'setup' ? 'dialog' : 'dock';

/** Width of the left tool bar (px). */
export const TOOL_BAR_WIDTH = 72;
/** Gap between the window edge, the bar, the panel and the plan (px). */
export const TOOL_GAP = 12;
/** Panel width from 1280 px and between 1024 and 1279 px. */
export const PANEL_WIDTH_XL = 296;
export const PANEL_WIDTH_LG = 272;
/** Space before the plan without a tool bar (read-only views). */
export const CONTENT_INSET_PLAIN = 16;
/** The collapsed tool bar's handle at the left edge (≥ lg): 28 × 44 px. */
export const COLLAPSED_HANDLE_WIDTH = 28;
/** Space before the plan while the tool bar is collapsed (the handle plus a gap). */
export const CONTENT_INSET_COLLAPSED = COLLAPSED_HANDLE_WIDTH + TOOL_GAP;
/** The floating „Werkzeugleiste ausklappen“ button below lg (44 px) and its distance to the edges. */
export const FLOATING_BUTTON_SIZE = 44;
export const FLOATING_BUTTON_GAP = 12;
/** Space between an open panel and the plan. */
export const PANEL_PLAN_GAP = 16;
/** Height of the bottom tool bar (below lg; plus the safe area). */
export const BOTTOM_BAR_HEIGHT = 60;

/** Dock heights (below lg): Normal = 45 % of the window, 320–560 px, never leaving less than 160 px of plan. */
const DOCK_RATIO = 0.45;
const DOCK_MIN = 320;
const DOCK_MAX = 560;
const DOCK_PLAN_MIN = 160;
/** Groß: the window minus the bar and the header row (96 px). */
const DOCK_LARGE_GAP = 96;

export type DockSize = 'normal' | 'large';

/** Dock height in px for a viewport height (`visualViewport` while the on-screen keyboard is up). */
export const dockHeight = (viewportHeight: number, size: DockSize, barHeight = BOTTOM_BAR_HEIGHT): number => {
  const available = Math.max(0, viewportHeight - barHeight);
  if (size === 'large') return Math.max(0, Math.round(available - DOCK_LARGE_GAP));
  const normal = Math.min(DOCK_MAX, Math.max(DOCK_MIN, viewportHeight * DOCK_RATIO));
  return Math.max(0, Math.round(Math.min(normal, available - DOCK_PLAN_MIN)));
};

/** Panel width for a viewport width (≥ lg). */
export const panelWidth = (viewportWidth: number): number => (viewportWidth >= 1280 ? PANEL_WIDTH_XL : PANEL_WIDTH_LG);

/** Space before the plan (≥ lg): plain, the collapsed handle, the tool bar, or the bar plus an open panel. */
export const contentInset = ({ toolBar, collapsed = false, panelOpen, width }: {
  toolBar: boolean;
  collapsed?: boolean;
  panelOpen: boolean;
  width: number;
}): number => {
  if (!toolBar) return CONTENT_INSET_PLAIN;
  if (collapsed) return CONTENT_INSET_COLLAPSED;
  const bar = TOOL_BAR_WIDTH + TOOL_GAP;
  return panelOpen ? bar + panelWidth(width) + PANEL_PLAN_GAP : bar;
};

/** Left padding of the sticky planner chrome (≥ lg): its first box starts right of the tool bar (x = 84), never moving with a panel. */
export const chromeInset = ({ toolBar, collapsed = false }: { toolBar: boolean; collapsed?: boolean }): number =>
  toolBar && !collapsed ? TOOL_BAR_WIDTH + TOOL_GAP - CONTENT_INSET_PLAIN : 0;

/** CSS variables set by the planner on `<html>` (see src/index.css). */
export const CSS_VARS = {
  /** Height of the sticky planner chrome: the panel starts below it. */
  chromeHeight: '--planner-chrome-h',
  /** Bottom bar + dock height below lg (0 from lg): scroll padding and the timeline's bottom room. */
  bottomInset: '--planner-bottom-inset',
  /** Visual viewport height while the on-screen keyboard is up (docks and the setup dialog size by it). */
  visualViewportHeight: '--planner-vvh',
} as const;

// ── Drag IDs of panel rows ────────────────────────────────────────────────────

export const categoryDragId = (blockTypeId: string) => `blocktype-${blockTypeId}`;
export const templateDragId = (templateId: string) => `library-${templateId}`;
export const structureDragId = (type: 'new-block' | 'new-group' | 'new-breakout') => `special-${type}`;
