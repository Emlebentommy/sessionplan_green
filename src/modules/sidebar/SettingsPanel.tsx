import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Download, FileSpreadsheet, History, Keyboard, Printer, Settings2, Sparkles, Upload } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { Switch } from '@/components/primitives/switch';
import { settingsPath } from '@/lib/routes';
import { ThemeSwitch } from './atoms/ThemeToggle';

interface SettingsPanelProps {
  /** „Breite Ansicht“ of the open session (a session setting, `layout.wide`). */
  wideView?: boolean;
  /** Switches „Breite Ansicht“ for everyone; without it the group „Diese Session“ is not shown. */
  onSetWideView?: (value: boolean) => void;
  showFullPreviewText?: boolean;
  onSetShowFullPreviewText?: (value: boolean) => void;
  playModeSounds?: boolean;
  onSetPlayModeSounds?: (value: boolean) => void;
  timeVisualizationStrip?: boolean;
  onSetTimeVisualizationStrip?: (value: boolean) => void;
  onExport?: () => void;
  onExportCsv?: () => void;
  /** Imports a JSON file as a new session. */
  onImport?: (file: File) => void;
  /** Opens "Mit KI verbinden (MCP)" for the open session; without it the item is not shown. */
  onOpenAiConnect?: () => void;
  onOpenKeyboardShortcuts?: () => void;
  /** Opens „Verlauf und Versionen“ of the open session; without it the item is not shown. */
  onOpenHistory?: () => void;
}

const actionClass = 'w-full flex items-center gap-2 px-3 py-2 text-sm rounded-md hover:bg-muted transition-colors';

const groupLabelClass = 'px-3 pt-1 text-xs font-medium uppercase tracking-wide text-muted-foreground';

/**
 * "Session & Ansicht" menu above the sidebar's bottom bar. Two groups of
 * switches: „Diese Session“ holds settings stored in the session for everyone
 * who views it („Breite Ansicht“; editors only), „Meine Ansicht“ the personal
 * ones (time strip, shorter descriptions, sounds, theme; saved with the
 * account). Then „Verlauf und Versionen“, print and export of the open session, shortcuts, the import
 * that creates a new session, editing with an AI assistant (MCP) and a link to
 * all settings.
 */
export const SettingsPanel = ({
  wideView,
  onSetWideView,
  showFullPreviewText,
  onSetShowFullPreviewText,
  playModeSounds,
  onSetPlayModeSounds,
  timeVisualizationStrip,
  onSetTimeVisualizationStrip,
  onExport,
  onExportCsv,
  onImport,
  onOpenAiConnect,
  onOpenKeyboardShortcuts,
  onOpenHistory,
}: SettingsPanelProps) => {
  const { t } = useTranslation('common');
  const { t: tAccount } = useTranslation('account');
  const { t: tHistory } = useTranslation('history');

  return (
    <div className="absolute bottom-full left-0 right-0 max-h-[70dvh] bg-popover border-y shadow-lg overflow-y-auto z-20">
      <div className="py-2 space-y-1">
        {/* A session setting: shown on every screen size, since it matters on other people's large screens too. */}
        {onSetWideView && (
          <div role="group" aria-labelledby="settings-group-session" className="border-b pb-1 mb-1">
            <p id="settings-group-session" className={groupLabelClass}>
              {t('settings.groupSession')}
            </p>
            <div className="px-3 py-2 space-y-1">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="wide-view-toggle" className="text-sm cursor-pointer">
                  {t('settings.wideView')}
                </label>
                <Switch
                  id="wide-view-toggle"
                  aria-describedby="wide-view-hint"
                  checked={wideView ?? false}
                  onCheckedChange={(checked) => onSetWideView(checked)}
                />
              </div>
              <p id="wide-view-hint" className="text-xs text-muted-foreground">
                {t('settings.wideViewHint')}
              </p>
            </div>
          </div>
        )}

        <div role="group" aria-labelledby="settings-group-personal" className="space-y-1">
          <p id="settings-group-personal" className={groupLabelClass}>
            {t('settings.groupPersonal')}
          </p>
          {/* The strip only shows on large screens (≥ lg): below that the switch would do nothing. */}
          {onSetTimeVisualizationStrip && (
            <div className="px-3 py-2 hidden lg:flex items-center justify-between gap-3">
              <label htmlFor="time-visualization-strip-toggle" className="text-sm cursor-pointer">
                {t('settings.timeVisualizationStrip')}
              </label>
              <Switch
                id="time-visualization-strip-toggle"
                checked={timeVisualizationStrip ?? false}
                onCheckedChange={(checked) => onSetTimeVisualizationStrip(checked)}
              />
            </div>
          )}

          {onSetShowFullPreviewText && (
            <div className="px-3 py-2 flex items-center justify-between gap-3">
              <label htmlFor="truncate-description-toggle" className="text-sm cursor-pointer">
                {t('settings.truncateDescription')}
              </label>
              <Switch
                id="truncate-description-toggle"
                checked={!(showFullPreviewText ?? true)}
                onCheckedChange={(checked) => onSetShowFullPreviewText(!checked)}
              />
            </div>
          )}

          {onSetPlayModeSounds && (
            <div className="px-3 py-2 flex items-center justify-between gap-3">
              <label htmlFor="play-mode-sounds-toggle" className="text-sm cursor-pointer">
                {t('settings.playModeSounds')}
              </label>
              <Switch
                id="play-mode-sounds-toggle"
                checked={playModeSounds ?? false}
                onCheckedChange={(checked) => onSetPlayModeSounds(checked)}
              />
            </div>
          )}

          <ThemeSwitch />
        </div>

        <div className="border-t pt-1 mt-1">
          {onOpenHistory && (
            <Button variant="plain" size="none" onClick={onOpenHistory} className={actionClass} aria-haspopup="dialog" data-history-row="">
              <History className="h-4 w-4" aria-hidden="true" />
              {tHistory('open')}
            </Button>
          )}
          <Button variant="plain" size="none" onClick={() => window.print()} className={actionClass}>
            <Printer className="h-4 w-4" aria-hidden="true" />
            {t('settings.exportPdf')}
          </Button>
          {onExportCsv && (
            <Button variant="plain" size="none" onClick={onExportCsv} className={actionClass}>
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
              {t('settings.exportCsv')}
            </Button>
          )}
          {onExport && (
            <Button variant="plain" size="none" onClick={onExport} className={actionClass}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {t('settings.exportData')}
            </Button>
          )}
          {onOpenKeyboardShortcuts && (
            <Button
              variant="plain"
              size="none"
              onClick={onOpenKeyboardShortcuts}
              className={`${actionClass} [@media(pointer:coarse)]:hidden`}
            >
              <Keyboard className="h-4 w-4" aria-hidden="true" />
              {t('shortcuts.title')}
            </Button>
          )}
        </div>

        {(onImport || onOpenAiConnect) && (
          <div className="border-t pt-1 mt-1">
            {onImport && (
              <label className={`${actionClass} cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-ring`}>
                <Upload className="h-4 w-4" aria-hidden="true" />
                {tAccount('sidebar.importAsNewSession')}
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) onImport(file);
                  }}
                  className="sr-only"
                />
              </label>
            )}
            {onOpenAiConnect && (
              <Button variant="plain" size="none" onClick={onOpenAiConnect} className={actionClass}>
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                {t('settings.aiEdit')}
              </Button>
            )}
          </div>
        )}

        <div className="border-t pt-1 mt-1">
          <Link to={settingsPath()} className={`${actionClass} ui-focus`}>
            <Settings2 className="h-4 w-4" aria-hidden="true" />
            {tAccount('sidebar.allSettings')}
          </Link>
        </div>
      </div>
    </div>
  );
};
