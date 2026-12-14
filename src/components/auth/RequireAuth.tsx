import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CloudOff, RotateCw } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { LoadingScreen } from '@/components/states/LoadingScreen';
import { ErrorPage } from '@/components/states/ErrorPage';
import { usePageTitle } from '@/hooks/usePageTitle';
import { loginPath, ROUTES } from '@/lib/routes';

/** Start-up request failed: explain and offer a retry (it also retries when the browser comes back online). */
export function AuthUnavailable() {
  const { t } = useTranslation('app');
  const { refresh } = useAuth();
  usePageTitle(t('errors.unavailable'));
  return (
    <ErrorPage
      icon={CloudOff}
      tone="warning"
      title={t('errors.unavailable')}
      description={t('errors.unavailableDesc')}
      primaryAction={{
        label: t('errors.retry'),
        icon: RotateCw,
        onClick: () => {
          refresh().catch(() => {
            // Still unreachable: the page stays as it is.
          });
        },
      }}
    />
  );
}

/**
 * Guard for pages that need a login. Use as a layout route (renders the
 * `<Outlet/>`) or around `children`.
 * - while the auth state loads: loading screen
 * - start-up failed (server unreachable): error page with retry
 * - no account exists yet: redirect to `/setup`
 * - not logged in: redirect to `/login?next=<path+search>` (just `/login`
 *   after an explicit logout)
 */
export function RequireAuth({ children }: { children?: ReactNode }) {
  const { status, user, setupRequired, signOutReason } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <LoadingScreen />;
  if (status === 'error' && !user) return <AuthUnavailable />;
  if (setupRequired) return <Navigate to={ROUTES.setup} replace />;
  if (!user) {
    const next = signOutReason === 'logout' ? null : `${location.pathname}${location.search}`;
    return <Navigate to={loginPath(next)} replace />;
  }
  return <>{children ?? <Outlet />}</>;
}

/**
 * Renders `children` (or the `<Outlet/>`) only for admins; everyone else gets
 * `fallback` (default: redirect to the overview). Place it inside RequireAuth.
 */
export function RequireAdmin({ children, fallback }: { children?: ReactNode; fallback?: ReactNode }) {
  const { user } = useAuth();
  if (user?.role !== 'admin') return <>{fallback ?? <Navigate to={ROUTES.dashboard} replace />}</>;
  return <>{children ?? <Outlet />}</>;
}
