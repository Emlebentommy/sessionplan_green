import { useTranslation } from 'react-i18next';
import { LOCALES, type Locale } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useLocale } from '@/contexts/LocaleContext';

type LanguageSwitcherVariant = 'sidebar' | 'header' | 'collapsed';

interface LanguageSwitcherProps {
  variant?: LanguageSwitcherVariant;
  className?: string;
}

/** Native names: each option reads in its own language. */
const LANGUAGE_NAMES: Record<Locale, string> = { de: 'Deutsch', en: 'English' };

const variantStyles: Record<
  Exclude<LanguageSwitcherVariant, 'collapsed'>,
  { container: string; option: string; active: string; inactive: string }
> = {
  sidebar: {
    container: 'flex items-center gap-1 px-3 border-l shrink-0',
    option: 'ui-focus inline-flex h-6 items-center justify-center px-2 rounded text-xs leading-none font-medium transition-colors',
    active: 'bg-primary text-primary-foreground',
    inactive: 'hover:bg-accent active:bg-accent-active',
  },
  header: {
    container: 'flex items-center gap-1',
    option: 'ui-focus inline-flex h-7 items-center justify-center rounded px-2 text-xs leading-none font-medium transition-colors',
    active: 'bg-primary text-primary-foreground',
    inactive: 'text-muted-foreground hover:bg-accent hover:text-foreground active:bg-accent-active',
  },
};

/** DE/EN switch; the choice is stored as personal preference via `useLocale().setLocale`. */
export const LanguageSwitcher = ({ variant = 'header', className }: LanguageSwitcherProps) => {
  const { t } = useTranslation('app');
  const { locale, setLocale } = useLocale();

  if (variant === 'collapsed') {
    const target: Locale = locale === 'de' ? 'en' : 'de';
    return (
      <button
        type="button"
        onClick={() => setLocale(target)}
        className={cn('icon-button ui-focus text-xs font-semibold', className)}
        title={LANGUAGE_NAMES[target]}
        aria-label={`${t('language.label')}: ${LANGUAGE_NAMES[target]}`}
        lang={target}
      >
        <span aria-hidden="true">{locale.toUpperCase()}</span>
      </button>
    );
  }

  const styles = variantStyles[variant];
  return (
    <div role="group" aria-label={t('language.label')} className={cn(styles.container, className)}>
      {LOCALES.map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => setLocale(option)}
          className={cn(styles.option, locale === option ? styles.active : styles.inactive)}
          aria-pressed={locale === option}
          aria-label={LANGUAGE_NAMES[option]}
          lang={option}
        >
          <span aria-hidden="true">{option.toUpperCase()}</span>
        </button>
      ))}
    </div>
  );
};
