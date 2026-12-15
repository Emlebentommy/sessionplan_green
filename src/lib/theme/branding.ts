/**
 * branding — puts the admin branding into the document head: the logo as
 * favicon (all `<link rel="icon">` and the apple-touch-icon) and the app name
 * in `application-name` / `apple-mobile-web-app-title`. Page titles follow
 * the app name via `setAppName` (AuthProvider), not here.
 *
 * The logo is cached in `localStorage['sp:branding']` so the pre-paint script
 * (`public/assets/pre-paint.js`) can show it before the first paint (keep both
 * in sync).
 * Logos come from the server as validated `data:image/…;base64` URLs and are
 * only ever used as image sources.
 */
import type { Branding } from '@/lib/api/types';

export const BRANDING_CACHE_KEY = 'sp:branding';

/** Accepted logo format (same rule as the server, without the size check). */
export const LOGO_DATA_URL_PATTERN = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/;

export const isLogoDataUrl = (value: string | null | undefined): value is string =>
  typeof value === 'string' && LOGO_DATA_URL_PATTERN.test(value);

const ORIGINAL_HREF = 'spOriginalHref';
const ORIGINAL_TYPE = 'spOriginalType';

const mimeOf = (dataUrl: string) => /^data:([^;]+);/.exec(dataUrl)?.[1] ?? '';

/** Points every icon link at the logo, or restores the built-in icons for `null`. */
export const applyFavicon = (logoDataUrl: string | null, head: HTMLElement = document.head): void => {
  const links = head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"], link[rel="apple-touch-icon"]');
  links.forEach((link) => {
    if (link.dataset[ORIGINAL_HREF] === undefined) {
      link.dataset[ORIGINAL_HREF] = link.getAttribute('href') ?? '';
      link.dataset[ORIGINAL_TYPE] = link.getAttribute('type') ?? '';
    }
    if (logoDataUrl) {
      link.setAttribute('href', logoDataUrl);
      if (link.hasAttribute('type')) link.setAttribute('type', mimeOf(logoDataUrl));
    } else {
      link.setAttribute('href', link.dataset[ORIGINAL_HREF] ?? '');
      if (link.dataset[ORIGINAL_TYPE]) link.setAttribute('type', link.dataset[ORIGINAL_TYPE]!);
    }
  });
};

const setMetaContent = (name: string, content: string, head: HTMLElement) => {
  head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.setAttribute('content', content);
};

const writeBrandingCache = (logoDataUrl: string | null) => {
  try {
    if (logoDataUrl) localStorage.setItem(BRANDING_CACHE_KEY, JSON.stringify({ logoDataUrl }));
    else localStorage.removeItem(BRANDING_CACHE_KEY);
  } catch {
    // Storage full or unavailable: only the next start shows the default icon first.
  }
};

/** Applies logo and app name to the document head and caches the logo for the next start. */
export const applyBranding = (branding: Pick<Branding, 'appName' | 'logoDataUrl'>, head: HTMLElement = document.head): void => {
  const logo = isLogoDataUrl(branding.logoDataUrl) ? branding.logoDataUrl : null;
  applyFavicon(logo, head);
  setMetaContent('application-name', branding.appName, head);
  setMetaContent('apple-mobile-web-app-title', branding.appName, head);
  writeBrandingCache(logo);
};
