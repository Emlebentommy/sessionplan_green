import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DynamicLinkErrorPage } from '@/components/sections/DynamicLinkErrorPage';
import { AuthProvider } from '@/contexts/AuthContext';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import type { LinkErrorKind } from '@/lib/workshopServer';
import { createFakeApi } from './fake-api';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { defaultValue?: unknown }) => options?.defaultValue ?? key }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));
vi.mock('@/components/layout/SiteHeaderBar', () => ({ SiteHeaderBar: () => null }));
vi.mock('@/components/layout/PageFooter', () => ({ PageFooter: () => null }));

const Where = () => {
  const location = useLocation();
  return <output data-testid="where">{`${location.pathname}${location.search}`}</output>;
};

const renderPage = (kind: LinkErrorKind, { loggedIn = false, onRetry }: { loggedIn?: boolean; onRetry?: () => void } = {}) => {
  const api = createFakeApi({ users: [{ id: 1 }] });
  if (loggedIn) api.loginAs(1);
  render(
    <AuthProvider initialState={api.authState()}>
      <MemoryRouter initialEntries={['/p/token?day=2']}>
        <Routes>
          <Route path="/p/:token" element={<DynamicLinkErrorPage kind={kind} onRetry={onRetry} />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
  return screen.getAllByRole('button').map((b) => b.textContent);
};

afterEach(() => {
  cleanup();
  setCsrfToken(null);
  resetPrefs();
});

describe('DynamicLinkErrorPage actions', () => {
  it.each(['offline', 'network', 'server', 'timeout'] as const)('pairs retry with the way back for %s', (kind) => {
    expect(renderPage(kind, { loggedIn: true })).toEqual(['errors.retry', 'errors.toOverview']);
    cleanup();
    expect(renderPage(kind)).toEqual(['errors.retry', 'errors.login']);
  });

  it('retries with the given loader instead of reloading the page', () => {
    const onRetry = vi.fn();
    renderPage('network', { onRetry });
    fireEvent.click(screen.getByRole('button', { name: 'errors.retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('leads a missing session or link back to the overview, or to the login', () => {
    expect(renderPage('notFound', { loggedIn: true })).toEqual(['errors.toOverview']);
    fireEvent.click(screen.getByRole('button', { name: 'errors.toOverview' }));
    expect(screen.getByTestId('where').textContent).toBe('/');
    cleanup();
    expect(renderPage('linkNotFound')).toEqual(['errors.login']);
    cleanup();
    expect(renderPage('unreadable', { loggedIn: true })).toEqual(['errors.toOverview']);
  });

  it('logs in and comes back to the same page after an ended login', () => {
    expect(renderPage('unauthenticated')).toEqual(['errors.login']);
    fireEvent.click(screen.getByRole('button', { name: 'errors.login' }));
    expect(screen.getByTestId('where').textContent).toBe(`/login?next=${encodeURIComponent('/p/token?day=2')}`);
  });
});
