/**
 * metaConfig — app name and document titles.
 *
 * The app name comes from the admin branding at runtime: the AuthProvider
 * calls {@link setAppName} once `/api/auth/state` has loaded (and again after
 * branding changes). Titles are then "<page title> – <app name>".
 */

export const DEFAULT_APP_NAME = 'Sessionplan';

let appName = DEFAULT_APP_NAME;
const listeners = new Set<() => void>();

export const getAppName = (): string => appName;

/** Sets the app name (blank → default) and notifies {@link subscribeAppName} listeners. */
export const setAppName = (name: string | null | undefined): void => {
  const next = name?.trim() || DEFAULT_APP_NAME;
  if (next === appName) return;
  appName = next;
  listeners.forEach((listener) => listener());
};

/** Called whenever the app name changes. Returns an unsubscribe function. */
export const subscribeAppName = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** "<title> – <app name>"; just the app name without a title or when the title is the app name. */
export const formatTitle = (title?: string | null): string => {
  const trimmed = title?.trim();
  if (!trimmed || trimmed === appName) return appName;
  return `${trimmed} – ${appName}`;
};
