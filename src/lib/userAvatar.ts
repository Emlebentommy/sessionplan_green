/**
 * Helpers for account avatars (UserAvatar): initials, a stable background
 * colour per person and the check of profile picture URLs.
 *
 * Accounts only — the people of a plan ("Mitwirkende", teams) use
 * `PersonAvatar` and `src/lib/people.ts`.
 */

/** Up to two initials: first and last word of the name ("Anna Maria Berg" → "AB"). */
export const userInitials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const words = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts.slice(0, 1);
  return words.map((word) => Array.from(word)[0]!.toLocaleUpperCase()).join('') || '?';
};

/**
 * Background colours of the initials (Tailwind 700 shades, interleaved so
 * neighbouring IDs differ clearly). White initials reach at least 4.9:1 on
 * each of them (WCAG AA for small text), in light and dark mode.
 */
export const AVATAR_COLORS = [
  '#1d4ed8', // blue
  '#047857', // emerald
  '#6d28d9', // violet
  '#c2410c', // orange
  '#0e7490', // cyan
  '#be123c', // rose
  '#4338ca', // indigo
  '#15803d', // green
  '#a21caf', // fuchsia
  '#b45309', // amber
  '#0f766e', // teal
  '#be185d', // pink
] as const;

/** Stable colour for a person: by ID, or by name when the ID is unknown. */
export const avatarColor = (key: number | string): string => {
  let index: number;
  if (typeof key === 'number' && Number.isFinite(key)) {
    index = Math.abs(Math.trunc(key));
  } else {
    index = 0;
    for (const char of String(key)) index = (index * 31 + char.codePointAt(0)!) >>> 0;
  }
  return AVATAR_COLORS[index % AVATAR_COLORS.length];
};

/**
 * Profile picture URLs come from the own API (`/api/users/{id}/avatar?v=…`).
 * Anything else (another origin, another path) is ignored, so a manipulated
 * value can never make the browser load a foreign image.
 */
export const AVATAR_URL_PATTERN = /^\/api\/users\/[1-9][0-9]{0,9}\/avatar(\?v=[0-9a-f]{1,64})?$/;

export const safeAvatarUrl = (value: unknown): string | null =>
  typeof value === 'string' && AVATAR_URL_PATTERN.test(value) ? value : null;
