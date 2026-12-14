import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { act } from 'react';
import { DEFAULT_APP_NAME, formatTitle, getAppName, setAppName, subscribeAppName } from '@/lib/metaConfig';
import { usePageTitle } from '@/hooks/usePageTitle';

afterEach(() => setAppName(null));

describe('formatTitle', () => {
  it('appends the app name to a page title', () => {
    expect(formatTitle('Klausurtagung')).toBe(`Klausurtagung – ${DEFAULT_APP_NAME}`);
  });

  it('uses just the app name without a title', () => {
    expect(formatTitle()).toBe(DEFAULT_APP_NAME);
    expect(formatTitle('   ')).toBe(DEFAULT_APP_NAME);
    expect(formatTitle(DEFAULT_APP_NAME)).toBe(DEFAULT_APP_NAME);
  });

  it('follows the branding app name', () => {
    setAppName('Planungsbüro');
    expect(getAppName()).toBe('Planungsbüro');
    expect(formatTitle('Sessions')).toBe('Sessions – Planungsbüro');
  });
});

describe('setAppName', () => {
  it('falls back to the default for blank names and notifies only on change', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAppName(listener);
    setAppName('  ');
    expect(getAppName()).toBe(DEFAULT_APP_NAME);
    expect(listener).not.toHaveBeenCalled();
    setAppName('Team-Plan');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    setAppName('Anders');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('usePageTitle', () => {
  it('sets the document title and updates it when the app name changes', () => {
    const { unmount } = renderHook(() => usePageTitle('Einstellungen'));
    expect(document.title).toBe(`Einstellungen – ${DEFAULT_APP_NAME}`);
    act(() => setAppName('Team-Plan'));
    expect(document.title).toBe('Einstellungen – Team-Plan');
    unmount();
  });
});
