import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { ThemeProvider } from 'next-themes';
import { AuthProvider } from '@/contexts/AuthContext';
import { PreferencesSync } from '@/components/settings/PreferencesSync';
import { setCsrfToken } from '@/lib/api/client';
import type { AuthState, Branding } from '@/lib/api/types';
import { getPrefs, resetPrefs, setPrefs } from '@/lib/userPrefsStore';
import {
  applyDesign,
  applyDesignSnapshot,
  buildDesignSnapshot,
  DESIGN_CACHE_KEY,
  MANAGED_PROPERTIES,
  resolveDesign,
  scopedAccentVariables,
} from '@/lib/theme/design';
import { applyBranding, BRANDING_CACHE_KEY } from '@/lib/theme/branding';
import { DEFAULT_ACCENT_TOKENS, deriveAccentTokens } from '@/lib/theme/deriveAccent';
import { createFakeApi } from './fake-api';

const root = document.documentElement;

const clearDocument = () => {
  for (const property of MANAGED_PROPERTIES) root.style.removeProperty(property);
  root.style.fontSize = '';
  delete root.dataset.density;
  root.classList.remove('dark');
  document.head.innerHTML = '';
};

const PNG_LOGO = 'data:image/png;base64,iVBORw0KGgo=';

const addHeadTags = () => {
  document.head.innerHTML = `
    <meta name="theme-color" content="#fafafa" />
    <meta name="apple-mobile-web-app-title" content="Sessionplan" />
    <meta name="application-name" content="Sessionplan">
    <link rel="icon" href="/pwa/favicon.svg" type="image/svg+xml">
    <link rel="icon" href="/pwa/favicon-32.png" sizes="32x32" type="image/png">
    <link rel="apple-touch-icon" href="/pwa/apple-touch-icon.png">`;
};

beforeEach(() => {
  clearDocument();
  resetPrefs();
});

afterEach(() => {
  // Unmount before the stores are reset, so no update lands outside act().
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
  clearDocument();
});

describe('resolveDesign', () => {
  it('uses the defaults when nothing is set', () => {
    expect(resolveDesign(undefined, null)).toEqual({
      theme: 'system',
      accentColor: null,
      accentSource: 'default',
      fontScale: 'md',
      density: 'comfortable',
      radius: 'md',
      fontFamily: 'archivo',
      fontSource: 'default',
    });
  });

  it('takes the font from the person, else from the branding, else Archivo', () => {
    expect(resolveDesign({ fontFamily: 'system' }, { accentColor: null, fontFamily: 'ptsans' })).toMatchObject({ fontFamily: 'system', fontSource: 'person' });
    expect(resolveDesign({}, { accentColor: null, fontFamily: 'ptsans' })).toMatchObject({ fontFamily: 'ptsans', fontSource: 'branding' });
    expect(resolveDesign({ fontFamily: 'ptsans' }, null)).toMatchObject({ fontFamily: 'ptsans', fontSource: 'person' });
    // Unknown values (older/newer server or client) fall back to the next level.
    const unknown = 'comic' as unknown as 'ptsans';
    expect(resolveDesign({ fontFamily: unknown }, { accentColor: null, fontFamily: 'system' })).toMatchObject({ fontFamily: 'system', fontSource: 'branding' });
    expect(resolveDesign({}, { accentColor: null, fontFamily: unknown })).toMatchObject({ fontFamily: 'archivo', fontSource: 'default' });
    expect(resolveDesign({}, { accentColor: null, fontFamily: null })).toMatchObject({ fontFamily: 'archivo', fontSource: 'default' });
  });

  it('prefers the personal accent over the branding and the branding over the default', () => {
    expect(resolveDesign({ accentColor: '#DC2626' }, { accentColor: '#16a34a' })).toMatchObject({ accentColor: '#dc2626', accentSource: 'person' });
    expect(resolveDesign({ accentColor: null }, { accentColor: '#16a34a' })).toMatchObject({ accentColor: '#16a34a', accentSource: 'branding' });
    expect(resolveDesign({}, { accentColor: 'not a colour' })).toMatchObject({ accentColor: null, accentSource: 'default' });
  });
});

describe('design snapshot', () => {
  it('sets accent tokens for both modes, font size, density, radius and font', () => {
    const snapshot = buildDesignSnapshot(resolveDesign(
      { accentColor: '#16a34a', fontScale: 'xl', density: 'compact', radius: 'none', fontFamily: 'system' },
      null,
    ));
    const derived = deriveAccentTokens('#16a34a')!;
    expect(snapshot.vars['--u-l-primary']).toBe(derived.light.primary);
    expect(snapshot.vars['--u-d-primary-text']).toBe(derived.dark['primary-text']);
    expect(snapshot.vars['--radius']).toBe('0rem');
    expect(snapshot.vars['--font-sans']).toContain('system-ui');
    expect(snapshot.fontSize).toBe('125%');
    expect(snapshot.density).toBe('compact');
  });

  it('is empty for the defaults, so the stylesheet values apply', () => {
    expect(buildDesignSnapshot(resolveDesign({}, null))).toEqual({ v: 1, vars: {}, fontSize: null, density: null });
    expect(buildDesignSnapshot(resolveDesign({ fontFamily: 'archivo' }, null))).toEqual({ v: 1, vars: {}, fontSize: null, density: null });
  });

  it('sets PT Sans as --font-sans and names the font for the pre-paint preload', () => {
    const snapshot = buildDesignSnapshot(resolveDesign({ fontFamily: 'ptsans' }, null));
    expect(snapshot.vars['--font-sans']).toMatch(/^'PT Sans', /);
    expect(snapshot.font).toBe('ptsans');
    expect(buildDesignSnapshot(resolveDesign({}, { accentColor: null, fontFamily: 'ptsans' })).font).toBe('ptsans');
    expect(buildDesignSnapshot(resolveDesign({ fontFamily: 'system' }, null)).font).toBe('system');

    applyDesign(resolveDesign({}, { accentColor: null, fontFamily: 'ptsans' }));
    expect(root.style.getPropertyValue('--font-sans')).toMatch(/^'PT Sans'/);
    expect(JSON.parse(localStorage.getItem(DESIGN_CACHE_KEY)!)).toMatchObject({ v: 1, font: 'ptsans' });
  });

  it('removes what an earlier design set', () => {
    applyDesignSnapshot(buildDesignSnapshot(resolveDesign({ accentColor: '#16a34a', density: 'compact', fontScale: 'lg' }, null)));
    expect(root.style.getPropertyValue('--u-l-primary')).not.toBe('');
    expect(root.dataset.density).toBe('compact');
    expect(root.style.fontSize).toBe('112.5%');

    applyDesignSnapshot(buildDesignSnapshot(resolveDesign({}, null)));
    expect(root.style.getPropertyValue('--u-l-primary')).toBe('');
    expect(root.dataset.density).toBeUndefined();
    expect(root.style.fontSize).toBe('');
  });

  it('caches non-default designs for the pre-paint script and forgets the default', () => {
    applyDesign(resolveDesign({ radius: 'lg' }, null));
    expect(JSON.parse(localStorage.getItem(DESIGN_CACHE_KEY)!)).toMatchObject({ v: 1, vars: { '--radius': '1rem' } });
    applyDesign(resolveDesign({}, null));
    expect(localStorage.getItem(DESIGN_CACHE_KEY)).toBeNull();
  });

  it('scopes accent tokens for previews, with the built-in tokens for null', () => {
    expect(scopedAccentVariables(null, 'dark')['--primary']).toBe(DEFAULT_ACCENT_TOKENS.dark.primary);
    expect(scopedAccentVariables('#dc2626', 'light')['--primary']).toBe(deriveAccentTokens('#dc2626')!.light.primary);
  });
});

describe('pre-paint script', () => {
  const script = readFileSync('public/assets/pre-paint.js', 'utf8');
  const runPrePaint = () => new Function(script)();

  it('is loaded by index.html as a blocking script from this origin (no inline script)', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain('<script src="/assets/pre-paint.js"></script>');
    expect(html).not.toMatch(/<script>/);
  });

  it('applies the cached design before React starts', () => {
    const snapshot = buildDesignSnapshot(resolveDesign({ accentColor: '#7c3aed', density: 'compact', fontScale: 'sm' }, null));
    localStorage.setItem(DESIGN_CACHE_KEY, JSON.stringify(snapshot));

    runPrePaint();

    expect(root.style.getPropertyValue('--u-l-primary')).toBe(snapshot.vars['--u-l-primary']);
    expect(root.style.getPropertyValue('--u-d-ring')).toBe(snapshot.vars['--u-d-ring']);
    expect(root.style.fontSize).toBe('87.5%');
    expect(root.dataset.density).toBe('compact');
  });

  it('shows the cached branding logo as favicon, and the app restores the defaults', () => {
    addHeadTags();
    localStorage.setItem(BRANDING_CACHE_KEY, JSON.stringify({ logoDataUrl: PNG_LOGO }));

    runPrePaint();
    const icons = [...document.head.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')];
    expect(icons.every((link) => link.getAttribute('href') === PNG_LOGO)).toBe(true);
    expect(icons[0].getAttribute('type')).toBe('image/png');

    applyBranding({ appName: 'Werkstatt', logoDataUrl: null });
    expect(icons.map((link) => link.getAttribute('href'))).toEqual(['/pwa/favicon.svg', '/pwa/favicon-32.png', '/pwa/apple-touch-icon.png']);
    expect(icons[0].getAttribute('type')).toBe('image/svg+xml');
    expect(localStorage.getItem(BRANDING_CACHE_KEY)).toBeNull();
  });

  it('ignores a cache that is not a design snapshot', () => {
    localStorage.setItem(DESIGN_CACHE_KEY, '{"vars":{"color":"red"}}');
    runPrePaint();
    expect(root.getAttribute('style') ?? '').not.toContain('red');
  });

  const preloads = () =>
    [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="preload"]')].map((link) => ({
      href: link.getAttribute('href'),
      as: link.getAttribute('as'),
      type: link.getAttribute('type'),
      crossOrigin: link.crossOrigin,
    }));

  it('preloads only the Archivo file without a cache (and index.html has no static font preload)', () => {
    expect(readFileSync('index.html', 'utf8')).not.toMatch(/rel="preload"[^>]*woff2/);
    runPrePaint();
    expect(preloads()).toEqual([
      { href: '/assets/archivo-latin-wght-normal.woff2', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' },
    ]);
  });

  it('preloads the PT Sans files when PT Sans is active', () => {
    localStorage.setItem(DESIGN_CACHE_KEY, JSON.stringify(buildDesignSnapshot(resolveDesign({ fontFamily: 'ptsans' }, null))));
    runPrePaint();
    expect(preloads().map((link) => link.href)).toEqual([
      '/assets/pt-sans-latin-400-normal.woff2',
      '/assets/pt-sans-latin-700-normal.woff2',
    ]);
    expect(preloads().every((link) => link.as === 'font' && link.crossOrigin === 'anonymous')).toBe(true);
    expect(root.style.getPropertyValue('--font-sans')).toMatch(/^'PT Sans'/);
  });

  it('preloads no font for the system font and Archivo for unknown values', () => {
    localStorage.setItem(DESIGN_CACHE_KEY, JSON.stringify(buildDesignSnapshot(resolveDesign({ fontFamily: 'system' }, null))));
    runPrePaint();
    expect(preloads()).toEqual([]);

    document.head.innerHTML = '';
    localStorage.setItem(DESIGN_CACHE_KEY, JSON.stringify({ v: 1, vars: {}, font: '__proto__' }));
    runPrePaint();
    expect(preloads().map((link) => link.href)).toEqual(['/assets/archivo-latin-wght-normal.woff2']);

    document.head.innerHTML = '';
    localStorage.setItem(DESIGN_CACHE_KEY, JSON.stringify({ v: 1, vars: {}, font: 'toString' }));
    runPrePaint();
    expect(preloads().map((link) => link.href)).toEqual(['/assets/archivo-latin-wght-normal.woff2']);
  });
});

describe('applyBranding', () => {
  it('sets favicon, app name meta tags and caches the logo', () => {
    addHeadTags();
    applyBranding({ appName: 'Werkstatt', logoDataUrl: PNG_LOGO });
    expect(document.head.querySelector('link[rel="icon"]')!.getAttribute('href')).toBe(PNG_LOGO);
    expect(document.head.querySelector('meta[name="application-name"]')!.getAttribute('content')).toBe('Werkstatt');
    expect(document.head.querySelector('meta[name="apple-mobile-web-app-title"]')!.getAttribute('content')).toBe('Werkstatt');
    expect(JSON.parse(localStorage.getItem(BRANDING_CACHE_KEY)!)).toEqual({ logoDataUrl: PNG_LOGO });
  });

  it('never uses something that is not an image data URL', () => {
    addHeadTags();
    applyBranding({ appName: 'X', logoDataUrl: 'javascript:alert(1)' });
    expect(document.head.querySelector('link[rel="icon"]')!.getAttribute('href')).toBe('/pwa/favicon.svg');
  });
});

describe('PreferencesSync', () => {
  const branding = (overrides: Partial<Branding> = {}): Partial<Branding> => ({ accentColor: '#16a34a', ...overrides });

  const renderSync = (state: AuthState) =>
    render(
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem storageKey="sp:theme">
        <AuthProvider initialState={state}>
          <PreferencesSync />
        </AuthProvider>
      </ThemeProvider>,
    );

  const loggedIn = (prefs: AuthState['prefs'], brandingOverrides?: Partial<Branding>) => {
    const api = createFakeApi({
      users: [{ name: 'Alex', prefs }],
      branding: branding(brandingOverrides),
    });
    api.loginAs(1);
    api.install();
    return api;
  };

  it('applies the organisation font when the person has none, and the own font over it', () => {
    const api = loggedIn(null, { fontFamily: 'ptsans' });
    renderSync(api.authState());
    expect(root.style.getPropertyValue('--font-sans')).toMatch(/^'PT Sans'/);
    act(() => setPrefs({ design: { fontFamily: 'system' } }));
    expect(root.style.getPropertyValue('--font-sans')).toContain('system-ui');
    expect(root.style.getPropertyValue('--font-sans')).not.toContain('PT Sans');
    act(() => setPrefs({ design: { fontFamily: 'archivo' } }));
    expect(root.style.getPropertyValue('--font-sans')).toBe('');
  });

  it('applies the organisation accent when the person has none', () => {
    const api = loggedIn(null);
    renderSync(api.authState());
    expect(root.style.getPropertyValue('--u-l-primary')).toBe(deriveAccentTokens('#16a34a')!.light.primary);
  });

  it('applies the personal design from the prefs and follows changes', () => {
    const api = loggedIn({ v: 1, design: { accentColor: '#dc2626', density: 'compact', fontScale: 'lg' } });
    renderSync(api.authState());
    expect(root.style.getPropertyValue('--u-l-primary')).toBe(deriveAccentTokens('#dc2626')!.light.primary);
    expect(root.dataset.density).toBe('compact');
    expect(root.style.fontSize).toBe('112.5%');

    act(() => setPrefs({ design: { accentColor: undefined, density: undefined, radius: 'none' } }));
    expect(root.style.getPropertyValue('--u-l-primary')).toBe(deriveAccentTokens('#16a34a')!.light.primary);
    expect(root.dataset.density).toBeUndefined();
    expect(root.style.getPropertyValue('--radius')).toBe('0rem');
  });

  it('switches light/dark to the stored theme', () => {
    const api = loggedIn({ v: 1, design: { theme: 'dark' } });
    renderSync(api.authState());
    expect(root.classList.contains('dark')).toBe(true);
    act(() => setPrefs({ design: { theme: 'light' } }));
    expect(root.classList.contains('dark')).toBe(false);
  });

  it('puts the branding logo into the favicon', () => {
    addHeadTags();
    const api = loggedIn(null, { logoDataUrl: PNG_LOGO, appName: 'Werkstatt' });
    renderSync(api.authState());
    expect(document.head.querySelector('link[rel="icon"]')!.getAttribute('href')).toBe(PNG_LOGO);
    expect(document.head.querySelector('meta[name="application-name"]')!.getAttribute('content')).toBe('Werkstatt');
  });

  it('takes over planner switches an earlier version stored on this device', () => {
    localStorage.setItem('sp:prefs', JSON.stringify({ sidebarCollapsed: false, playModeSounds: true }));
    const api = loggedIn(null);
    renderSync(api.authState());
    expect(getPrefs().planner).toEqual({ playModeSounds: true });
    expect(JSON.parse(localStorage.getItem('sp:prefs')!)).toEqual({ sidebarCollapsed: false });
  });

  it('keeps the account planner switches over the ones on this device', () => {
    localStorage.setItem('sp:prefs', JSON.stringify({ playModeSounds: true }));
    const api = loggedIn({ v: 1, planner: { playModeSounds: false } });
    renderSync(api.authState());
    expect(getPrefs().planner).toEqual({ playModeSounds: false });
    expect(JSON.parse(localStorage.getItem('sp:prefs')!)).toEqual({});
  });

  it('leaves the pre-paint state alone while the auth state is still loading', () => {
    root.style.setProperty('--u-l-primary', '1 2% 3%');
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    render(
      <AuthProvider>
        <PreferencesSync />
      </AuthProvider>,
    );
    expect(root.style.getPropertyValue('--u-l-primary')).toBe('1 2% 3%');
  });
});
