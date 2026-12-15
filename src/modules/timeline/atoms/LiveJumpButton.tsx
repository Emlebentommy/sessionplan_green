import { StepForward } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/primitives/button';
import { cn } from '@/lib/utils';

interface LiveJumpButtonProps {
  /** Title of the item, for the accessible name. */
  title?: string;
  /** A group: "start group now". */
  isGroup?: boolean;
  onJump: () => void;
  className?: string;
}

/**
 * "Continue here now" on a card while Live Mode runs. On devices with a mouse
 * it shows while its card is hovered (the card's `group/item` hover scope, or
 * `group/live` where the time column lies outside it) or the button has focus;
 * on touch screens it is always there. Never opens the card's edit dialog.
 */
export const LiveJumpButton = ({ title, isGroup = false, onJump, className }: LiveJumpButtonProps) => {
  const { t } = useTranslation('live');
  const name = title?.trim();
  const label = isGroup
    ? name ? t('card.startGroupNamed', { title: name }) : t('card.startGroup')
    : name ? t('card.jumpHereNamed', { title: name }) : t('card.jumpHere');

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-live-jump
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onJump();
      }}
      className={cn(
        'h-7 w-7 shrink-0 text-primary-text hover:text-foreground print:hidden',
        '[@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9',
        '[@media(hover:hover)]:opacity-0 group-hover/item:opacity-100 group-hover/live:opacity-100 focus-visible:opacity-100 transition-opacity',
        className,
      )}
    >
      <StepForward className="h-4 w-4" aria-hidden />
    </Button>
  );
};
