/**
 * Helpers of the e-mail tab and the mail options in the invitation and user
 * tabs: default ports, the client side of the password binding rule, the
 * PUT body with only changed fields, and texts for problems and errors.
 */
import type { TFunction } from 'i18next';
import type { MailErrorCode, MailProblemCode, MailResult, SmtpEncryption, SmtpSettings, SmtpSettingsPatch } from '@/lib/api/types';

/** Usual port per encryption (the port follows a change of the encryption while it still holds the old default). */
export const DEFAULT_PORTS: Record<SmtpEncryption, number> = { starttls: 587, tls: 465, none: 25 };

export const ENCRYPTIONS: readonly SmtpEncryption[] = ['starttls', 'tls', 'none'];

/** Hosts where signing in without TLS is allowed (like the server). */
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '::1'];

/** The server only sends to printable ASCII addresses (no umlauts / SMTPUTF8). */
export const isSendableAddress = (email: string): boolean => /^[\x21-\x7e]+@[\x21-\x7e]+$/.test(email.trim());

/** Form state of the SMTP settings (port as typed text). */
export interface MailFormValues {
  enabled: boolean;
  host: string;
  port: string;
  encryption: SmtpEncryption;
  username: string;
  fromAddress: string;
  fromName: string;
  replyTo: string;
}

export const toFormValues = (smtp: SmtpSettings): MailFormValues => ({
  enabled: smtp.enabled,
  host: smtp.host,
  port: String(smtp.port),
  encryption: smtp.encryption,
  username: smtp.username,
  fromAddress: smtp.fromAddress,
  fromName: smtp.fromName,
  replyTo: smtp.replyTo ?? '',
});

/** Port of the form, or null when it is no whole number from 1 to 65535. */
export const parsePort = (value: string): number | null => {
  if (!/^\d{1,5}$/.test(value.trim())) return null;
  const port = Number(value.trim());
  return port >= 1 && port <= 65535 ? port : null;
};

/**
 * Whether the change touches what the stored password is bound to (server,
 * port, encryption, username). The server then drops the stored password
 * unless a new one is sent.
 */
export const changesPasswordBinding = (saved: SmtpSettings, values: MailFormValues): boolean =>
  values.host.trim().toLowerCase() !== saved.host
  || parsePort(values.port) !== saved.port
  || values.encryption !== saved.encryption
  || values.username.trim() !== saved.username;

/** A new password must be typed: one is stored, the binding changes and the new setup still signs in. */
export const needsPasswordAgain = (saved: SmtpSettings, values: MailFormValues, password: string, removePassword: boolean): boolean =>
  saved.passwordSet && !removePassword && password === '' && values.username.trim() !== '' && changesPasswordBinding(saved, values);

/** Signing in without TLS is only possible on the local machine. */
export const plaintextLoginBlocked = (values: MailFormValues): boolean =>
  values.encryption === 'none' && values.username.trim() !== '' && !LOOPBACK_HOSTS.includes(values.host.trim().toLowerCase());

/** `PUT /api/admin/mail` body: only changed fields; the password only when typed (null removes it). */
export const buildSmtpPatch = (
  saved: SmtpSettings,
  values: MailFormValues,
  password: string,
  removePassword: boolean,
): SmtpSettingsPatch => {
  const patch: SmtpSettingsPatch = {};
  if (values.enabled !== saved.enabled) patch.enabled = values.enabled;
  const host = values.host.trim().toLowerCase();
  if (host !== saved.host) patch.host = host;
  const port = parsePort(values.port);
  if (port !== null && port !== saved.port) patch.port = port;
  if (values.encryption !== saved.encryption) patch.encryption = values.encryption;
  const username = values.username.trim();
  if (username !== saved.username) patch.username = username;
  const fromAddress = values.fromAddress.trim();
  if (fromAddress !== saved.fromAddress) patch.fromAddress = fromAddress;
  const fromName = values.fromName.trim();
  if (fromName !== saved.fromName) patch.fromName = fromName;
  const replyTo = values.replyTo.trim();
  if (replyTo !== (saved.replyTo ?? '')) patch.replyTo = replyTo === '' ? null : replyTo;
  if (password !== '') patch.password = password;
  else if (removePassword) patch.password = null;
  return patch;
};

/** Problems that do not stop test mails (only links or hints). */
export const NON_BLOCKING_PROBLEMS: readonly MailProblemCode[] = ['public_url_missing', 'secret_unavailable'];

/** Translated text of a status problem; the German server message is the fallback (and the detail of `env_invalid`). */
export const mailProblemText = (t: TFunction<'account'>, problem: { code: MailProblemCode; message: string }): string =>
  problem.code === 'env_invalid'
    ? problem.message
    : t(`mail.problems.${problem.code}`, { defaultValue: problem.message });

/** Translated text of a mail error code (fallback: the German server message). */
export const mailErrorText = (t: TFunction<'account'>, error: { code: MailErrorCode; message: string }): string =>
  t(`mail.errors.${error.code}`, { defaultValue: error.message });

/** Error text of a failed mail result, empty for a sent one. */
export const failedMailText = (t: TFunction<'account'>, result: MailResult | undefined): string =>
  result && result.status === 'failed' ? mailErrorText(t, result.error) : '';
