import { describe, expect, it } from 'vitest';
import {
  ADMIN_SETTINGS_TABS,
  absoluteUrl,
  agendaSessionPath,
  joinPath,
  loginPath,
  publicSessionPath,
  registerPath,
  resetPath,
  safeNextPath,
  sessionPath,
  settingsPath,
} from '@/lib/routes';

describe('safeNextPath', () => {
  it('keeps internal paths with query and hash', () => {
    expect(safeNextPath('/s/abc?day=2')).toBe('/s/abc?day=2');
    expect(safeNextPath('/settings/design#accent')).toBe('/settings/design#accent');
  });

  it('rejects anything that could leave the app', () => {
    for (const raw of ['https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', 'javascript:alert(1)', 's/abc', '', null, undefined]) {
      expect(safeNextPath(raw), String(raw)).toBeNull();
    }
  });

  it('never leads back to an auth page', () => {
    expect(safeNextPath('/login')).toBeNull();
    expect(safeNextPath('/register?invite=x')).toBeNull();
    expect(safeNextPath('/setup')).toBeNull();
    expect(safeNextPath('/reset/token')).toBeNull();
  });
});

describe('path builders', () => {
  it('builds app paths with encoded segments', () => {
    expect(sessionPath('a1B2c3D4e5F6')).toBe('/s/a1B2c3D4e5F6');
    expect(settingsPath()).toBe('/settings');
    expect(settingsPath('branding')).toBe('/settings/branding');
    expect(settingsPath('mail')).toBe('/settings/mail');
    expect(publicSessionPath('t/k')).toBe('/p/t%2Fk');
    expect(agendaSessionPath('t/k')).toBe('/a/t%2Fk');
    expect(joinPath('tok')).toBe('/join/tok');
    expect(resetPath('tok')).toBe('/reset/tok');
    expect(registerPath()).toBe('/register');
    expect(registerPath('a b')).toBe('/register?invite=a%20b');
  });

  it('adds next to the login path only when useful and safe', () => {
    expect(loginPath('/s/abc?day=2')).toBe('/login?next=%2Fs%2Fabc%3Fday%3D2');
    expect(loginPath('/')).toBe('/login');
    expect(loginPath('//evil.example')).toBe('/login');
    expect(loginPath()).toBe('/login');
  });

  it('makes absolute URLs on the current origin', () => {
    expect(absoluteUrl(publicSessionPath('abc'))).toBe(`${window.location.origin}/p/abc`);
  });
});

describe('settings tabs', () => {
  it('lists "E-Mail-Versand" as the last admin tab', () => {
    expect(ADMIN_SETTINGS_TABS).toEqual(['users', 'invites', 'registration', 'branding', 'mail']);
  });

  it('builds the same e-mail link paths as the server (sp_app_url in api/_lib/mail.php)', () => {
    // The server mails `${SP_PUBLIC_URL}/register?invite=<token>` and `${SP_PUBLIC_URL}/reset/<token>`;
    // tokens are base64url, so encoding changes nothing.
    const token = 'Abc_123-xyzABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
    expect(registerPath(token)).toBe(`/register?invite=${token}`);
    expect(resetPath(token)).toBe(`/reset/${token}`);
  });
});
