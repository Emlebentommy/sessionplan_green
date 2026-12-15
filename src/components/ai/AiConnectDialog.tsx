/**
 * AiConnectDialog — "Mit KI verbinden (MCP)": how to connect Claude, ChatGPT
 * or another AI assistant to this account. Shows the server address (from
 * `GET /api/me/mcp`) with a copy button, short instructions per app and a
 * link to the settings tab "KI & MCP" (connected apps, tokens).
 *
 * Opened from the dashboard ("Neue Session" → "Mit KI erstellen …") and from
 * the planner sidebar ("Mit KI bearbeiten …"); in the planner it also offers a
 * ready prompt that names the open session by its link (the MCP tools accept
 * links). Dialog on desktop, drawer on phones. Only offered while MCP is on
 * (`auth/state.mcp.enabled`); a 404 still explains that it is off.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Check, ClipboardCopy, Loader2, RotateCw, Settings2, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/primitives/button';
import { Label } from '@/components/primitives/label';
import { Textarea } from '@/components/primitives/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/primitives/dialog';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/primitives/drawer';
import { FormMessage } from '@/components/auth/AuthFormFields';
import { CopyField } from '@/components/settings/SettingsParts';
import { useBranding } from '@/contexts/AuthContext';
import { useCopiedState } from '@/hooks/useCopiedState';
import { useIsMobile } from '@/hooks/use-mobile';
import { ApiError } from '@/lib/api/client';
import { getMcpOverview } from '@/lib/api/mcp';
import { copyToClipboard } from '@/lib/clipboard';
import { absoluteUrl, sessionPath, settingsPath } from '@/lib/routes';
import { McpClientInstructions } from './McpClientInstructions';

export interface AiConnectSession {
  id: string;
  /** Title as shown in the planner. */
  title: string;
}

export interface AiConnectDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Planner: the open session, for a ready prompt. */
  session?: AiConnectSession | null;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; serverUrl: string }
  | { status: 'disabled' }
  | { status: 'error' };

/** Read-only multi-line text with a copy button (the session prompt). */
function CopyText({ id, label, value, hint }: { id: string; label: string; value: string; hint?: string }) {
  const { t } = useTranslation('account');
  const [copied, markCopied] = useCopiedState();
  const handleCopy = async () => {
    if (await copyToClipboard(value)) markCopied();
    else toast.error(t('common.copyFailed'));
  };
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        readOnly
        value={value}
        rows={3}
        onFocus={(event) => event.target.select()}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="resize-none text-sm"
      />
      {hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
      <Button type="button" size="sm" variant={copied ? 'default' : 'secondary'} onClick={() => void handleCopy()}>
        {copied ? <Check aria-hidden="true" /> : <ClipboardCopy aria-hidden="true" />}
        {copied ? t('common.copied') : t('common.copy')}
      </Button>
      <span className="sr-only" aria-live="polite">{copied ? t('common.copied') : ''}</span>
    </div>
  );
}

export function AiConnectDialog({ open, onOpenChange, session }: AiConnectDialogProps) {
  const { t } = useTranslation('ai');
  const { appName } = useBranding();
  const isMobile = useIsMobile();
  const promptId = useId();
  const serverId = useId();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const controllerRef = useRef<AbortController | null>(null);
  const loadedRef = useRef(false);

  const load = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ status: 'loading' });
    try {
      const overview = await getMcpOverview({ signal: controller.signal });
      if (controller.signal.aborted) return;
      loadedRef.current = true;
      setState({ status: 'ready', serverUrl: overview.serverUrl });
    } catch (error) {
      if (controller.signal.aborted) return;
      setState({ status: error instanceof ApiError && error.status === 404 ? 'disabled' : 'error' });
    }
  }, []);

  // Load when the dialog first opens (again after a failure): the address only changes with the server setup.
  useEffect(() => {
    if (open && !loadedRef.current) void load();
  }, [open, load]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const description = session ? t('connect.sessionDescription', { appName }) : t('connect.description', { appName });

  let body: ReactNode;
  if (state.status === 'loading') {
    body = (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {t('connect.loading')}
      </p>
    );
  } else if (state.status === 'disabled') {
    body = <FormMessage tone="info">{t('connect.disabled')}</FormMessage>;
  } else if (state.status === 'error') {
    body = (
      <FormMessage>
        <div className="flex flex-wrap items-center gap-3">
          <span>{t('connect.loadFailed')}</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            <RotateCw aria-hidden="true" />
            {t('consent.retry')}
          </Button>
        </div>
      </FormMessage>
    );
  } else {
    body = (
      <div className="space-y-6">
        <CopyField id={serverId} label={t('server.label')} value={state.serverUrl} hint={t('server.hint')} />
        <McpClientInstructions serverUrl={state.serverUrl} />
      </div>
    );
  }

  const content = (
    <div className="space-y-6">
      {!session && (
        <blockquote className="border-l-2 border-primary/50 pl-3 text-sm italic text-muted-foreground">
          {t('connect.example', { appName })}
        </blockquote>
      )}
      {session && (
        <CopyText
          id={promptId}
          label={t('connect.sessionPromptLabel')}
          hint={t('connect.sessionPromptHint')}
          value={t('connect.sessionPrompt', { appName, title: session.title, url: absoluteUrl(sessionPath(session.id)) })}
        />
      )}
      {body}
      {state.status !== 'disabled' && (
        <Button asChild variant="outline" className="w-full sm:w-auto">
          <Link to={settingsPath('ai')} onClick={() => onOpenChange(false)}>
            <Settings2 aria-hidden="true" />
            {t('connect.manage')}
          </Link>
        </Button>
      )}
    </div>
  );

  const title = (
    <>
      <Sparkles className="h-5 w-5 text-primary-text" aria-hidden="true" />
      {t('connect.title')}
    </>
  );

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent className="max-h-[92dvh]">
          <DrawerHeader className="text-left">
            <DrawerTitle className="flex items-center gap-2">{title}</DrawerTitle>
            <DrawerDescription>{description}</DrawerDescription>
          </DrawerHeader>
          <div className="overflow-y-auto px-4 pb-6">{content}</div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col overflow-hidden p-0">
        <DialogHeader className="px-6 pb-2 pt-6">
          <DialogTitle className="flex items-center gap-2">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-6 pb-6">{content}</div>
      </DialogContent>
    </Dialog>
  );
}
