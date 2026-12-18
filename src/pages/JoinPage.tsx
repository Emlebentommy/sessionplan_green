/**
 * JoinPage — `/join/:token`: redeems an edit-by-link token
 * (`POST /api/join/{token}`, the person gets `edit`; nothing changes for the
 * owner) and opens the session in its place. A link that was turned off or
 * replaced shows an explanation; connection trouble offers another try.
 * A lost login is handled by the app (login page with `?next=`).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CloudOff, LayoutList, Link2Off, Loader2, RotateCw, WifiOff, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { usePageTitle } from '@/hooks/usePageTitle';
import { describeShareError } from '@/hooks/useSessionSharing';
import { ApiError } from '@/lib/api/client';
import { joinSession } from '@/lib/api/publicLinks';
import { ROUTES, sessionPath } from '@/lib/routes';

type JoinState =
  | { status: 'joining' }
  | { status: 'notFound' }
  | { status: 'offline' }
  | { status: 'failed'; error: unknown };

const ICONS: Record<Exclude<JoinState['status'], 'joining'>, LucideIcon> = {
  notFound: Link2Off,
  offline: WifiOff,
  failed: CloudOff,
};

const stateForError = (error: unknown): JoinState | null => {
  if (!(error instanceof ApiError)) return { status: 'failed', error };
  // The app sends the person to the login page and back here.
  if (error.code === 'unauthenticated') return null;
  if (error.status === 404) return { status: 'notFound' };
  if (error.code === 'offline') return { status: 'offline' };
  return { status: 'failed', error };
};

export default function JoinPage() {
  const { t } = useTranslation('share');
  const { token = '' } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [state, setState] = useState<JoinState>({ status: 'joining' });
  const [attempt, setAttempt] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageTitle(t('join.title'));

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'joining' });
    joinSession(token).then(
      (sessionId) => {
        if (!cancelled) navigate(sessionPath(sessionId), { replace: true });
      },
      (error: unknown) => {
        if (cancelled) return;
        const next = stateForError(error);
        if (next) setState(next);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [token, attempt, navigate]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  // Coming back online is the fix for "offline": try again on its own.
  useEffect(() => {
    if (state.status !== 'offline') return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [state.status, retry]);

  // The waiting message is replaced: move screen readers and the keyboard to what happened.
  useEffect(() => {
    if (state.status !== 'joining') headingRef.current?.focus();
  }, [state.status]);

  if (state.status === 'joining') {
    return (
      <div role="status" className="flex min-h-[50vh] items-center justify-center gap-3 px-4 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        {t('join.joining')}
      </div>
    );
  }

  const Icon = ICONS[state.status];
  const detail = state.status === 'failed' ? describeShareError(state.error, t) : null;
  const canRetry = state.status !== 'notFound';

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col items-center px-4 py-16 text-center sm:px-6">
      <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-full bg-primary/10 text-primary-text" aria-hidden="true">
        <Icon className="h-8 w-8" strokeWidth={1.75} />
      </div>
      <h1 ref={headingRef} tabIndex={-1} className="mb-3 text-2xl font-bold tracking-tight [overflow-wrap:anywhere] focus:outline-none">{t(`join.${state.status}.title`)}</h1>
      <p className="text-muted-foreground">{t(`join.${state.status}.description`)}</p>
      {detail && <p className="mt-2 text-sm text-muted-foreground">{detail}</p>}
      <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row">
        {canRetry && (
          <Button type="button" className="gap-2" onClick={retry}>
            <RotateCw className="h-4 w-4" aria-hidden="true" />
            {t('retry')}
          </Button>
        )}
        <Button asChild variant={canRetry ? 'outline' : 'default'} className="gap-2">
          <Link to={ROUTES.dashboard}>
            <LayoutList className="h-4 w-4" aria-hidden="true" />
            {t('join.toOverview')}
          </Link>
        </Button>
      </div>
    </div>
  );
}
