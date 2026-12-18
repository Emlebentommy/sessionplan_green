/**
 * PlannerMoreMenu — the header's „…“ (SIDEBAR_SPEC §3.8, §15.3): one menu
 * for every view of a plan, with what each role may do.
 *
 * - „Verlauf und Versionen“ (editors of a stored session; ⇧V);
 * - Ausgeben: Drucken / PDF, Als Tabelle (CSV), Daten sichern (JSON),
 *   „Als Session-Vorlage speichern …“ (editors, logged in, plan with items),
 *   „Als neue Session speichern“ (version preview);
 * - Meine Ansicht: „Zeitleiste anzeigen“ (≥ lg), „Beschreibungen kürzen“,
 *   „Farbschema“ (Hell · Dunkel · System) and „Weitere Einstellungen …“
 *   (logged in) – the switches and the colour scheme keep the menu open;
 * - „Mit KI bearbeiten …“ (editors of a stored session, AI connection on),
 *   „Tastenkürzel“ (mouse and keyboard).
 * Where the view has no share dialog (public link, snapshot, version
 * preview), the trigger carries `data-share-trigger`, so ⇧C opens this menu.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Braces,
  CopyPlus,
  FileSpreadsheet,
  History,
  Keyboard,
  MoreHorizontal,
  Printer,
  Save,
  Settings2,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/primitives/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { useIsLg } from '@/hooks/use-lg';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useMounted } from '@/hooks/useMounted';
import { useShortcutLabels } from '@/hooks/useShortcutLabels';
import { formatShortcut } from '@/lib/keyboard-shortcuts';
import { settingsPath } from '@/lib/routes';
import { useDesignPreferences } from '@/lib/theme/useDesignPreferences';
import type { ThemePreference } from '@/lib/theme/design';
import { createModuleLoader, useLoadedModule } from '@/lib/lazy-module';
import type { AiConnectSession } from '@/components/ai/AiConnectDialog';

// The AI connection dialog loads when first opened.
const aiConnectDialogLoader = createModuleLoader(() => import('@/components/ai/AiConnectDialog'));

const THEMES: readonly ThemePreference[] = ['light', 'dark', 'system'];
const THEME_KEYS: Record<ThemePreference, string> = { light: 'more.themeLight', dark: 'more.themeDark', system: 'more.themeSystem' };

export interface PlannerMoreMenuProps {
  /** „Verlauf und Versionen“ (editors of a stored session). */
  onOpenHistory?: () => void;
  onExportCsv?: () => void;
  onExportJson?: () => void;
  /** „Als Session-Vorlage speichern …“ (editors, logged in, the plan has items). */
  onSaveTemplate?: () => void;
  /** „Als neue Session speichern“ (version preview, logged in). */
  saveAsSession?: { label: string; onClick: () => void; disabled?: boolean };
  timeStrip?: { checked: boolean; onChange: (checked: boolean) => void };
  truncate?: { checked: boolean; onChange: (checked: boolean) => void };
  /** The open stored session: „Mit KI bearbeiten …“ while the AI connection (MCP) is on (editors). */
  aiSession?: AiConnectSession | null;
  onOpenShortcuts?: () => void;
  /** No share dialog in this view: ⇧C opens this menu (`data-share-trigger`). */
  shareTrigger?: boolean;
}

export const PlannerMoreMenu = ({
  onOpenHistory,
  onExportCsv,
  onExportJson,
  onSaveTemplate,
  saveAsSession,
  timeStrip,
  truncate,
  aiSession = null,
  onOpenShortcuts,
  shareTrigger = false,
}: PlannerMoreMenuProps) => {
  const { t } = useTranslation('common');
  const navigate = useNavigate();
  const auth = useOptionalAuth();
  const isLoggedIn = !!auth?.user;
  const mcpEnabled = auth?.mcp.enabled ?? false;
  const isLg = useIsLg();
  const finePointer = useMediaQuery('(pointer: fine)');
  const mounted = useMounted();
  const { design, setTheme } = useDesignPreferences();
  const { withHint, hintAttrs } = useShortcutLabels();
  const [showAiConnect, setShowAiConnect] = useState(false);
  const AiConnectDialog = useLoadedModule(aiConnectDialogLoader, showAiConnect)?.AiConnectDialog;
  const label = t('more.trigger');
  const keepOpen = (event: Event) => event.preventDefault();

  const showAi = !!aiSession && mcpEnabled;
  const showShortcuts = !!onOpenShortcuts && finePointer;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="print:hidden"
            aria-label={label}
            title={shareTrigger ? withHint(t('more.tooltip'), 'openShare') : t('more.tooltip')}
            data-more-menu-trigger=""
            {...(shareTrigger ? { 'data-share-trigger': '', ...hintAttrs('openShare') } : {})}
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          collisionPadding={8}
          aria-label={label}
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto"
          data-more-menu=""
        >
          {onOpenHistory && (
            <>
              <DropdownMenuItem className="gap-2" onSelect={onOpenHistory} data-history-trigger="">
                <History className="h-4 w-4" aria-hidden="true" />
                {t('more.history')}
                <DropdownMenuShortcut aria-hidden="true">{formatShortcut('openHistory', t)}</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuGroup aria-label={t('more.output')}>
            <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{t('more.output')}</DropdownMenuLabel>
            <DropdownMenuItem className="gap-2" onSelect={() => window.print()}>
              <Printer className="h-4 w-4" aria-hidden="true" />
              {t('more.print')}
            </DropdownMenuItem>
            {onExportCsv && (
              <DropdownMenuItem className="gap-2" onSelect={onExportCsv}>
                <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
                {t('more.csv')}
              </DropdownMenuItem>
            )}
            {onExportJson && (
              <DropdownMenuItem className="gap-2" onSelect={onExportJson}>
                <Braces className="h-4 w-4" aria-hidden="true" />
                {t('more.json')}
              </DropdownMenuItem>
            )}
            {onSaveTemplate && (
              <DropdownMenuItem className="gap-2" onSelect={onSaveTemplate}>
                <Save className="h-4 w-4" aria-hidden="true" />
                {t('more.saveTemplate')}
              </DropdownMenuItem>
            )}
            {saveAsSession && (
              <DropdownMenuItem className="gap-2" onSelect={saveAsSession.onClick} disabled={saveAsSession.disabled}>
                <CopyPlus className="h-4 w-4" aria-hidden="true" />
                {saveAsSession.label}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup aria-label={t('more.myView')}>
            <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{t('more.myView')}</DropdownMenuLabel>
            {timeStrip && isLg && (
              <DropdownMenuCheckboxItem indicator="switch" checked={timeStrip.checked} onCheckedChange={timeStrip.onChange} onSelect={keepOpen}>
                {t('settings.timeVisualizationStrip')}
              </DropdownMenuCheckboxItem>
            )}
            {truncate && (
              <DropdownMenuCheckboxItem indicator="switch" checked={truncate.checked} onCheckedChange={truncate.onChange} onSelect={keepOpen}>
                {t('settings.truncateDescription')}
              </DropdownMenuCheckboxItem>
            )}
          </DropdownMenuGroup>
          <DropdownMenuGroup aria-label={t('more.theme')}>
            <DropdownMenuLabel className="pl-8 text-xs font-normal text-muted-foreground">{t('more.theme')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={mounted ? design.theme : undefined}
              onValueChange={(value) => setTheme(value as ThemePreference)}
            >
              {THEMES.map((theme) => (
                <DropdownMenuRadioItem key={theme} value={theme} onSelect={keepOpen} data-theme-option={theme}>
                  {t(THEME_KEYS[theme])}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          {isLoggedIn && (
            <DropdownMenuItem className="gap-2" onSelect={() => navigate(settingsPath('planner'))}>
              <Settings2 className="h-4 w-4" aria-hidden="true" />
              {t('more.moreSettings')}
            </DropdownMenuItem>
          )}
          {(showAi || showShortcuts) && <DropdownMenuSeparator />}
          {showAi && (
            <DropdownMenuItem className="gap-2" onSelect={() => setShowAiConnect(true)}>
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              {t('settings.aiEdit')}
            </DropdownMenuItem>
          )}
          {showShortcuts && (
            <DropdownMenuItem className="gap-2" onSelect={onOpenShortcuts}>
              <Keyboard className="h-4 w-4" aria-hidden="true" />
              {t('shortcuts.title')}
              <DropdownMenuShortcut aria-hidden="true">?</DropdownMenuShortcut>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {AiConnectDialog && aiSession && (
        <AiConnectDialog open={showAiConnect} onOpenChange={setShowAiConnect} session={aiSession} />
      )}
    </>
  );
};
