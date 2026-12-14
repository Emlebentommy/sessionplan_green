import { useTranslation } from 'react-i18next';
import { useTheme } from 'next-themes';
import { Monitor, Moon, Sun, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { cn } from '@/lib/utils';
import { useMounted } from '@/hooks/useMounted';
import { useDesignPreferences } from '@/lib/theme/useDesignPreferences';
import type { ThemePreference } from '@/lib/theme/design';

const THEME_ICONS: Record<ThemePreference, LucideIcon> = { light: Sun, dark: Moon, system: Monitor };
const THEME_ORDER: readonly ThemePreference[] = ['light', 'dark', 'system'];

interface ThemeSwitchProps {
  className?: string;
}

/**
 * Light / dark / system as a compact segmented control (sidebar settings).
 * The choice is a personal preference (saved with the account).
 */
export const ThemeSwitch = ({ className }: ThemeSwitchProps) => {
  const { t } = useTranslation('account');
  const { design, setTheme } = useDesignPreferences();
  const mounted = useMounted();

  return (
    <div className={cn('px-3 py-2 flex items-center justify-between gap-3', className)}>
      <span id="sidebar-theme-label" className="text-sm">
        {t('design.theme.label')}
      </span>
      <div role="group" aria-labelledby="sidebar-theme-label" className="flex items-center gap-0.5 rounded-md bg-muted p-0.5">
        {THEME_ORDER.map((option) => {
          const Icon = THEME_ICONS[option];
          const selected = mounted && design.theme === option;
          return (
            <Button
              key={option}
              variant="plain"
              size="none"
              type="button"
              aria-pressed={selected}
              aria-label={t(`design.theme.${option}`)}
              title={t(`design.theme.${option}`)}
              onClick={() => setTheme(option)}
              className={cn(
                'ui-button inline-flex h-7 w-8 items-center justify-center rounded transition-colors',
                selected ? 'bg-background text-primary-text shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
            </Button>
          );
        })}
      </div>
    </div>
  );
};

interface ThemeToggleIconProps {
  className?: string;
}

/** Icon button that flips between light and dark (page footers); stored like {@link ThemeSwitch}. */
export const ThemeToggleIcon = ({ className }: ThemeToggleIconProps) => {
  const { t } = useTranslation('account');
  const { resolvedTheme } = useTheme();
  const { setTheme } = useDesignPreferences();
  const mounted = useMounted();

  const isDark = resolvedTheme === 'dark';
  const label = isDark ? t('design.theme.switchToLight') : t('design.theme.switchToDark');

  return (
    <Button variant="plain" size="none"
      type="button"
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      title={label}
      aria-label={label}
      className={cn('icon-button', className)}
    >
      {mounted && isDark ? (
        <Sun className="h-4 w-4" aria-hidden="true" />
      ) : (
        <Moon className="h-4 w-4" aria-hidden="true" />
      )}
    </Button>
  );
};
