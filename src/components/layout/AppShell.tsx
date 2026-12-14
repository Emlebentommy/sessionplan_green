import { useState, type ReactNode } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LayoutGrid, LogOut, Settings } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import { AppBrand } from '@/components/atoms/AppBrand';
import { Button } from '@/components/primitives/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { ROUTES } from '@/lib/routes';

/** Up to two initials of a name, for the account button. */
const initialsOf = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts.slice(0, 1);
  return letters.map((part) => part[0]!.toUpperCase()).join('') || '?';
};

const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  cn(
    'ui-focus inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-sm font-medium transition-colors sm:px-3',
    isActive ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
  );

function UserMenu() {
  const { t } = useTranslation('app');
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  if (!user) return null;

  const handleLogout = async () => {
    setBusy(true);
    try {
      await logout();
      navigate(ROUTES.login, { replace: true });
    } catch {
      toast.error(t('account.logoutFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full"
          aria-label={t('account.menu', { name: user.name })}
          disabled={busy}
        >
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
          >
            {initialsOf(user.name)}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <span className="block truncate font-medium">{user.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="gap-2" onSelect={() => navigate(ROUTES.settings)}>
          <Settings className="h-4 w-4" aria-hidden="true" />
          {t('nav.settings')}
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2" onSelect={() => void handleLogout()}>
          <LogOut className="h-4 w-4" aria-hidden="true" />
          {t('account.logout')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Layout of the account area (session overview, settings): header with the
 * branding, navigation and the account menu, then the page. Use as a layout
 * route (renders the `<Outlet/>`) or around `children`. The planner keeps
 * its own full-screen layout and does not use this shell.
 */
export function AppShell({ children }: { children?: ReactNode }) {
  const { t } = useTranslation('app');
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <a
        href="#main-content"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:ring-2 focus:ring-ring"
      >
        {t('nav.skipToContent')}
      </a>
      <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 print:hidden">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-2 px-4 sm:gap-4 sm:px-6">
          <AppBrand compactOnMobile className="mr-1 sm:mr-4" />
          <nav aria-label={t('nav.label')} className="flex items-center gap-1">
            <NavLink to={ROUTES.dashboard} end className={navLinkClass}>
              <LayoutGrid className="h-4 w-4" aria-hidden="true" />
              <span>{t('nav.sessions')}</span>
            </NavLink>
            <NavLink to={ROUTES.settings} className={navLinkClass}>
              <Settings className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">{t('nav.settings')}</span>
            </NavLink>
          </nav>
          <div className="ml-auto flex items-center">
            <UserMenu />
          </div>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="flex-1 focus:outline-none">
        {children ?? <Outlet />}
      </main>
    </div>
  );
}
