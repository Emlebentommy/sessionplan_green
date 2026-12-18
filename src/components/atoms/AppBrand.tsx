import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { useBranding } from '@/contexts/AuthContext';

const DEFAULT_LOGO = '/pwa/favicon.svg';

interface AppLogoProps {
  className?: string;
}

/** The branding logo (admin upload) or the built-in mark. Decorative: pair it with the app name. */
export const AppLogo = ({ className }: AppLogoProps) => {
  const { logoDataUrl } = useBranding();
  return (
    <img
      src={logoDataUrl ?? DEFAULT_LOGO}
      alt=""
      aria-hidden="true"
      className={cn('h-7 w-7 shrink-0 object-contain', className)}
    />
  );
};

interface AppBrandProps {
  /** Link target; default the session overview. `null` renders no link. */
  to?: string | null;
  className?: string;
  /** Hide the name below the `sm` breakpoint (logo only on phones). */
  compactOnMobile?: boolean;
}

/** Logo plus app name from the admin branding, linking to the overview. */
export const AppBrand = ({ to = '/', className, compactOnMobile = false }: AppBrandProps) => {
  const { appName } = useBranding();
  const content = (
    <>
      <AppLogo />
      <span className={cn('truncate', compactOnMobile && 'sr-only sm:not-sr-only')}>{appName}</span>
    </>
  );
  const classes = cn('inline-flex min-w-0 items-center gap-2 font-semibold', className);
  if (to === null) return <span className={classes}>{content}</span>;
  return (
    <Link to={to} className={cn(classes, 'ui-focus rounded-md hover:opacity-80')}>
      {content}
    </Link>
  );
};
