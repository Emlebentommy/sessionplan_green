import { describe, expect, it } from 'vitest';
import {
  buildSmtpPatch,
  changesPasswordBinding,
  isSendableAddress,
  needsPasswordAgain,
  parsePort,
  plaintextLoginBlocked,
  toFormValues,
} from '@/components/settings/admin/mailForm';
import type { SmtpSettings } from '@/lib/api/types';

const saved: SmtpSettings = {
  enabled: true,
  host: 'smtp.example.org',
  port: 587,
  encryption: 'starttls',
  username: 'u@example.org',
  passwordSet: true,
  fromAddress: 'noreply@example.org',
  fromName: '',
  replyTo: null,
};

describe('mail form helpers', () => {
  it('sends only changed fields and the password only when typed or removed', () => {
    const values = toFormValues(saved);
    expect(buildSmtpPatch(saved, values, '', false)).toEqual({});
    expect(buildSmtpPatch(saved, { ...values, host: ' SMTP.Other.org ', fromName: ' Team ' }, '', false))
      .toEqual({ host: 'smtp.other.org', fromName: 'Team' });
    expect(buildSmtpPatch(saved, { ...values, port: '465', encryption: 'tls' }, 'neu', false))
      .toEqual({ port: 465, encryption: 'tls', password: 'neu' });
    expect(buildSmtpPatch(saved, values, '', true)).toEqual({ password: null });
    expect(buildSmtpPatch(saved, { ...values, replyTo: 'team@example.org' }, '', false)).toEqual({ replyTo: 'team@example.org' });
    expect(buildSmtpPatch({ ...saved, replyTo: 'team@example.org' }, { ...values, replyTo: ' ' }, '', false)).toEqual({ replyTo: null });
    // An invalid port is not sent (the form shows an error instead).
    expect(buildSmtpPatch(saved, { ...values, port: 'abc' }, '', false)).toEqual({});
  });

  it('mirrors the server rule that binds the stored password to server and account', () => {
    const values = toFormValues(saved);
    expect(changesPasswordBinding(saved, values)).toBe(false);
    expect(changesPasswordBinding(saved, { ...values, host: 'SMTP.example.org' })).toBe(false);
    for (const change of [{ host: 'evil.example.org' }, { port: '2525' }, { encryption: 'tls' as const }, { username: 'x' }]) {
      expect(changesPasswordBinding(saved, { ...values, ...change }), JSON.stringify(change)).toBe(true);
      expect(needsPasswordAgain(saved, { ...values, ...change }, '', false), JSON.stringify(change)).toBe(true);
      expect(needsPasswordAgain(saved, { ...values, ...change }, 'typed', false)).toBe(false);
    }
    // Not needed: nothing stored, password removed on purpose, or no login any more.
    expect(needsPasswordAgain({ ...saved, passwordSet: false }, { ...values, host: 'x.org' }, '', false)).toBe(false);
    expect(needsPasswordAgain(saved, { ...values, host: 'x.org' }, '', true)).toBe(false);
    expect(needsPasswordAgain(saved, { ...values, username: '' }, '', false)).toBe(false);
    // Changing only the sender keeps the password.
    expect(needsPasswordAgain(saved, { ...values, fromName: 'Team', enabled: false }, '', false)).toBe(false);
  });

  it('checks ports, addresses and plaintext logins like the server', () => {
    expect(parsePort('587')).toBe(587);
    expect(parsePort(' 25 ')).toBe(25);
    for (const bad of ['', '0', '65536', '5.5', 'abc', '-1', '123456']) expect(parsePort(bad), bad).toBeNull();
    expect(isSendableAddress('a.b+c@example.org')).toBe(true);
    expect(isSendableAddress('jürgen@example.org')).toBe(false);
    expect(isSendableAddress('a b@example.org')).toBe(false);
    expect(isSendableAddress('kein')).toBe(false);
    const values = toFormValues(saved);
    expect(plaintextLoginBlocked({ ...values, encryption: 'none' })).toBe(true);
    expect(plaintextLoginBlocked({ ...values, encryption: 'none', host: '127.0.0.1' })).toBe(false);
    expect(plaintextLoginBlocked({ ...values, encryption: 'none', username: '' })).toBe(false);
  });
});
