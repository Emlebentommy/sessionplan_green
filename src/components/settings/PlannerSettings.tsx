import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/primitives/button';
import { resetPlannerPrefs, setPlannerPref, usePlannerPref } from '@/hooks/usePlannerPreferences';
import { getSidebarCollapsed, setSidebarCollapsed } from '@/lib/workshopLocalStorage';
import { SettingsCard, SettingsSection, SwitchRow } from './SettingsParts';

/** Settings tab "Planer": view switches of the planner (personal) and the sidebar start state (this device). */
export function PlannerSettings() {
  const { t } = useTranslation('account');
  const timeStrip = usePlannerPref('timeVisualizationStrip');
  const showFullPreviewText = usePlannerPref('showFullPreviewText');
  const sounds = usePlannerPref('playModeSounds');
  const shortcuts = usePlannerPref('keyboardShortcutsEnabled');
  const [sidebarCollapsed, setSidebarCollapsedState] = useState(getSidebarCollapsed);

  return (
    <SettingsSection
      title={t('planner.title')}
      description={t('planner.description')}
      actions={(
        <Button
          variant="outline"
          onClick={() => {
            resetPlannerPrefs();
            toast.success(t('planner.resetDone'));
          }}
        >
          <RotateCcw aria-hidden="true" />
          {t('planner.reset')}
        </Button>
      )}
    >
      <SettingsCard>
        <div className="divide-y">
          <SwitchRow
            id="planner-time-strip"
            label={t('planner.timeStrip.label')}
            description={t('planner.timeStrip.description')}
            checked={timeStrip}
            onCheckedChange={(checked) => setPlannerPref('timeVisualizationStrip', checked)}
          />
          <SwitchRow
            id="planner-truncate"
            label={t('planner.truncate.label')}
            description={t('planner.truncate.description')}
            checked={!showFullPreviewText}
            onCheckedChange={(checked) => setPlannerPref('showFullPreviewText', !checked)}
          />
          <SwitchRow
            id="planner-sounds"
            label={t('planner.sounds.label')}
            description={t('planner.sounds.description')}
            checked={sounds}
            onCheckedChange={(checked) => setPlannerPref('playModeSounds', checked)}
          />
          <SwitchRow
            id="planner-shortcuts"
            label={t('planner.shortcuts.label')}
            description={t('planner.shortcuts.description')}
            checked={shortcuts}
            onCheckedChange={(checked) => setPlannerPref('keyboardShortcutsEnabled', checked)}
          />
        </div>
      </SettingsCard>

      <SettingsCard title={t('planner.device.title')} description={t('planner.device.description')}>
        <SwitchRow
          id="planner-sidebar-collapsed"
          label={t('planner.device.sidebarCollapsed')}
          checked={sidebarCollapsed}
          onCheckedChange={(checked) => {
            setSidebarCollapsed(checked);
            setSidebarCollapsedState(checked);
          }}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
