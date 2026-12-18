import { useState } from 'react';
import type { AvatarUrl } from '@/lib/api/types';
import { avatarColor, safeAvatarUrl, userInitials } from '@/lib/userAvatar';
import { cn } from '@/lib/utils';

/** Sizes: xs 20 px, sm 28 px, md 32 px, lg 40 px, xl 96 px. */
export type UserAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

const SIZE_CLASSES: Record<UserAvatarSize, string> = {
  xs: 'h-5 w-5 text-[0.5625rem]',
  sm: 'h-7 w-7 text-[0.6875rem]',
  md: 'h-8 w-8 text-xs',
  lg: 'h-10 w-10 text-sm',
  xl: 'h-24 w-24 text-3xl',
};

export interface UserAvatarProps {
  /** The account: its ID picks the colour of the initials, `avatarUrl` the picture. */
  user: { id?: number; name: string; avatarUrl?: AvatarUrl };
  size?: UserAvatarSize;
  /**
   * Decorative (default): hidden from assistive technology, because the name
   * is written next to it or the surrounding control has its own label.
   * Set false where the avatar stands alone; it is then an image named
   * {@link label} (default: the person's name).
   */
  decorative?: boolean;
  label?: string;
  className?: string;
}

/**
 * Round avatar of an account: the profile picture, or the initials on a
 * stable colour when there is none or it cannot be loaded (no layout shift,
 * the picture lies over the initials).
 */
export function UserAvatar({ user, size = 'md', decorative = true, label, className }: UserAvatarProps) {
  const src = safeAvatarUrl(user.avatarUrl);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = src !== null && failedSrc !== src;
  const key = typeof user.id === 'number' ? user.id : user.name;

  return (
    <span
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : label ?? user.name}
      aria-hidden={decorative ? true : undefined}
      data-avatar={showImage ? 'image' : 'initials'}
      className={cn(
        'relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-semibold leading-none text-white ring-1 ring-black/5 dark:ring-white/15',
        SIZE_CLASSES[size],
        className,
      )}
      style={{ backgroundColor: avatarColor(key) }}
    >
      <span aria-hidden="true">{userInitials(user.name)}</span>
      {showImage && (
        <img
          key={src}
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedSrc(src)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </span>
  );
}
