import { useEffect, useSyncExternalStore } from 'react';
import { formatTitle, getAppName, subscribeAppName } from '@/lib/metaConfig';

/**
 * Sets `document.title` to "<title> – <app name>" while the component is
 * mounted and keeps it current when the title or the branding app name
 * changes. Pass `null`/`undefined` (e.g. while loading) for just the app name.
 */
export function usePageTitle(title?: string | null): void {
  const appName = useSyncExternalStore(subscribeAppName, getAppName, getAppName);
  useEffect(() => {
    document.title = formatTitle(title);
  }, [title, appName]);
}
