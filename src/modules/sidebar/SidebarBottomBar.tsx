import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ChevronDown, ChevronUp, LayoutGrid, LogOut, PanelLeftClose, Settings, Settings2, X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { AppBrand } from '@/components/atoms/AppBrand';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { getInitials } from '@/lib/people';
import { ROUTES, settingsPath } from '@/lib/routes';
import { cn } from '@/lib/utils';

interface SidebarBottomBarProps {
  isCollapsed: boolean;
  isSettingsOpen: boolean;
  onToggleSettings: () => void;
}

/** Account button of the planner sidebar: name, links to the overview and settings, logout. */
const UserChip = ({ compact }: { compact: boolean }) => {
  const { t } = useTranslation('account');
  const { t: tApp } = useTranslation('app');
  const auth = useOptionalAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const user = auth?.user;
  if (!auth || !user) return null;

  const handleLogout = async () => {
    setBusy(true);
    try {
      await auth.logout();
      navigate(ROUTES.login, { replace: true });
    } catch {
      toast.error(tApp('account.logoutFailed'));
    } finally {
      setBusy(false);
    }
  };

  const avatar = (
    <span
      aria-hidden="true"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
    >
      {getInitials(user.name)}
    </span>
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="plain"
          size="none"
          disabled={busy}
          aria-label={tApp('account.menu', { name: user.name })}
          title={compact ? user.name : undefined}
          className={cn(
            'ui-focus hover:bg-muted transition-colors',
            compact ? 'icon-button h-9 w-9 rounded-full' : 'flex min-w-0 max-w-[45%] items-center gap-2 border-l px-3 py-3 text-sm',
          )}
        >
          {avatar}
          {!compact && <span className="truncate font-medium">{user.name}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={compact ? 'start' : 'end'} side="top" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <span className="block truncate font-medium">{user.name}</span>
          <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="gap-2" onSelect={() => navigate(ROUTES.dashboard)}>
          <LayoutGrid className="h-4 w-4" aria-hidden="true" />
          {tApp('nav.sessions')}
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2" onSelect={() => navigate(settingsPath())}>
          <Settings2 className="h-4 w-4" aria-hidden="true" />
          {t('sidebar.allSettings')}
        </DropdownMenuItem>
        <DropdownMenuItem className="gap-2" onSelect={() => void handleLogout()}>
          <LogOut className="h-4 w-4" aria-hidden="true" />
          {tApp('account.logout')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const SidebarBottomBar = ({
  isCollapsed,
  isSettingsOpen,
  onToggleSettings,
}: SidebarBottomBarProps) => {
  const { t } = useTranslation('common');
  if (isCollapsed) {
    return (
      <div className="flex flex-col items-center py-2 gap-1">
        <UserChip compact />
        <Button variant="plain" size="none"
          onClick={onToggleSettings}
          className="icon-button"
          title={t('settings.sectionTitle')}
          aria-label={t('settings.sectionTitle')}
        >
          <Settings className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    );
  }
  return (
    <div className="flex items-stretch">
      <Button variant="plain" size="none"
        onClick={onToggleSettings}
        aria-expanded={isSettingsOpen}
        className="flex-1 flex items-center gap-2 px-3 py-3 text-sm font-medium hover:bg-muted transition-colors"
      >
        <Settings className="h-4 w-4" aria-hidden="true" />
        <span>{t('settings.sectionTitle')}</span>
        <span className="ml-auto" aria-hidden="true">
          {isSettingsOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
        </span>
      </Button>
      <UserChip compact={false} />
    </div>
  );
};

export const MobileCloseButton = ({ onClose }: { onClose: () => void }) => {
  const { t } = useTranslation('account');
  return (
    <Button variant="plain" size="none"
      onClick={onClose}
      aria-label={t('sidebar.close')}
      title={t('sidebar.close')}
      className="lg:hidden absolute top-4 right-4 p-2 hover:bg-muted rounded-lg z-20"
    >
      <X className="h-5 w-5" aria-hidden="true" />
    </Button>
  );
};

/** Branding (logo and app name, linking to the session overview) above the sidebar panels. */
export const SidebarLogo = ({ onCollapse }: { onCollapse: () => void }) => {
  const { t } = useTranslation('common');
  return (
    <div className="border-b flex-shrink-0 bg-sidebar/40 z-10">
      <div className="flex items-center justify-between gap-0">
        <div className="flex-1 min-w-0 p-5 sm:p-6">
          <h2 className="text-xl font-semibold">
            <AppBrand className="max-w-full" />
          </h2>
          <p className="text-sm text-muted-foreground pl-9 truncate">
            {t('sidebar.dragAndDrop')}
          </p>
        </div>
        <Button variant="ghost" size="icon"
          onClick={onCollapse}
          className="mr-4 hidden shrink-0 lg:inline-flex"
          title={t('settings.collapse')}
          aria-label={t('settings.collapse')}
        >
          <PanelLeftClose className="h-5 w-5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
};
