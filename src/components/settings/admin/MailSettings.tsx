import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, Info, Loader2, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/primitives/badge';
import { Button } from '@/components/primitives/button';
import { Label } from '@/components/primitives/label';
import { FormField, FormMessage, PasswordField } from '@/components/auth/AuthFormFields';
import { describeAuthError, EMAIL_MAX_LENGTH, type FieldErrors } from '@/components/auth/authFormUtils';
import { useAuth } from '@/contexts/AuthContext';
import { useLocale } from '@/contexts/LocaleContext';
import * as adminApi from '@/lib/api/admin';
import { ApiError } from '@/lib/api/client';
import type { MailResult, MailSettingsResponse, SmtpEncryption, SmtpSettings } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { OptionGroup, SettingsCard, SettingsSection, SwitchRow } from '../SettingsParts';
import { formatDateTime } from '../settingsUtils';
import { AdminLoadState } from './AdminLoadState';
import {
  buildSmtpPatch,
  DEFAULT_PORTS,
  ENCRYPTIONS,
  isSendableAddress,
  mailErrorText,
  mailProblemText,
  needsPasswordAgain,
  NON_BLOCKING_PROBLEMS,
  parsePort,
  plaintextLoginBlocked,
  toFormValues,
  type MailFormValues,
} from './mailForm';
import { useAdminData } from './useAdminData';

/** Form fields whose server messages (`fields["smtp.<name>"]`) are shown at the field. */
const FIELD_NAMES = ['enabled', 'host', 'port', 'encryption', 'username', 'password', 'fromAddress', 'fromName', 'replyTo'] as const;

type TestOutcome =
  | { kind: 'result'; result: MailResult; transcript: string[] }
  | { kind: 'timeout' }
  | { kind: 'error'; message: string };

function StatusCard({ data }: { data: MailSettingsResponse }) {
  const { t } = useTranslation('account');
  const { dateLocale } = useLocale();
  const { status } = data;
  const off = status.problems.some((p) => p.code === 'disabled_by_server' || p.code === 'not_enabled');
  return (
    <SettingsCard title={t('mail.status.title')}>
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={status.ready ? 'default' : off ? 'outline' : 'secondary'} data-testid="mail-status-badge">
            {t(status.ready ? 'mail.status.ready' : off ? 'mail.status.off' : 'mail.status.notReady')}
          </Badge>
          {status.ready && <span>{t('mail.status.readyText')}</span>}
        </div>
        {status.problems.length > 0 && (
          <ul className="space-y-1.5">
            {status.problems.map((problem) => {
              const blocking = !NON_BLOCKING_PROBLEMS.includes(problem.code);
              const Icon = blocking ? AlertTriangle : Info;
              return (
                <li key={problem.code} className={cn('flex gap-2', blocking ? 'text-warning-text' : 'text-muted-foreground')}>
                  <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{mailProblemText(t, problem)}</span>
                </li>
              );
            })}
          </ul>
        )}
        {data.lastTest && (
          <p className="text-muted-foreground">
            {t(data.lastTest.ok ? 'mail.status.lastTestOk' : 'mail.status.lastTestFailed', {
              date: formatDateTime(data.lastTest.at, dateLocale, true),
            })}
          </p>
        )}
        {data.updatedAt && (
          <p className="text-muted-foreground">
            {data.updatedBy
              ? t('mail.status.updated', { name: data.updatedBy.name, date: formatDateTime(data.updatedAt, dateLocale, true) })
              : t('mail.status.updatedUnknown', { date: formatDateTime(data.updatedAt, dateLocale, true) })}
          </p>
        )}
        {data.source === 'environment' && <FormMessage tone="info">{t('mail.status.environment')}</FormMessage>}
      </div>
    </SettingsCard>
  );
}

function TestResult({ outcome }: { outcome: TestOutcome }) {
  const { t } = useTranslation('account');
  if (outcome.kind === 'timeout') {
    return <div role="status" className="rounded-md border border-warning/60 bg-warning/10 p-3 text-sm text-warning-text">{t('mail.test.timeout')}</div>;
  }
  if (outcome.kind === 'error') {
    return <div role="status" className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive-text">{outcome.message}</div>;
  }
  const { result, transcript } = outcome;
  if (result.status === 'sent') {
    return (
      <div role="status" className="space-y-1 rounded-md border border-primary/40 bg-primary/5 p-3 text-sm">
        <p className="flex gap-2">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary-text" aria-hidden="true" />
          <span>{t('mail.test.sent', { to: result.to, reply: result.reply })}</span>
        </p>
        <p className="text-muted-foreground">{t('mail.test.spamHint')}</p>
      </div>
    );
  }
  const translated = mailErrorText(t, result.error);
  return (
    <div role="status" className="space-y-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm">
      <p className="font-medium text-destructive-text">{t('mail.test.failed')}</p>
      <p>{translated}</p>
      {result.error.message !== translated && (
        <p className="text-xs text-muted-foreground">{t('mail.test.details', { message: result.error.message })}</p>
      )}
      {transcript.length > 0 && (
        <details className="text-xs">
          <summary className="ui-focus cursor-pointer rounded-sm font-medium">{t('mail.test.transcript')}</summary>
          <pre className="mt-2 max-h-64 overflow-x-auto overflow-y-auto rounded bg-muted p-2 text-xs" data-testid="mail-transcript">
            {transcript.join('\n')}
          </pre>
        </details>
      )}
    </div>
  );
}

function RecentList({ data }: { data: MailSettingsResponse }) {
  const { t } = useTranslation('account');
  const { dateLocale } = useLocale();
  return (
    <SettingsCard title={t('mail.recent.title')}>
      {data.recent.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('mail.recent.empty')}</p>
      ) : (
        <ul className="divide-y" aria-label={t('mail.recent.title')}>
          {data.recent.map((entry) => (
            <li key={entry.id} className="space-y-1 py-2.5 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{t(`mail.recent.kind.${entry.kind}`)}</span>
                <span className="min-w-0 truncate">{entry.recipient}</span>
                <Badge variant={entry.status === 'sent' ? 'secondary' : 'destructive'}>{t(`mail.recent.${entry.status}`)}</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {formatDateTime(entry.createdAt, dateLocale, true)}
                {entry.createdBy && <>{' · '}{t('mail.recent.by', { name: entry.createdBy.name })}</>}
              </p>
              {entry.error && <p className="text-xs text-destructive-text">{entry.error}</p>}
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

/**
 * Settings tab "E-Mail-Versand" (admins): SMTP server, sender, test mail and
 * the newest mails. The password is write-only; with `source: environment`
 * (SP_SMTP_*) or SP_MAIL_ENABLED=0 everything is read-only.
 */
export function MailSettings() {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { user, branding } = useAuth();
  const { data, setData, status, reload } = useAdminData((signal) => adminApi.getMailSettings({ signal }));
  const [values, setValues] = useState<MailFormValues | null>(null);
  const [password, setPassword] = useState('');
  const [removePassword, setRemovePassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testTo, setTestTo] = useState(user?.email ?? '');
  const [testing, setTesting] = useState(false);
  const [testOutcome, setTestOutcome] = useState<TestOutcome | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const portRef = useRef<HTMLInputElement>(null);

  const saved: SmtpSettings | null = data?.smtp ?? null;
  // The form follows the saved settings (first load, after saving).
  useEffect(() => {
    if (!saved) return;
    setValues(toFormValues(saved));
    setPassword('');
    setRemovePassword(false);
  }, [saved]);

  const locked = !!data && (data.source === 'environment' || data.status.problems.some((p) => p.code === 'disabled_by_server'));
  const update = (patch: Partial<MailFormValues>) => {
    setValues((current) => (current ? { ...current, ...patch } : current));
    setFieldErrors((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch)) delete next[key];
      return next;
    });
  };
  const changeEncryption = (encryption: SmtpEncryption) => {
    if (!values) return;
    const followsDefault = values.port.trim() === '' || parsePort(values.port) === DEFAULT_PORTS[values.encryption];
    update({ encryption, ...(followsDefault ? { port: String(DEFAULT_PORTS[encryption]) } : {}) });
  };

  const patch = saved && values ? buildSmtpPatch(saved, values, password, removePassword) : {};
  const dirty = Object.keys(patch).length > 0 || (!!values && parsePort(values.port) === null);
  const passwordAgain = !!saved && !!values && needsPasswordAgain(saved, values, password, removePassword);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!saved || !values || locked) return;
    const errors: FieldErrors = {};
    if (parsePort(values.port) === null) errors.port = t('mail.server.portInvalid');
    if (values.fromAddress.trim() && !isSendableAddress(values.fromAddress)) errors.fromAddress = t('mail.sender.fromAddressInvalid');
    if (values.replyTo.trim() && !isSendableAddress(values.replyTo)) errors.replyTo = t('mail.sender.fromAddressInvalid');
    if (plaintextLoginBlocked(values)) errors.encryption = t('mail.errors.auth_plaintext');
    if (passwordAgain) errors.password = t('mail.server.passwordRequired');
    setFieldErrors(errors);
    setFormError(null);
    if (Object.keys(errors).length > 0) {
      if (errors.port) portRef.current?.focus();
      else if (errors.password) passwordRef.current?.focus();
      return;
    }
    setSaving(true);
    try {
      const result = await adminApi.updateMailSettings(buildSmtpPatch(saved, values, password, removePassword));
      setData(result);
      setTestOutcome(null);
      toast.success(t('mail.saved'));
    } catch (error) {
      const described = describeAuthError(error, tAuth, { shownFields: FIELD_NAMES.map((name) => `smtp.${name}`) });
      setFieldErrors(Object.fromEntries(Object.entries(described.fields).map(([key, message]) => [key.replace(/^smtp\./, ''), message])));
      setFormError(described.message);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestOutcome(null);
    try {
      const outcome = await adminApi.sendTestMail(testTo.trim() || undefined);
      setTestOutcome({ kind: 'result', ...outcome });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'timeout') setTestOutcome({ kind: 'timeout' });
      else setTestOutcome({ kind: 'error', message: describeAuthError(error, tAuth).message ?? tAuth('errors.unknown') });
    } finally {
      setTesting(false);
    }
    // Refresh "last test" and "recently sent" without touching the form.
    try {
      const fresh = await adminApi.getMailSettings();
      setData((current) => (current ? { ...current, status: fresh.status, lastTest: fresh.lastTest, recent: fresh.recent } : fresh));
    } catch {
      // The list updates on the next visit.
    }
  };

  const testBlockedReason = !data?.status.ready ? t('mail.test.notReady') : dirty ? t('mail.test.saveFirst') : null;

  return (
    <SettingsSection title={t('mail.title')} description={t('mail.description')}>
      <AdminLoadState status={status} onRetry={() => void reload()} />
      {status === 'ready' && data && values && (
        <>
          <StatusCard data={data} />

          <form noValidate onSubmit={handleSubmit} className="space-y-6">
            {formError && <FormMessage>{formError}</FormMessage>}
            <SettingsCard title={t('mail.server.title')}>
              <div className="space-y-4">
                <SwitchRow
                  id="mail-enabled"
                  label={t('mail.server.enabled')}
                  description={t('mail.server.enabledDescription')}
                  checked={values.enabled}
                  onCheckedChange={(enabled) => update({ enabled })}
                  disabled={locked}
                />
                {fieldErrors.enabled && <p className="text-sm text-destructive-text">{fieldErrors.enabled}</p>}
                <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
                  <FormField
                    id="mail-host"
                    label={t('mail.server.host')}
                    placeholder="smtp.example.org"
                    value={values.host}
                    onChange={(event) => update({ host: event.target.value })}
                    readOnly={locked}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={253}
                    error={fieldErrors.host}
                  />
                  <FormField
                    ref={portRef}
                    id="mail-port"
                    label={t('mail.server.port')}
                    inputMode="numeric"
                    value={values.port}
                    onChange={(event) => update({ port: event.target.value })}
                    readOnly={locked}
                    autoComplete="off"
                    maxLength={5}
                    error={fieldErrors.port}
                  />
                </div>
                <OptionGroup
                  label={t('mail.server.encryption')}
                  value={values.encryption}
                  onChange={changeEncryption}
                  options={ENCRYPTIONS.map((option) => ({
                    value: option,
                    label: t(`mail.server.${option}`),
                    description: t(`mail.server.${option}Description`),
                    disabled: locked,
                  }))}
                />
                {fieldErrors.encryption && <p className="text-sm text-destructive-text">{fieldErrors.encryption}</p>}
                <FormField
                  id="mail-username"
                  label={t('mail.server.username')}
                  hint={t('mail.server.usernameHint')}
                  value={values.username}
                  onChange={(event) => update({ username: event.target.value })}
                  readOnly={locked}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={254}
                  error={fieldErrors.username}
                />
                {locked ? (
                  <div className="space-y-1">
                    <Label>{t('mail.server.password')}</Label>
                    <p className="text-sm text-muted-foreground">
                      {t(data.smtp.passwordSet ? 'mail.server.passwordFromEnvSet' : 'mail.server.passwordFromEnvMissing')}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <PasswordField
                      ref={passwordRef}
                      id="mail-password"
                      label={t('mail.server.password')}
                      value={password}
                      onChange={(event) => {
                        setPassword(event.target.value);
                        if (event.target.value) setRemovePassword(false);
                        setFieldErrors(({ password: _ignored, ...rest }) => rest);
                      }}
                      placeholder={saved?.passwordSet && !removePassword ? t('mail.server.passwordSaved') : undefined}
                      autoComplete="new-password"
                      maxLength={512}
                      required={passwordAgain}
                      hint={passwordAgain ? t('mail.server.passwordReenter') : t('mail.server.passwordHint')}
                      error={fieldErrors.password}
                    />
                    {saved?.passwordSet && !password && (
                      removePassword ? (
                        <p className="flex flex-wrap items-center gap-2 text-sm text-warning-text">
                          {t('mail.server.passwordWillBeRemoved')}
                          <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => setRemovePassword(false)}>
                            {t('mail.server.passwordKeep')}
                          </Button>
                        </p>
                      ) : (
                        <Button type="button" variant="outline" size="sm" onClick={() => setRemovePassword(true)}>
                          {t('mail.server.passwordRemove')}
                        </Button>
                      )
                    )}
                  </div>
                )}
              </div>
            </SettingsCard>

            <SettingsCard title={t('mail.sender.title')}>
              <div className="space-y-4">
                <FormField
                  id="mail-from-address"
                  type="email"
                  label={t('mail.sender.fromAddress')}
                  hint={t('mail.sender.fromAddressHint')}
                  placeholder="noreply@example.org"
                  value={values.fromAddress}
                  onChange={(event) => update({ fromAddress: event.target.value })}
                  readOnly={locked}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={254}
                  error={fieldErrors.fromAddress}
                />
                <FormField
                  id="mail-from-name"
                  label={t('mail.sender.fromName')}
                  hint={t('mail.sender.fromNameHint', { appName: branding.appName })}
                  placeholder={branding.appName}
                  value={values.fromName}
                  onChange={(event) => update({ fromName: event.target.value })}
                  readOnly={locked}
                  autoComplete="off"
                  maxLength={100}
                  error={fieldErrors.fromName}
                />
                <FormField
                  id="mail-reply-to"
                  type="email"
                  label={t('mail.sender.replyTo')}
                  hint={t('mail.sender.replyToHint')}
                  value={values.replyTo}
                  onChange={(event) => update({ replyTo: event.target.value })}
                  readOnly={locked}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={254}
                  error={fieldErrors.replyTo}
                />
              </div>
            </SettingsCard>

            {!locked && (
              <Button type="submit" disabled={saving || !dirty} aria-busy={saving}>
                {saving && <Loader2 className="animate-spin" aria-hidden="true" />}
                {t('common.save')}
              </Button>
            )}
          </form>

          <SettingsCard title={t('mail.test.title')} description={t('mail.test.description')}>
            <div className="space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="min-w-0 flex-1">
                  <FormField
                    id="mail-test-to"
                    type="email"
                    label={t('mail.test.to')}
                    value={testTo}
                    onChange={(event) => setTestTo(event.target.value)}
                    autoComplete="off"
                    maxLength={EMAIL_MAX_LENGTH}
                  />
                </div>
                <Button
                  type="button"
                  onClick={() => void handleTest()}
                  disabled={testing || testBlockedReason !== null}
                  aria-busy={testing}
                  aria-describedby={testBlockedReason ? 'mail-test-blocked' : undefined}
                >
                  {testing ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Send aria-hidden="true" />}
                  {testing ? t('mail.test.sending') : t('mail.test.send')}
                </Button>
              </div>
              {testBlockedReason && <p id="mail-test-blocked" className="text-xs text-muted-foreground">{testBlockedReason}</p>}
              {testOutcome && <TestResult outcome={testOutcome} />}
            </div>
          </SettingsCard>

          <RecentList data={data} />

          <SettingsCard>
            <details className="text-sm">
              <summary className="ui-focus cursor-pointer rounded-sm font-medium">{t('mail.help.title')}</summary>
              <p className="mt-2 text-muted-foreground">{t('mail.help.text')}</p>
            </details>
          </SettingsCard>
        </>
      )}
    </SettingsSection>
  );
}
