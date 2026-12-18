import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  CloudOff,
  FileWarning,
  Hourglass,
  LayoutList,
  Link2Off,
  LogIn,
  RotateCw,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import { usePageTitle } from '@/hooks/usePageTitle';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { loginPath, ROUTES } from '@/lib/routes';
import { isRetryableLoadError, type LinkErrorKind } from '@/lib/workshopServer';
import { ErrorPage, type ErrorPageAction } from '@/components/states/ErrorPage';

interface DynamicLinkErrorPageProps {
  kind: LinkErrorKind;
  /** Tries to load again; default: reload the page. Offered for transient errors. */
  onRetry?: () => void;
}

const ICONS: Record<LinkErrorKind, LucideIcon> = {
  notFound: Link2Off,
  linkNotFound: Link2Off,
  unauthenticated: LogIn,
  unreadable: FileWarning,
  offline: WifiOff,
  network: CloudOff,
  server: CloudOff,
  timeout: Hourglass,
};

/**
 * Full-page error for a planner page whose plan cannot be shown (a session,
 * the public link or a snapshot link): explains what happened in plain words
 * and offers the ways out — trying again, the overview, or logging in.
 */
export const DynamicLinkErrorPage = ({ kind, onRetry }: DynamicLinkErrorPageProps) => {
  const { t } = useTranslation('common');
  const navigate = useNavigate();
  const location = useLocation();
  const isLoggedIn = !!useOptionalAuth()?.user;
  const retryable = isRetryableLoadError(kind);
  usePageTitle(t(`errors.link.${kind}.title`));

  const retry = useCallback(() => (onRetry ? onRetry() : window.location.reload()), [onRetry]);

  // Coming back online is the fix for "offline": try again on its own.
  useEffect(() => {
    if (kind !== 'offline') return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [kind, retry]);

  const retryAction: ErrorPageAction = { label: t('errors.retry'), icon: RotateCw, onClick: retry };
  const loginAction: ErrorPageAction = {
    label: t('errors.login'),
    icon: LogIn,
    onClick: () => navigate(loginPath(`${location.pathname}${location.search}`)),
  };
  const homeAction: ErrorPageAction = isLoggedIn
    ? { label: t('errors.toOverview'), icon: LayoutList, onClick: () => navigate(ROUTES.dashboard) }
    : loginAction;

  const [primaryAction, ...secondaryActions]: ErrorPageAction[] = kind === 'unauthenticated'
    ? [loginAction]
    : retryable
      ? [retryAction, homeAction]
      : [homeAction];

  const hints = t(`errors.link.${kind}.hints`, { returnObjects: true, defaultValue: [] });

  return (
    <ErrorPage
      icon={ICONS[kind]}
      tone={retryable || kind === 'unreadable' ? 'warning' : 'neutral'}
      title={t(`errors.link.${kind}.title`)}
      description={<p>{t(`errors.link.${kind}.description`)}</p>}
      hints={Array.isArray(hints) ? (hints as string[]) : []}
      primaryAction={primaryAction}
      secondaryActions={secondaryActions}
    />
  );
};
