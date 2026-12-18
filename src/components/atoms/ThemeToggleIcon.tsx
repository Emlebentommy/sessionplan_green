import { useTranslation } from 'react-i18next';
import { useTheme } from 'next-themes';
import { Moon, Sun } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { cn } from '@/lib/utils';
import { useMounted } from '@/hooks/useMounted';
import { useDesignPreferences } from '@/lib/theme/useDesignPreferences';

interface ThemeToggleIconProps {
  className?: string;
}

/** Icon button that flips between light and dark (page footers); the choice is a personal preference (saved with the account). */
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
