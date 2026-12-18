import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { AppBrand } from '@/components/atoms/AppBrand';

interface SiteHeaderBarProps {
  className?: string;
  /** Right-hand content, e.g. a language switch. */
  children?: ReactNode;
}

/** Top bar of error and standalone pages: branding logo and name, linking to the overview. */
export const SiteHeaderBar = ({ className, children }: SiteHeaderBarProps) => (
  <div className={cn('flex items-center justify-between gap-4 border-b pb-4', className)}>
    <AppBrand />
    {children && <div className="flex items-center gap-3">{children}</div>}
  </div>
);
