import { useState } from 'react';
import { Button } from '@/components/primitives/button';
import { getInitials } from '@/lib/people';
import { cn } from '@/lib/utils';
import { getContrastingTextColor } from '@/lib/color-contrast';
import { safeAvatarUrl } from '@/lib/userAvatar';

interface PersonAvatarProps {
  name: string;
  color: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  selected?: boolean;
  dimmed?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  title?: string;
  /**
   * Picture of the account the person stands for (only while it has access
   * to the session, see `personDisplay` in src/lib/people.ts). Only the own
   * API's avatar URLs are used; anything else shows the initials.
   */
  imageUrl?: string | null;
  className?: string;
  /**
   * The person is inactive (its account has no access to the session any
   * more, `personDisplay().inactive`): greyed out, and this text (e.g.
   * „Inaktiv – kein Zugriff mehr“) is read out with the initials.
   */
  inactiveLabel?: string | null;
}

const SIZE_CLASSES: Record<NonNullable<PersonAvatarProps['size']>, string> = {
  xs: 'w-5 h-5 text-[10px]',
  sm: 'w-6 h-6 text-xs',
  md: 'w-8 h-8 text-sm',
  lg: 'w-10 h-10 text-base',
};

/**
 * Round avatar of a plan person ("Mitwirkende"): the initials on the
 * person's colour, or the linked account's picture over them (no layout
 * shift; back to the initials when the picture cannot be loaded).
 */
export const PersonAvatar = ({
  name,
  color,
  size = 'sm',
  selected = false,
  dimmed = false,
  onClick,
  title,
  imageUrl,
  className,
  inactiveLabel = null,
}: PersonAvatarProps) => {
  const src = safeAvatarUrl(imageUrl);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = src !== null && failedSrc !== src;

  const inactive = !!inactiveLabel;
  const baseClasses = cn(
    'relative overflow-hidden rounded-full flex items-center justify-center font-medium shrink-0',
    SIZE_CLASSES[size],
    inactive && 'person-avatar--inactive',
  );

  const styleProps = { backgroundColor: color, color: getContrastingTextColor(color) };
  // Read out as a picture with the full name (and the inactive state), never as the initials.
  const label = title || name;
  const imageLabel = inactive && inactiveLabel && !label.includes(inactiveLabel) ? `${label} (${inactiveLabel})` : label;

  const content = (
    <>
      {getInitials(name)}
      {showImage && (
        <img
          key={src}
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedSrc(src)}
          className="absolute inset-0 h-full w-full rounded-full object-cover"
        />
      )}
      {inactive && <span className="sr-only">{` (${inactiveLabel})`}</span>}
    </>
  );

  if (onClick) {
    return (
      <Button variant="plain" size="none"
        onClick={onClick}
        title={title ?? name}
        aria-pressed={selected}
        data-avatar={showImage ? 'image' : 'initials'}
        data-inactive={inactive ? '' : undefined}
        className={cn(
          baseClasses,
          'transition-all',
          selected
            ? 'selection-outline mx-[.2rem]'
            : dimmed
              ? 'opacity-50 hover:opacity-100 focus-visible:opacity-100'
              : 'hover:outline hover:outline-2 hover:outline-muted-foreground',
          className,
        )}
        style={styleProps}
      >
        {content}
      </Button>
    );
  }

  return (
    <div
      title={title ?? name}
      role="img"
      aria-label={imageLabel}
      data-avatar={showImage ? 'image' : 'initials'}
      data-inactive={inactive ? '' : undefined}
      className={cn(baseClasses, className)}
      style={styleProps}
    >
      <span aria-hidden="true" className="contents">{content}</span>
    </div>
  );
};
