/**
 * Helpers for tests of the planner's tools (src/modules/tools): a pretend
 * screen size and pointer for media queries, opening a tool panel, a row's
 * „…“ menu and the header's „…“.
 *
 * jsdom answers every media query with `false` (src/test/setup.ts): without
 * `setScreen` the planner shows the layout below lg (bottom bar, docks, the
 * setup dialog), without a fine pointer.
 */
import { fireEvent, screen, within } from '@testing-library/react';
import { vi } from 'vitest';
import type { ToolsPanelEnv } from '@/modules/tools/panelEnv';
import type { ToolId } from '@/modules/tools/toolsLayout';

const defaultMatchMedia = window.matchMedia;

export interface ScreenOptions {
  width: number;
  /** `(pointer: fine)` / `(hover: hover)` match (default true from lg). */
  finePointer?: boolean;
}

let screenState: Required<ScreenOptions> = { width: 1024, finePointer: false };
const screenListeners = new Set<() => void>();

const answer = (query: string): boolean => {
  const { width, finePointer } = screenState;
  const min = /min-width:\s*(\d+)px/.exec(query);
  const max = /max-width:\s*(\d+(?:\.\d+)?)px/.exec(query);
  if (/pointer:\s*fine|hover:\s*hover/.test(query)) return finePointer;
  if (/pointer:\s*coarse|hover:\s*none/.test(query)) return !finePointer;
  if (/prefers/.test(query)) return false;
  return (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
};

/** Media queries with min-width / max-width answer for this width; pointer queries by `finePointer`. */
export const setScreen = ({ width, finePointer = width >= 1024 }: ScreenOptions): void => {
  screenState = { width, finePointer };
  window.matchMedia = ((query: string) => {
    let listener: (() => void) | null = null;
    return {
      get matches() {
        return answer(query);
      },
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: (_type: string, callback: () => void) => {
        listener = callback;
        screenListeners.add(callback);
      },
      removeEventListener: () => {
        if (listener) screenListeners.delete(listener);
      },
      dispatchEvent: () => false,
    };
  }) as unknown as typeof window.matchMedia;
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
};

/** Resizes the pretended screen while mounted: every media-query listener hears it. */
export const changeScreen = (options: ScreenOptions): void => {
  screenState = { width: options.width, finePointer: options.finePointer ?? options.width >= 1024 };
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: options.width });
  [...screenListeners].forEach((listener) => listener());
};

/** Back to jsdom's answers (for `afterEach`). */
export const resetScreen = (): void => {
  screenListeners.clear();
  window.matchMedia = defaultMatchMedia;
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1024 });
};

export const toolButton = (tool: ToolId): HTMLElement => {
  const button = document.querySelector<HTMLElement>(`[data-planner-tool="${tool}"]`);
  if (!button) throw new Error(`no tool button ${tool}`);
  return button;
};

/** The section of a tool panel (from lg in the side card; below lg the dock, or the setup dialog). */
export const toolPanel = (tool: ToolId): HTMLElement => {
  const panel = document.getElementById(`tool-panel-${tool}`);
  if (!panel) throw new Error(`no tool panel ${tool}`);
  return panel;
};

/** Opens a tool panel by its button (if it is not open) and returns its section. */
export const openTool = (tool: ToolId): HTMLElement => {
  const button = toolButton(tool);
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
  return toolPanel(tool);
};

/** Opens a Radix menu by keyboard (jsdom has no pointer events for it) and returns it. */
export const openMenuOf = (trigger: HTMLElement): HTMLElement => {
  fireEvent.keyDown(trigger, { key: 'Enter' });
  return screen.getAllByRole('menu').at(-1)!;
};

/** The „…“ of a row in a panel (`Aktionen für „{{name}}“`) opened. */
export const openRowMenu = (panel: HTMLElement, name: RegExp | string): HTMLElement =>
  openMenuOf(within(panel).getByRole('button', { name }));

/** The header's „…“ (Weitere Aktionen) opened. */
export const openMoreMenu = (name: RegExp | string = /more\.trigger|Weitere Aktionen/): HTMLElement =>
  openMenuOf(screen.getByRole('button', { name }));

// ── Panels on their own (src/test/panel-harness.tsx) ───────────────────────────

export const panelEnv = (overrides: Partial<ToolsPanelEnv> = {}): ToolsPanelEnv => ({
  placement: 'side',
  active: true,
  dragEnabled: false,
  isLg: true,
  finePointer: true,
  announce: vi.fn(),
  close: vi.fn(),
  ...overrides,
});
