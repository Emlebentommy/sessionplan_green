import type { ReactNode } from 'react';
import { ThemeToggleIcon } from '@/modules/sidebar/atoms/ThemeToggle';
import { cn } from '@/lib/utils';

export interface PageFooterProps {
  /** Short note shown under the controls. */
  leadingContent?: ReactNode;
  className?: string;
}

/** Page footer with the light/dark switch and an optional note. */
export function PageFooter({ leadingContent, className }: PageFooterProps = {}) {
  return (
    <footer className={cn('mt-8 border-t px-6 py-8 text-sm text-muted-foreground print:hidden', className)}>
      <div className="flex flex-wrap items-center gap-4">
        <ThemeToggleIcon />
      </div>
      {leadingContent && <p className="mt-4">{leadingContent}</p>}
    </footer>
  );
}
