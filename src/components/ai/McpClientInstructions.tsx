/**
 * McpClientInstructions — step-by-step instructions for connecting an AI app
 * to this server via MCP, as tabs: Claude (claude.ai connectors, also used by
 * Claude Desktop and the apps), ChatGPT, Claude Code and other clients.
 *
 * Used by the "Mit KI verbinden" dialog and the settings tab "KI & MCP".
 */
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Info } from 'lucide-react';
import { useBranding } from '@/contexts/AuthContext';
import { Label } from '@/components/primitives/label';
import { Switch } from '@/components/primitives/switch';
import { CopyField } from '@/components/settings/SettingsParts';
import { cn } from '@/lib/utils';
import { AiRichText } from './AiRichText';
import { CLAUDE_CODE_LOGIN_COMMAND, claudeCodeCommand } from './mcpConnect';

const CLAUDE_CONNECTORS_URL = 'https://claude.ai/customize/connectors';
const CHATGPT_PLUGINS_URL = 'https://chatgpt.com/plugins';

const MCP_CLIENTS = ['claude', 'chatgpt', 'claudeCode', 'other'] as const;
export type McpClientId = (typeof MCP_CLIENTS)[number];

interface McpClientInstructionsProps {
  /** The MCP endpoint from `GET /api/me/mcp`. */
  serverUrl: string;
  /** Tab shown first (default Claude). */
  initialClient?: McpClientId;
  className?: string;
}

function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' }) {
  const Icon = tone === 'warning' ? AlertTriangle : Info;
  return (
    <p
      className={cn(
        'flex gap-2 rounded-md p-3 text-sm',
        tone === 'warning' ? 'bg-warning/10 text-foreground' : 'bg-muted/60 text-muted-foreground',
      )}
    >
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', tone === 'warning' && 'text-warning-text')} aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

function Steps({ steps }: { steps: ReactNode[] }) {
  return (
    <ol className="list-decimal space-y-1.5 pl-5 text-sm marker:text-muted-foreground">
      {steps.map((step, index) => (
        <li key={index} className="pl-1">{step}</li>
      ))}
    </ol>
  );
}

export function McpClientInstructions({ serverUrl, initialClient = 'claude', className }: McpClientInstructionsProps) {
  const { t } = useTranslation('ai');
  const { appName } = useBranding();
  const [active, setActive] = useState<McpClientId>(initialClient);
  const [userScope, setUserScope] = useState(false);
  const baseId = useId();
  const tabRefs = useRef<Partial<Record<McpClientId, HTMLButtonElement | null>>>({});
  const tabId = (client: McpClientId) => `${baseId}-tab-${client}`;
  const panelId = (client: McpClientId) => `${baseId}-panel-${client}`;

  // Tabs pattern (WAI-ARIA APG): arrow keys move between tabs and show them.
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = MCP_CLIENTS.indexOf(active);
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % MCP_CLIENTS.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + MCP_CLIENTS.length) % MCP_CLIENTS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = MCP_CLIENTS.length - 1;
    if (next === null) return;
    event.preventDefault();
    const client = MCP_CLIENTS[next];
    setActive(client);
    tabRefs.current[client]?.focus();
  };

  const tokenPlaceholder = t('clients.claudeCode.tokenPlaceholder');

  const panel = (client: McpClientId) => {
    switch (client) {
      case 'claude':
        return (
          <>
            <Steps
              steps={[1, 2, 3, 4].map((n) => (
                <AiRichText i18nKey={`clients.claude.step${n}`} values={{ appName }} href={CLAUDE_CONNECTORS_URL} />
              ))}
            />
            <Note><AiRichText i18nKey="clients.claude.note" /></Note>
            <p className="text-sm text-muted-foreground"><AiRichText i18nKey="clients.claude.tokenNote" /></p>
          </>
        );
      case 'chatgpt':
        return (
          <>
            <Note tone="warning">{t('clients.chatgpt.planNote')}</Note>
            <Steps
              steps={[1, 2, 3, 4, 5].map((n) => (
                <AiRichText i18nKey={`clients.chatgpt.step${n}`} values={{ appName }} href={CHATGPT_PLUGINS_URL} />
              ))}
            />
            <p className="text-sm text-muted-foreground">{t('clients.chatgpt.tokenNote')}</p>
          </>
        );
      case 'claudeCode':
        return (
          <>
            <div className="flex items-start justify-between gap-4 rounded-md border p-3">
              <div className="min-w-0 space-y-0.5">
                <Label htmlFor={`${baseId}-cc-scope`} className="cursor-pointer">{t('clients.claudeCode.scopeLabel')}</Label>
                <p id={`${baseId}-cc-scope-hint`} className="text-sm text-muted-foreground">
                  <AiRichText i18nKey="clients.claudeCode.scopeHint" />
                </p>
              </div>
              <Switch
                id={`${baseId}-cc-scope`}
                checked={userScope}
                onCheckedChange={setUserScope}
                aria-describedby={`${baseId}-cc-scope-hint`}
                className="mt-0.5 shrink-0"
              />
            </div>
            <ol className="list-decimal space-y-3 pl-5 text-sm marker:text-muted-foreground">
              <li className="space-y-2 pl-1">
                <span>{t('clients.claudeCode.step1')}</span>
                <CopyField
                  id={`${baseId}-cc-command`}
                  label={t('clients.claudeCode.commandLabel')}
                  value={claudeCodeCommand(serverUrl, undefined, { userScope })}
                />
              </li>
              <li className="space-y-2 pl-1">
                <span><AiRichText i18nKey="clients.claudeCode.step2" /></span>
                <CopyField id={`${baseId}-cc-login`} label={t('clients.claudeCode.loginCommandLabel')} value={CLAUDE_CODE_LOGIN_COMMAND} />
              </li>
              <li className="pl-1">{t('clients.claudeCode.step3')}</li>
            </ol>
            <div className="space-y-2">
              <p className="text-sm font-medium">{t('clients.claudeCode.tokenTitle')}</p>
              <CopyField
                id={`${baseId}-cc-token-command`}
                label={t('clients.claudeCode.tokenCommandLabel')}
                value={claudeCodeCommand(serverUrl, tokenPlaceholder, { userScope })}
              />
              <Note tone="warning"><AiRichText i18nKey="clients.claudeCode.tokenWarning" /></Note>
            </div>
          </>
        );
      case 'other':
        return <p className="text-sm"><AiRichText i18nKey="clients.other.text" /></p>;
    }
  };

  return (
    <div className={cn('space-y-4', className)}>
      <div
        role="tablist"
        aria-label={t('clients.label')}
        // Two rows on narrow screens: a scrolling row cut the last tab off ("Ander…") without a hint.
        className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1 sm:flex sm:flex-wrap"
      >
        {MCP_CLIENTS.map((client) => {
          const selected = client === active;
          return (
            <button
              key={client}
              ref={(element) => {
                tabRefs.current[client] = element;
              }}
              type="button"
              role="tab"
              id={tabId(client)}
              aria-selected={selected}
              aria-controls={panelId(client)}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(client)}
              onKeyDown={handleKeyDown}
              className={cn(
                'ui-focus min-h-9 rounded-sm px-3 text-sm font-medium transition-colors sm:shrink-0',
                selected ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t(`clients.${client}.tab`)}
            </button>
          );
        })}
      </div>
      {MCP_CLIENTS.map((client) => (
        <div
          key={client}
          role="tabpanel"
          id={panelId(client)}
          aria-labelledby={tabId(client)}
          hidden={client !== active}
          tabIndex={0}
          className="ui-focus space-y-4 rounded-sm"
        >
          {client === active && (
            <>
              <p className="text-sm font-semibold">{t(`clients.${client}.title`)}</p>
              {panel(client)}
            </>
          )}
        </div>
      ))}
    </div>
  );
}
