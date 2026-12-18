import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { buttonVariants } from '@/components/primitives/button';
import { cn } from '@/lib/utils';

interface DesignPreviewProps {
  /** Custom properties for the preview only (e.g. a draft accent), see `scopedAccentVariables`. */
  style?: Record<string, string>;
  className?: string;
}

/**
 * Static sample of the interface (buttons, link, switch, focus ring, a plan
 * block) in the current design. Decorative: hidden from assistive technology
 * and not focusable; the settings themselves carry the information.
 */
export function DesignPreview({ style, className }: DesignPreviewProps) {
  const { t } = useTranslation('account');
  return (
    <div
      aria-hidden="true"
      style={style as CSSProperties | undefined}
      className={cn('pointer-events-none select-none space-y-4 rounded-lg border bg-background p-4', className)}
    >
      <div className="block-card">
        <div className="block-type-indicator" style={{ backgroundColor: '#22C55E' }} />
        <div className="flex items-start justify-between gap-3 p-4 pl-5">
          <div className="min-w-0">
            <span className="time-badge">09:00</span>
            <p className="mt-2 truncate font-medium">{t('design.preview.blockTitle')}</p>
            <p className="truncate text-sm text-muted-foreground">{t('design.preview.blockNotes')}</p>
          </div>
          <span className="shrink-0 rounded-md bg-muted/50 px-2 py-0.5 text-sm font-medium">{t('design.preview.blockDuration')}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className={buttonVariants({ size: 'sm' })}>{t('design.preview.primary')}</span>
        <span className={buttonVariants({ size: 'sm', variant: 'outline' })}>{t('design.preview.secondary')}</span>
        <span className={cn(buttonVariants({ size: 'sm', variant: 'outline' }), 'outline outline-2 outline-offset-2 outline-ring')}>
          {t('design.preview.focus')}
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <span>
          {t('design.preview.textBefore')} <span className="inline-link">{t('design.preview.link')}</span>
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="inline-flex h-6 w-11 items-center rounded-full bg-primary p-0.5">
            <span className="ml-auto h-5 w-5 rounded-full bg-background shadow" />
          </span>
          {t('design.preview.switch')}
        </span>
      </div>
    </div>
  );
}
