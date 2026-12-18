/**
 * panelEnv — what a tool panel knows about where it shows (SIDEBAR_SPEC
 * §3.3): its placement, whether it is the open one, drag and pointer, the
 * polite announcer and how it closes. PlannerTools provides it per panel.
 */
import { createContext, useContext } from 'react';
import type { ToolPlacement } from './toolsLayout';

export interface ToolsPanelEnv {
  /** Where the panel shows: side card (≥ lg), dock or the setup dialog (< lg). */
  placement: ToolPlacement;
  /** The panel is the open one (its body carries `data-tools-scroll`). */
  active: boolean;
  /** Rows can be dragged onto the plan (≥ lg). */
  dragEnabled: boolean;
  /** ≥ lg. */
  isLg: boolean;
  /** A mouse or trackpad (hover tooltips, drag hints). */
  finePointer: boolean;
  /** Says something politely (appends, search counts, vanished entries). */
  announce: (text: string) => void;
  /** ✕, Esc: closes the panel (the focus goes to its tool button). */
  close: () => void;
}

const ToolsPanelEnvContext = createContext<ToolsPanelEnv | null>(null);

export const ToolsPanelEnvProvider = ToolsPanelEnvContext.Provider;

export const useToolsPanelEnv = (): ToolsPanelEnv => {
  const env = useContext(ToolsPanelEnvContext);
  if (!env) throw new Error('useToolsPanelEnv outside a tool panel');
  return env;
};
