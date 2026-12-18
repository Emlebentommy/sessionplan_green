/**
 * Tool panels rendered on their own, as PlannerTools renders them: the
 * panel's environment and its `#tool-panel-{tool}` section, with the views
 * of „Mitwirkende“ and „Session einrichten“ (list ↔ detail view).
 */
import type { ReactNode } from 'react';
import { ToolsPanelEnvProvider, type ToolsPanelEnv } from '@/modules/tools/panelEnv';
import { PeoplePanel, type PeoplePanelProps } from '@/modules/tools/people/PeoplePanel';
import { SetupPanel, type SetupPanelProps } from '@/modules/tools/setup/SetupPanel';
import type { ToolId } from '@/modules/tools/toolsLayout';
import { usePanelViews } from '@/modules/tools/usePanelViews';
import { panelEnv } from './planner-tools';

/** A panel section as PlannerTools renders it (its env, `#tool-panel-{tool}`). */
export const PanelHarness = ({ tool, env, children }: { tool: ToolId; env: ToolsPanelEnv; children: ReactNode }) => (
  <ToolsPanelEnvProvider value={env}>
    <section id={`tool-panel-${tool}`} data-tool-panel-section={tool} aria-label={tool}>
      {children}
    </section>
  </ToolsPanelEnvProvider>
);

type PeopleProps = Omit<PeoplePanelProps, 'view' | 'openView' | 'closeView'>;
type SetupProps = Omit<SetupPanelProps, 'view' | 'openView' | 'closeView'>;

/** „Mitwirkende“ with its views (list ↔ detail view), as in the planner. */
export const PeoplePanelHarness = ({ env = panelEnv(), ...props }: PeopleProps & { env?: ToolsPanelEnv }) => {
  const { views, openView, closeView } = usePanelViews();
  return (
    <PanelHarness tool="people" env={env}>
      <PeoplePanel
        {...props}
        view={views.people}
        openView={(state) => openView('people', state)}
        closeView={(focus) => closeView('people', focus)}
      />
    </PanelHarness>
  );
};

/** „Session einrichten“ with its views. */
export const SetupPanelHarness = ({ env = panelEnv(), ...props }: SetupProps & { env?: ToolsPanelEnv }) => {
  const { views, openView, closeView } = usePanelViews();
  return (
    <PanelHarness tool="setup" env={env}>
      <SetupPanel
        {...props}
        view={views.setup}
        openView={(state) => openView('setup', state)}
        closeView={(focus) => closeView('setup', focus)}
      />
    </PanelHarness>
  );
};
