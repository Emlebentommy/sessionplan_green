import { useLayoutEffect, useRef, type ComponentType } from 'react';
import { Navigate, NavLink, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Building2, Library, ListChecks, Mail, Palette, Send, SlidersHorizontal, Sparkles, User, UserCog, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { usePageTitle } from '@/hooks/usePageTitle';
import { ADMIN_SETTINGS_TABS, settingsPath, type SettingsTab } from '@/lib/routes';
import { cn } from '@/lib/utils';
import { ProfileSettings } from '@/components/settings/ProfileSettings';
import { DesignSettings } from '@/components/settings/DesignSettings';
import { PlannerSettings } from '@/components/settings/PlannerSettings';
import { LibrarySettings } from '@/components/settings/LibrarySettings';
import { AiSettings } from '@/components/settings/AiSettings';
import { UsersSettings } from '@/components/settings/admin/UsersSettings';
import { InvitesSettings } from '@/components/settings/admin/InvitesSettings';
import { RegistrationSettings } from '@/components/settings/admin/RegistrationSettings';
import { BrandingSettings } from '@/components/settings/admin/BrandingSettings';
import { MailSettings } from '@/components/settings/admin/MailSettings';

interface TabDefinition {
  icon: LucideIcon;
  component: ComponentType;
}

const TABS: Record<SettingsTab, TabDefinition> = {
  profile: { icon: User, component: ProfileSettings },
  design: { icon: Palette, component: DesignSettings },
  planner: { icon: SlidersHorizontal, component: PlannerSettings },
  library: { icon: Library, component: LibrarySettings },
  ai: { icon: Sparkles, component: AiSettings },
  users: { icon: UserCog, component: UsersSettings },
  invites: { icon: Mail, component: InvitesSettings },
  registration: { icon: ListChecks, component: RegistrationSettings },
  branding: { icon: Building2, component: BrandingSettings },
  mail: { icon: Send, component: MailSettings },
};

const PERSONAL_TABS: readonly SettingsTab[] = ['profile', 'design', 'planner', 'library', 'ai'];
/** Tabs that only exist while the AI connection (MCP) is on. */
const MCP_TABS: readonly SettingsTab[] = ['ai'];
const DEFAULT_TAB: SettingsTab = 'profile';

const isSettingsTab = (value: string | undefined): value is SettingsTab => !!value && value in TABS;

function TabLinks({ tabs }: { tabs: readonly SettingsTab[] }) {
  const { t } = useTranslation('account');
  return (
    <ul className="flex gap-1 md:flex-col">
      {tabs.map((tab) => {
        const Icon = TABS[tab].icon;
        return (
          <li key={tab} className="shrink-0">
            <NavLink
              to={settingsPath(tab)}
              className={({ isActive }) => cn(
                'ui-focus flex h-9 items-center gap-2 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors',
                isActive ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {t(`settings.tabs.${tab}`)}
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}

/** `/settings/:tab?` – personal settings and, for admins, the administration. */
export default function SettingsPage() {
  const { t } = useTranslation('account');
  const { tab: tabParam } = useParams();
  const { user, mcp } = useAuth();
  const isAdmin = user?.role === 'admin';
  const tab: SettingsTab | null = tabParam === undefined ? DEFAULT_TAB : isSettingsTab(tabParam) ? tabParam : null;
  const allowed = tab !== null && (isAdmin || !ADMIN_SETTINGS_TABS.includes(tab)) && (mcp.enabled || !MCP_TABS.includes(tab));
  const personalTabs = mcp.enabled ? PERSONAL_TABS : PERSONAL_TABS.filter((entry) => !MCP_TABS.includes(entry));

  usePageTitle(allowed ? `${t(`settings.tabs.${tab}`)} – ${t('settings.title')}` : t('settings.title'));

  // Below `md` the tabs are one row that scrolls sideways: bring the open one into view (e.g. the
  // last tab „E-Mail-Versand“), without scrolling the page itself.
  const navRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
    const navBox = nav.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    if (box.left >= navBox.left && box.right <= navBox.right) return;
    nav.scrollLeft += box.left - navBox.left - (navBox.width - box.width) / 2;
  }, [tab, allowed]);

  if (!allowed) return <Navigate to={settingsPath(DEFAULT_TAB)} replace />;
  const Content = TABS[tab].component;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-10">
      <h1 className="text-2xl font-bold tracking-tight">{t('settings.title')}</h1>
      <div className="mt-6 flex flex-col gap-6 md:flex-row md:gap-10">
        <nav ref={navRef} aria-label={t('settings.navLabel')} className="relative -mx-4 overflow-x-auto px-4 md:mx-0 md:w-56 md:shrink-0 md:overflow-visible md:px-0">
          <div className="flex gap-4 md:flex-col md:gap-6">
            <div className="flex items-center gap-1 md:block">
              <p className="sr-only md:not-sr-only md:mb-2 md:px-3 md:text-xs md:font-semibold md:uppercase md:tracking-wide md:text-muted-foreground">
                {t('settings.groups.personal')}
              </p>
              <TabLinks tabs={personalTabs} />
            </div>
            {isAdmin && (
              <div className="flex items-center gap-1 border-l pl-4 md:block md:border-l-0 md:pl-0">
                <p className="sr-only md:not-sr-only md:mb-2 md:px-3 md:text-xs md:font-semibold md:uppercase md:tracking-wide md:text-muted-foreground">
                  {t('settings.groups.admin')}
                </p>
                <TabLinks tabs={ADMIN_SETTINGS_TABS} />
              </div>
            )}
          </div>
        </nav>
        <div className="min-w-0 flex-1">
          <Content key={tab} />
        </div>
      </div>
    </div>
  );
}
