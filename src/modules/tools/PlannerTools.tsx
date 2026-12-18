/**
 * PlannerTools — the planner's tools (SIDEBAR_SPEC, PO amendments §15):
 * the labelled tool bar and one panel at a time.
 *
 * - From lg: the bar at the left (72 px), the open panel as a card below the
 *   header (296 / 272 px) that pushes the plan.
 * - Below lg: the bar at the bottom; „Hinzufügen“ and „Mitwirkende“ open as
 *   a non-modal dock above it (Normal / Groß; a detail view uses Groß), the
 *   plan stays usable; „Session einrichten“ opens as a full-screen dialog.
 * - Panels stay mounted (hidden) while the planner is open, so switching or
 *   closing keeps their state; the view of each panel (list or a detail
 *   view) lives here (`usePanelViews`), so it survives a change of placement.
 * - Live changes nothing here; the bar collapses by hand only.
 * - One polite live region announces appends, search counts and entries
 *   that vanished while their view was open.
 * Rendered inside the planner's DndContext (rows are dragged onto the plan from lg).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { cn } from '@/lib/utils';
import type { WorkshopItem } from '@/types/workshop';
import { AddPanel, type AddPanelProps } from './add/AddPanel';
import { showAppendedItem } from './appendedItem';
import { PeoplePanel, type PeoplePanelProps } from './people/PeoplePanel';
import { ToolsPanelEnvProvider, type ToolsPanelEnv } from './panelEnv';
import { SetupDialog } from './SetupDialog';
import { SetupPanel, type SetupPanelProps } from './setup/SetupPanel';
import { ToolBar, ToolBarExpandButton } from './ToolBar';
import {
  BOTTOM_BAR_HEIGHT,
  CSS_VARS,
  dockHeight,
  FLOATING_BUTTON_GAP,
  FLOATING_BUTTON_SIZE,
  placementOf,
  type ToolId,
} from './toolsLayout';
import { usePanelViews } from './usePanelViews';
import type { ToolsState } from './useToolsState';

type ViewProps = 'view' | 'openView' | 'closeView';

export interface PlannerToolsProps {
  tools: ToolsState;
  isLg: boolean;
  /** Below md: the bottom bar shows icons above labels. */
  isPhone: boolean;
  /** Name of the shown day of a multi-day plan (announcements); null for single-day plans. */
  dayLabel: string | null;
  add: Omit<AddPanelProps, 'onAppended' | 'onEditCategories'>;
  people: Omit<PeoplePanelProps, ViewProps>;
  setup: Omit<SetupPanelProps, ViewProps>;
}

/** The on-screen keyboard (coarse pointer, a text field focused, the visual viewport clearly smaller). */
const useOnScreenKeyboard = (enabled: boolean): { open: boolean; height: number } => {
  const [state, setState] = useState(() => ({ open: false, height: typeof window === 'undefined' ? 0 : window.innerHeight }));
  useEffect(() => {
    if (!enabled) {
      setState({ open: false, height: window.innerHeight });
      return;
    }
    const viewport = window.visualViewport;
    const update = () => {
      const height = viewport?.height ?? window.innerHeight;
      const active = document.activeElement;
      const typing = active instanceof HTMLElement && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
      const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      const open = coarse && typing && height < window.innerHeight - 120;
      setState((current) => (current.open === open && current.height === height ? current : { open, height }));
    };
    update();
    viewport?.addEventListener('resize', update);
    window.addEventListener('resize', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', update);
    return () => {
      viewport?.removeEventListener('resize', update);
      window.removeEventListener('resize', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', update);
    };
  }, [enabled]);
  return state;
};

const setRootVar = (name: string, value: string | null) => {
  if (value === null) document.documentElement.style.removeProperty(name);
  else document.documentElement.style.setProperty(name, value);
};

export const PlannerTools = ({ tools, isLg, isPhone, dayLabel, add, people, setup }: PlannerToolsProps) => {
  const { t } = useTranslation('common');
  const finePointer = useMediaQuery('(pointer: fine)');
  const { views, openView, closeView, reset } = usePanelViews();
  const [message, setMessage] = useState('');
  const keyboard = useOnScreenKeyboard(!isLg && tools.visible);

  // Edit rights lost: typed input is dropped, every view goes back to its list.
  useEffect(() => {
    if (!tools.visible) reset();
  }, [tools.visible, reset]);

  const announce = useCallback((text: string) => {
    setMessage('');
    window.setTimeout(() => setMessage(text), 30);
  }, []);

  const onAppended = useCallback((item: WorkshopItem) => {
    showAppendedItem(item.id);
    const title = item.title?.trim() || t('people.drop.untitled');
    announce(dayLabel ? t('tools.appendedDay', { title, day: dayLabel }) : t('tools.appended', { title }));
  }, [announce, dayLabel, t]);

  const { active, placement } = tools;
  const docked = placement === 'dock';
  const viewOpenInDock = docked && active !== null && views[active] !== null;
  const dockSize = viewOpenInDock ? 'large' : tools.dockSize;
  const viewportHeight = keyboard.open ? keyboard.height : (typeof window === 'undefined' ? 800 : window.innerHeight);
  const [, forceResize] = useState(0);
  useEffect(() => {
    if (isLg) return;
    const onResize = () => forceResize((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isLg]);
  const barHeight = keyboard.open ? 0 : BOTTOM_BAR_HEIGHT;
  const dockPx = docked ? dockHeight(viewportHeight, dockSize, barHeight) : 0;

  // Room below the plan for the bottom bar and an open dock (scroll padding, the timeline's bottom).
  useEffect(() => {
    if (!tools.visible || isLg) {
      setRootVar(CSS_VARS.bottomInset, null);
      return;
    }
    const bar = tools.collapsed ? FLOATING_BUTTON_SIZE + 2 * FLOATING_BUTTON_GAP : barHeight;
    setRootVar(CSS_VARS.bottomInset, `calc(${bar + dockPx}px + env(safe-area-inset-bottom, 0px))`);
  }, [tools.visible, tools.collapsed, isLg, barHeight, dockPx]);
  useEffect(() => {
    setRootVar(CSS_VARS.visualViewportHeight, keyboard.open ? `${Math.round(keyboard.height)}px` : null);
  }, [keyboard.open, keyboard.height]);
  useEffect(() => () => {
    setRootVar(CSS_VARS.bottomInset, null);
    setRootVar(CSS_VARS.visualViewportHeight, null);
  }, []);

  const envOf = (tool: ToolId): ToolsPanelEnv => ({
    placement: placementOf(tool, isLg),
    active: active === tool,
    dragEnabled: isLg,
    isLg,
    finePointer,
    announce,
    close: () => tools.close({ focusTool: true }),
  });
  // Stable per render inputs: the panels read the env through a context.
  const addEnv = useMemoEnv(envOf('add'));
  const peopleEnv = useMemoEnv(envOf('people'));
  const setupEnv = useMemoEnv(envOf('setup'));

  const editCategories = useCallback(() => tools.openSetupAt('categories'), [tools]);

  // Rule 4 of Escape: focus in a panel or dock (its list) closes it; the focus goes to its tool button.
  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (!active) return;
    event.preventDefault();
    tools.close({ focusTool: true });
  };

  if (!tools.visible) return null;

  const section = (tool: ToolId, env: ToolsPanelEnv, content: ReactNode) => (
    <ToolsPanelEnvProvider value={env}>
      <section
        id={`tool-panel-${tool}`}
        data-tool-panel-section={tool}
        aria-label={tool === 'add' ? t('tools.add.label') : tool === 'people' ? t('tools.people.label') : t('tools.setup.name')}
        hidden={active !== tool}
      >
        {content}
      </section>
    </ToolsPanelEnvProvider>
  );

  const addSection = section('add', addEnv, (
    <AddPanel {...add} onAppended={onAppended} onEditCategories={editCategories} />
  ));
  const peopleSection = section('people', peopleEnv, (
    <PeoplePanel
      {...people}
      view={views.people}
      openView={(state) => openView('people', state)}
      closeView={(focus) => closeView('people', focus)}
    />
  ));
  const setupContent = (
    <SetupPanel
      {...setup}
      view={views.setup}
      openView={(state) => openView('setup', state)}
      closeView={(focus) => closeView('setup', focus)}
    />
  );

  return (
    <aside aria-label={t('tools.label')} data-planner-tools="" className="print:hidden">
      <ToolBar tools={tools} isLg={isLg} isPhone={isPhone} keyboardOpen={keyboard.open} />
      <ToolBarExpandButton tools={tools} isLg={isLg} />
      <div
        id="planner-tool-panel"
        data-tool-panel={active ?? undefined}
        data-tool-placement={isLg ? 'side' : 'dock'}
        data-dock-size={docked ? dockSize : undefined}
        hidden={!active || placement === 'dialog'}
        onKeyDown={handlePanelKeyDown}
        style={docked ? { height: `${dockPx}px`, bottom: keyboard.open ? 0 : undefined } : undefined}
        className={cn('tools-panel', isLg ? 'tools-panel--side' : 'tools-panel--dock')}
      >
        {docked && (
          <button
            type="button"
            className="tools-dock-grabber ui-focus"
            aria-label={dockSize === 'large' ? t('tools.dock.shrink') : t('tools.dock.grow')}
            title={dockSize === 'large' ? t('tools.dock.shrink') : t('tools.dock.grow')}
            onClick={() => tools.setDockSize(dockSize === 'large' ? 'normal' : 'large')}
            disabled={viewOpenInDock}
            data-dock-grabber=""
          >
            <span aria-hidden="true" className="tools-dock-grabber-bar" />
          </button>
        )}
        {addSection}
        {peopleSection}
        {isLg && section('setup', setupEnv, setupContent)}
      </div>
      {!isLg && (
        <SetupDialog
          open={active === 'setup'}
          onClose={() => tools.close()}
          hasView={views.setup !== null}
          onBackToList={() => closeView('setup')}
        >
          {section('setup', setupEnv, setupContent)}
        </SetupDialog>
      )}
      <div aria-live="polite" role="status" className="sr-only" data-tools-live="">{message}</div>
    </aside>
  );
};

/** Keeps the env object stable while its values are the same (the panels' context). */
function useMemoEnv(env: ToolsPanelEnv): ToolsPanelEnv {
  const closeRef = useRef(env.close);
  closeRef.current = env.close;
  const close = useCallback(() => closeRef.current(), []);
  return useMemo(
    () => ({ ...env, close }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [env.placement, env.active, env.dragEnabled, env.isLg, env.finePointer, env.announce, close],
  );
}
