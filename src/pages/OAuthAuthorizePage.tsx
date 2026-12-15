/**
 * `/oauth/authorize` – consent page of the AI connection (the OAuth
 * authorization endpoint). An AI app (Claude, ChatGPT, Claude Code …) sends
 * the browser here with its authorization request in the query.
 *
 * - Login required (RequireAuth in App.tsx): without a login the person goes
 *   to `/login?next=/oauth/authorize?<query>` and comes back with the full query.
 * - `GET /api/oauth/consent?<query>` checks the request (the raw query is
 *   passed on unchanged) and returns app, redirect address and scopes.
 * - "Erlauben" / "Abbrechen" → `POST /api/oauth/consent` → `redirectTo`, then
 *   `window.location.assign(redirectTo)`: a navigation, so the CSP
 *   `form-action 'self'` does not apply (a form POST + 302 to another host would be blocked).
 * - Error states: unknown app or unregistered redirect (no way back, never
 *   redirect), faulty request ("Zurück zur App" sends the error to the app),
 *   app metadata unavailable / rate limit / network (retry), MCP off.
 * - The page refuses to work inside a frame (consent must not be clickjacked).
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  Loader2,
  MonitorSmartphone,
  RotateCw,
  ShieldAlert,
  ShieldQuestion,
} from 'lucide-react';
import { Badge } from '@/components/primitives/badge';
import { Button } from '@/components/primitives/button';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { FormMessage, PasswordField } from '@/components/auth/AuthFormFields';
import { describeAuthError } from '@/components/auth/authFormUtils';
import { OptionGroup } from '@/components/settings/SettingsParts';
import { useAuth } from '@/contexts/AuthContext';
import { usePageTitle } from '@/hooks/usePageTitle';
import { ApiError } from '@/lib/api/client';
import {
  authorizeQuery,
  consentProblemOf,
  getConsent,
  isSafeRedirect,
  postConsent,
  type ConsentProblem,
} from '@/lib/api/mcp';
import type { McpScope, OAuthConsentInfo } from '@/lib/api/types';
import { navigateToExternalUrl } from '@/lib/externalNavigation';
import { ROUTES, settingsPath } from '@/lib/routes';

type Access = 'read' | 'write';

type PageState =
  | { status: 'loading' }
  | { status: 'ready'; info: OAuthConsentInfo }
  | { status: 'problem'; problem: ConsentProblem | { kind: 'noRequest' } | { kind: 'framed' } };

const SCOPES: Record<Access, McpScope[]> = {
  read: ['sessions:read'],
  write: ['sessions:read', 'sessions:write'],
};

const isFramed = (): boolean => {
  try {
    return window.self !== window.top;
  } catch {
    // A cross-origin parent throws on access: framed.
    return true;
  }
};

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export default function OAuthAuthorizePage() {
  const { t } = useTranslation('ai');
  const { t: tAuth } = useTranslation('auth');
  const { branding, mcp, user } = useAuth();
  const appName = branding.appName;
  const location = useLocation();
  const query = authorizeQuery(location.search);
  usePageTitle(t('consent.pageTitle'));

  const [state, setState] = useState<PageState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [access, setAccess] = useState<Access>('write');
  const [submitting, setSubmitting] = useState<'allow' | 'deny' | null>(null);
  const [redirectingTo, setRedirectingTo] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Allowing needs a login younger than 10 minutes or the current password (like adding a passkey).
  const [needPassword, setNeedPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | undefined>(undefined);
  const alertRef = useRef<HTMLDivElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isFramed()) {
      setState({ status: 'problem', problem: { kind: 'framed' } });
      return;
    }
    if (!mcp.enabled) {
      setState({ status: 'problem', problem: { kind: 'disabled' } });
      return;
    }
    if (query === '') {
      setState({ status: 'problem', problem: { kind: 'noRequest' } });
      return;
    }
    const controller = new AbortController();
    setState({ status: 'loading' });
    getConsent(query, { signal: controller.signal }).then(
      (info) => {
        if (controller.signal.aborted) return;
        const writeRequested = info.scopes.some((entry) => entry.scope === 'sessions:write' && entry.requested);
        setAccess(writeRequested ? 'write' : 'read');
        setNeedPassword(info.reauthRequired === true);
        setState({ status: 'ready', info });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // A lost login is handled by the app (login page with ?next=… and back here).
        if (error instanceof ApiError && error.status === 401) return;
        setState({ status: 'problem', problem: consentProblemOf(error) });
      },
    );
    return () => controller.abort();
  }, [query, mcp.enabled, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  // Offline is fixed by coming back online: try again on its own.
  const offline = state.status === 'problem' && state.problem.kind === 'failed' && state.problem.offline;
  useEffect(() => {
    if (!offline) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [offline, retry]);

  const decide = async (decision: 'allow' | 'deny') => {
    if (submitting || redirectingTo) return;
    setSubmitError(null);
    setPasswordError(undefined);
    if (decision === 'allow' && needPassword && password === '') {
      setPasswordError(t('consent.passwordRequired'));
      passwordRef.current?.focus();
      return;
    }
    setSubmitting(decision);
    try {
      const redirectTo = await postConsent({
        query,
        decision,
        ...(decision === 'allow' ? { scopes: SCOPES[access] } : {}),
        ...(decision === 'allow' && needPassword ? { currentPassword: password } : {}),
      });
      if (!isSafeRedirect(redirectTo)) throw new Error('unsafe redirect');
      setRedirectingTo(redirectTo);
      navigateToExternalUrl(redirectTo);
    } catch (error) {
      setSubmitting(null);
      let message = t('consent.submitFailed');
      if (error instanceof ApiError) {
        // A lost login is handled by the app (login page with ?next=… and back here).
        if (error.status === 401) return;
        const problem = consentProblemOf(error);
        // 422 `validation` (e.g. no scope) keeps the form; a request that turned out to be invalid
        // (422 `oauth_request`, 400) or MCP switched off (404) is shown instead of the form.
        const fieldError = error.body?.error === 'validation';
        if (!fieldError && problem.kind !== 'failed' && problem.kind !== 'rateLimited') {
          setState({ status: 'problem', problem });
          return;
        }
        if (fieldError) {
          const described = describeAuthError(error, tAuth, { shownFields: ['currentPassword'] });
          if (described.fields.currentPassword) {
            // Also when the login got older than 10 minutes while the page was open.
            setNeedPassword(true);
            setPasswordError(described.fields.currentPassword);
            requestAnimationFrame(() => passwordRef.current?.focus());
            return;
          }
          if (described.message) message = described.message;
        } else if (problem.kind === 'rateLimited') {
          message = problem.minutes
            ? t('consent.errors.rateLimited.textMinutes', { count: problem.minutes })
            : t('consent.errors.rateLimited.text');
        } else if (problem.kind === 'failed' && problem.offline) {
          message = t('consent.errors.failed.offline');
        }
      }
      setSubmitError(message);
      requestAnimationFrame(() => alertRef.current?.focus());
    }
  };

  if (state.status === 'loading') {
    return (
      <AuthLayout title={t('consent.title', { appName })}>
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {t('consent.loading')}
        </p>
      </AuthLayout>
    );
  }

  if (state.status === 'problem') {
    return <ConsentProblemView problem={state.problem} appName={appName} onRetry={retry} />;
  }

  const { info } = state;
  const requested = (scope: McpScope) => info.scopes.some((entry) => entry.scope === scope && entry.requested);
  const canWrite = requested('sessions:write');
  const displayName = info.client.verifiedLabel ?? info.client.name;
  const busy = submitting !== null || redirectingTo !== null;
  const handleAllow = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void decide('allow');
  };

  return (
    <AuthLayout
      title={t('consent.title', { appName })}
      footer={
        <p>
          {t('consent.revokeHint')}{' '}
          <Link to={settingsPath('ai')} className="ui-focus rounded-sm font-medium text-primary-text underline underline-offset-4">
            {t('consent.toSettings')}
          </Link>
        </p>
      }
    >
      <div className="space-y-5">
        <div className="space-y-2">
          <p className="text-base">
            <strong className="font-semibold [overflow-wrap:anywhere]">{displayName}</strong>{' '}
            {t('consent.wantsAccess', { appName })}
          </p>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {info.client.verified ? (
              <Badge variant="secondary" className="gap-1">
                <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {t('consent.verified')}
              </Badge>
            ) : (
              <Badge variant="outline" className="gap-1">
                <ShieldQuestion className="h-3.5 w-3.5" aria-hidden="true" />
                {t('consent.unverified')}
              </Badge>
            )}
            {info.client.host && <span className="[overflow-wrap:anywhere]">{info.client.host}</span>}
          </div>
          {info.client.verified && info.client.name && info.client.name !== displayName && (
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t('consent.selfDeclared', { name: info.client.name })}</p>
          )}
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {t('consent.signedInAs', { name: info.user.name, email: info.user.email })}
          </p>
        </div>

        {!info.client.verified && (
          <Warning icon={ShieldAlert}>{t('consent.unverifiedWarning', { appName, name: info.client.name })}</Warning>
        )}
        {info.redirect.loopback && (
          <Warning icon={MonitorSmartphone}>{t('consent.loopbackWarning', { host: info.redirect.host })}</Warning>
        )}

        {canWrite ? (
          <OptionGroup<Access>
            label={t('consent.permissions')}
            value={access}
            onChange={setAccess}
            options={[
              { value: 'read', label: t('consent.readLabel'), description: t('consent.readDescription'), disabled: busy },
              { value: 'write', label: t('consent.writeLabel'), description: t('consent.writeDescription'), disabled: busy },
            ]}
          />
        ) : (
          <div className="space-y-1">
            <p className="text-sm font-medium">{t('consent.permissions')}</p>
            <ul className="list-disc pl-5 text-sm">
              <li>
                {t('consent.readLabel')}
                <span className="block text-muted-foreground">{t('consent.readDescription')}</span>
              </li>
            </ul>
          </div>
        )}

        <div className="space-y-1 text-sm">
          <p className="text-muted-foreground">{t('consent.redirectTo')}</p>
          <p className="font-semibold [overflow-wrap:anywhere]">{info.redirect.host}</p>
          <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{info.redirect.uri}</p>
        </div>

        <form noValidate onSubmit={handleAllow} className="space-y-5">
          {needPassword && (
            <>
              {/* Lets password managers fill in the password of this account. */}
              <input type="text" name="username" autoComplete="username" value={user?.email ?? ''} readOnly hidden />
              <PasswordField
                ref={passwordRef}
                id="consent-password"
                label={t('consent.password')}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                hint={t('consent.passwordHint')}
                error={passwordError}
                disabled={busy}
              />
            </>
          )}

          {submitError && <FormMessage ref={alertRef}>{submitError}</FormMessage>}
          {redirectingTo && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              {t('consent.redirecting', { host: hostOf(redirectingTo) })}
            </p>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" disabled={busy} aria-busy={submitting === 'deny' || undefined} onClick={() => void decide('deny')}>
              {submitting === 'deny' && <Loader2 className="animate-spin" aria-hidden="true" />}
              {t('consent.deny')}
            </Button>
            <Button type="submit" disabled={busy} aria-busy={submitting === 'allow' || undefined}>
              {submitting === 'allow' && <Loader2 className="animate-spin" aria-hidden="true" />}
              {t('consent.allow')}
            </Button>
          </div>
        </form>
      </div>
    </AuthLayout>
  );
}

function Warning({ icon: Icon, children }: { icon: typeof AlertTriangle; children: ReactNode }) {
  return (
    <div className="flex gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" aria-hidden="true" />
      <p>{children}</p>
    </div>
  );
}

type ProblemKind = ConsentProblem['kind'] | 'noRequest' | 'framed';

function ConsentProblemView({
  problem,
  appName,
  onRetry,
}: {
  problem: ConsentProblem | { kind: 'noRequest' } | { kind: 'framed' };
  appName: string;
  onRetry(): void;
}) {
  const { t } = useTranslation('ai');
  const kind: ProblemKind = problem.kind;
  const canRetry = kind === 'clientUnavailable' || kind === 'rateLimited' || kind === 'failed';

  let title: string;
  let text: string;
  let extra: string | null = null;
  switch (problem.kind) {
    case 'framed':
      title = t('consent.pageTitle');
      text = t('consent.framed');
      break;
    case 'requestError': {
      title = t('consent.errors.requestError.title');
      const known = ['invalid_request', 'unsupported_response_type', 'invalid_target'];
      text = t(`consent.errors.requestError.${known.includes(problem.oauthError) ? problem.oauthError : 'other'}`, { appName });
      if (problem.redirectTo) extra = t('consent.errors.requestError.backHint', { host: hostOf(problem.redirectTo) });
      break;
    }
    case 'rateLimited':
      title = t('consent.errors.rateLimited.title');
      text = problem.minutes
        ? t('consent.errors.rateLimited.textMinutes', { count: problem.minutes })
        : t('consent.errors.rateLimited.text');
      break;
    case 'failed':
      title = t('consent.errors.failed.title');
      text = problem.offline ? t('consent.errors.failed.offline') : t('consent.errors.failed.text');
      break;
    default:
      title = t(`consent.errors.${problem.kind}.title`);
      text = t(`consent.errors.${problem.kind}.text`, { appName });
  }

  const backTo = problem.kind === 'requestError' ? problem.redirectTo : null;

  return (
    <AuthLayout title={title}>
      <div className="space-y-5">
        <div role="alert" className="flex gap-2 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" aria-hidden="true" />
          <div className="space-y-2">
            <p>{text}</p>
            {extra && <p className="text-muted-foreground">{extra}</p>}
          </div>
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button asChild variant={canRetry || backTo ? 'outline' : 'default'}>
            <Link to={kind === 'noRequest' ? settingsPath('ai') : ROUTES.dashboard}>
              {kind === 'noRequest' ? t('consent.toSettings') : t('consent.toOverview')}
            </Link>
          </Button>
          {canRetry && (
            <Button type="button" onClick={onRetry}>
              <RotateCw aria-hidden="true" />
              {t('consent.retry')}
            </Button>
          )}
          {backTo && (
            <Button type="button" onClick={() => navigateToExternalUrl(backTo)}>
              <ArrowLeft aria-hidden="true" />
              <span className="[overflow-wrap:anywhere]">{t('consent.backToHost', { host: hostOf(backTo) })}</span>
            </Button>
          )}
        </div>
      </div>
    </AuthLayout>
  );
}
