/**
 * Settings tab "KI & MCP" (`/settings/ai`): connect AI assistants such as
 * Claude or ChatGPT via MCP. Shows the server address with a copy button,
 * instructions per app, the connected apps (OAuth grants, can be
 * disconnected) and the personal access tokens (create – the secret is shown
 * once –, list, revoke). Data: `GET /api/me/mcp` and friends (src/lib/api/mcp.ts).
 *
 * The tab only exists while the AI connection is on (`auth/state.mcp`); a 404
 * of the overview still explains that it is off.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, Loader2, RotateCw, Trash2, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/primitives/badge';
import { Button } from '@/components/primitives/button';
import { FormMessage } from '@/components/auth/AuthFormFields';
import { AiRichText } from '@/components/ai/AiRichText';
import { McpClientInstructions } from '@/components/ai/McpClientInstructions';
import { useBranding } from '@/contexts/AuthContext';
import { useLocale } from '@/contexts/LocaleContext';
import { ApiError } from '@/lib/api/client';
import { getMcpOverview, revokeConnection, revokeToken } from '@/lib/api/mcp';
import type { McpConnection, McpOverview, McpScope, McpToken } from '@/lib/api/types';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { DEFAULT_TOKEN_EXPIRY_DAYS } from '@/components/ai/mcpConnect';
import { CreateTokenDialog } from './CreateTokenDialog';
import { CopyField, SettingsCard, SettingsSection } from './SettingsParts';
import { errorMessage, formatDateTime } from './settingsUtils';

type LoadStatus = 'loading' | 'ready' | 'disabled' | 'error';

/** Fallback when the server names no limit. */
const DEFAULT_MAX_TOKENS = 20;

/** "Lesen & bearbeiten" when write access is included, else "Lesen". */
const accessKey = (scopes: McpScope[]): 'scopes.write' | 'scopes.read' =>
  scopes.includes('sessions:write') ? 'scopes.write' : 'scopes.read';

function useMcpOverview() {
  const [data, setData] = useState<McpOverview | null>(null);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const controllerRef = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setStatus('loading');
    try {
      const overview = await getMcpOverview({ signal: controller.signal });
      if (controller.signal.aborted) return;
      setData(overview);
      setStatus('ready');
    } catch (error) {
      if (controller.signal.aborted) return;
      setStatus(error instanceof ApiError && error.status === 404 ? 'disabled' : 'error');
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => controllerRef.current?.abort();
  }, [reload]);

  return { data, setData, status, reload };
}

export function AiSettings() {
  const { t } = useTranslation('ai');
  const { t: tAccount } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { appName } = useBranding();
  const { dateLocale } = useLocale();
  const { data, setData, status, reload } = useMcpOverview();
  const [creating, setCreating] = useState(false);
  const [toDisconnect, setToDisconnect] = useState<McpConnection | null>(null);
  const [toRevoke, setToRevoke] = useState<McpToken | null>(null);
  // After a row is removed its button is gone: the focus moves to a stable place instead of <body>.
  const [refocus, setRefocus] = useState<'connections' | 'tokens' | null>(null);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const connectionsHeadingRef = useRef<HTMLHeadingElement>(null);
  const tokensHeadingRef = useRef<HTMLHeadingElement>(null);
  const now = Date.now();

  useEffect(() => {
    if (!refocus) return;
    if (refocus === 'connections') connectionsHeadingRef.current?.focus();
    else if (createButtonRef.current && !createButtonRef.current.disabled) createButtonRef.current.focus();
    else tokensHeadingRef.current?.focus();
    setRefocus(null);
  }, [refocus, data]);

  const date = (iso: string | null) => formatDateTime(iso, dateLocale);
  const dateTime = (iso: string | null) => formatDateTime(iso, dateLocale, true);

  const removeConnection = (id: number) => {
    setData((current) => (current ? { ...current, connections: current.connections.filter((entry) => entry.id !== id) } : current));
    setRefocus('connections');
  };
  const removeToken = (id: number) => {
    setData((current) => (current ? { ...current, tokens: current.tokens.filter((entry) => entry.id !== id) } : current));
    setRefocus('tokens');
  };

  const confirmDisconnect = async () => {
    const connection = toDisconnect;
    setToDisconnect(null);
    if (!connection) return;
    try {
      await revokeConnection(connection.id);
      removeConnection(connection.id);
      toast.success(t('connections.disconnected', { name: connection.name }));
    } catch (error) {
      // Already gone (e.g. disconnected in another tab): the list just catches up.
      if (error instanceof ApiError && error.status === 404) removeConnection(connection.id);
      else toast.error(errorMessage(error, tAuth));
    }
  };

  const confirmRevoke = async () => {
    const token = toRevoke;
    setToRevoke(null);
    if (!token) return;
    try {
      await revokeToken(token.id);
      removeToken(token.id);
      toast.success(t('tokens.revoked', { name: token.name }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) removeToken(token.id);
      else toast.error(errorMessage(error, tAuth));
    }
  };

  const maxTokens = data?.limits?.maxTokens ?? DEFAULT_MAX_TOKENS;
  const limitReached = (data?.tokens.length ?? 0) >= maxTokens;

  return (
    <SettingsSection title={t('settings.title')} description={t('settings.description')}>
      {status === 'loading' && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {tAccount('common.loading')}
        </p>
      )}
      {status === 'error' && (
        <FormMessage>
          <div className="flex flex-wrap items-center gap-3">
            <span>{tAccount('common.loadFailed')}</span>
            <Button size="sm" variant="outline" onClick={() => void reload()}>
              <RotateCw aria-hidden="true" />
              {tAccount('common.retry')}
            </Button>
          </div>
        </FormMessage>
      )}
      {status === 'disabled' && <FormMessage tone="info">{t('settings.disabled', { appName })}</FormMessage>}

      {status === 'ready' && data && (
        <>
          <SettingsCard title={t('server.title')}>
            <CopyField id="mcp-server-url" label={t('server.label')} value={data.serverUrl} hint={t('server.hint')} />
          </SettingsCard>

          <SettingsCard title={t('settings.howTo')}>
            <McpClientInstructions serverUrl={data.serverUrl} />
          </SettingsCard>

          <SettingsCard title={t('connections.title')} description={t('connections.description')} headingRef={connectionsHeadingRef}>
            {data.connections.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('connections.empty')}</p>
            ) : (
              <ul className="divide-y" aria-label={t('connections.title')}>
                {data.connections.map((connection) => (
                  <li key={connection.id} className="flex items-start gap-3 py-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium [overflow-wrap:anywhere]">{connection.name}</span>
                        <Badge variant={connection.verified ? 'secondary' : 'outline'}>
                          {t(connection.verified ? 'connections.verified' : 'connections.unverified')}
                        </Badge>
                        <Badge variant="outline">{t(accessKey(connection.scopes))}</Badge>
                      </div>
                      {connection.clientHost && (
                        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{connection.clientHost}</p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        {t('connections.connectedAt', { date: date(connection.createdAt) })}
                        {' · '}
                        {connection.lastUsedAt
                          ? t('connections.lastUsed', { date: dateTime(connection.lastUsedAt) })
                          : t('connections.neverUsed')}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setToDisconnect(connection)}
                      className="shrink-0 text-destructive-text"
                      aria-label={t('connections.disconnectFor', { name: connection.name })}
                    >
                      <Unplug aria-hidden="true" />
                      <span className="hidden sm:inline">{t('connections.disconnect')}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </SettingsCard>

          <SettingsCard title={t('tokens.title')} description={<AiRichText i18nKey="tokens.description" />} headingRef={tokensHeadingRef}>
            <div className="space-y-4">
              <div className="space-y-2">
                <Button
                  ref={createButtonRef}
                  onClick={() => setCreating(true)}
                  disabled={limitReached}
                  aria-describedby={limitReached ? 'mcp-token-limit' : undefined}
                >
                  <KeyRound aria-hidden="true" />
                  {t('tokens.create')}
                </Button>
                {limitReached && (
                  <p id="mcp-token-limit" className="text-sm text-muted-foreground">{t('tokens.limitReached', { max: maxTokens })}</p>
                )}
              </div>
              {data.tokens.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('tokens.empty')}</p>
              ) : (
                <ul className="divide-y border-t" aria-label={t('tokens.title')}>
                  {data.tokens.map((token) => {
                    const expired = new Date(token.expiresAt).getTime() <= now;
                    return (
                      <li key={token.id} className="flex items-start gap-3 py-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium [overflow-wrap:anywhere]">{token.name}</span>
                            <Badge variant="outline">{t(accessKey(token.scopes))}</Badge>
                            {expired && <Badge variant="secondary">{t('tokens.expired', { date: date(token.expiresAt) })}</Badge>}
                          </div>
                          {token.hint && <p className="font-mono text-xs text-muted-foreground">{`${token.hint}…`}</p>}
                          <p className="text-xs text-muted-foreground">
                            {!expired && <>{t('tokens.expiresAt', { date: date(token.expiresAt) })}{' · '}</>}
                            {t('tokens.createdAt', { date: date(token.createdAt) })}
                            {' · '}
                            {token.lastUsedAt
                              ? t('tokens.lastUsed', { date: dateTime(token.lastUsedAt) })
                              : t('tokens.neverUsed')}
                          </p>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setToRevoke(token)}
                          className="shrink-0 text-destructive-text"
                          aria-label={t('tokens.revokeFor', { name: token.name })}
                        >
                          <Trash2 aria-hidden="true" />
                          <span className="hidden sm:inline">{t('tokens.revoke')}</span>
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </SettingsCard>

          <CreateTokenDialog
            open={creating}
            onOpenChange={(open) => {
              setCreating(open);
              // The 20th token disables "Token erstellen": the dialog cannot return the focus there.
              if (!open && createButtonRef.current?.disabled) setRefocus('tokens');
            }}
            serverUrl={data.serverUrl}
            expiryOptions={data.limits?.expiresInDays ?? DEFAULT_TOKEN_EXPIRY_DAYS}
            defaultExpiry={data.limits?.defaultExpiresInDays}
            reauthRequired={data.reauthRequired ?? false}
            onCreated={(token) => setData((current) => (current ? { ...current, tokens: [token, ...current.tokens] } : current))}
          />
        </>
      )}

      <ConfirmDialog
        open={toDisconnect !== null}
        onOpenChange={(open) => !open && setToDisconnect(null)}
        title={t('connections.confirmTitle', { name: toDisconnect?.name ?? '' })}
        description={t('connections.confirmText')}
        confirmLabel={t('connections.disconnect')}
        cancelLabel={tAccount('common.cancel')}
        onConfirm={() => void confirmDisconnect()}
      />
      <ConfirmDialog
        open={toRevoke !== null}
        onOpenChange={(open) => !open && setToRevoke(null)}
        title={t('tokens.confirmTitle', { name: toRevoke?.name ?? '' })}
        description={t('tokens.confirmText')}
        confirmLabel={t('tokens.revoke')}
        cancelLabel={tAccount('common.cancel')}
        onConfirm={() => void confirmRevoke()}
      />
    </SettingsSection>
  );
}
