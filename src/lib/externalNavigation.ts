/**
 * Navigation of the whole tab to another site, e.g. back to an AI app after
 * the OAuth consent (`/oauth/authorize`). A navigation is not restricted by
 * the CSP `form-action`, unlike a form POST that redirects elsewhere.
 * Own module so tests can replace it (jsdom cannot navigate).
 */
export const navigateToExternalUrl = (url: string): void => {
  window.location.assign(url);
};
