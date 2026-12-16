import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Loader2, MailPlus, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/primitives/badge';
import { Button } from '@/components/primitives/button';
import { FormField, FormMessage } from '@/components/auth/AuthFormFields';
import { describeAuthError, EMAIL_MAX_LENGTH, isPlausibleEmail, type FieldErrors } from '@/components/auth/authFormUtils';
import { useLocale } from '@/contexts/LocaleContext';
import * as adminApi from '@/lib/api/admin';
import type { Invite, MailResult, Role } from '@/lib/api/types';
import { absoluteUrl, registerPath, settingsPath } from '@/lib/routes';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { CopyField, OptionGroup, SettingsCard, SettingsSection, SwitchRow } from '../SettingsParts';
import { errorMessage, formatDateTime } from '../settingsUtils';
import { AdminLoadState } from './AdminLoadState';
import { failedMailText, isSendableAddress } from './mailForm';
import { useAdminData } from './useAdminData';
import { useMailStatus } from './useMailStatus';

const ROLES: readonly Role[] = ['user', 'admin'];
const DEFAULT_EXPIRY_DAYS = 14;
const MAX_EXPIRY_DAYS = 90;

type InviteStatus = 'open' | 'used' | 'expired';

const inviteStatus = (invite: Invite, now: number): InviteStatus => {
  if (invite.usedAt) return 'used';
  return new Date(invite.expiresAt).getTime() <= now ? 'expired' : 'open';
};

interface CreateInviteFormProps {
  /** E-mail sending is ready (and links can be built): offer "per E-Mail senden". */
  canSendLinks: boolean;
  /** Mail status still loading: no setup hint yet. */
  mailLoading: boolean;
  onCreated(invite: Invite, url: string, mail?: MailResult): void;
}

function CreateInviteForm({ canSendLinks, mailLoading, onCreated }: CreateInviteFormProps) {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('user');
  const [days, setDays] = useState(String(DEFAULT_EXPIRY_DAYS));
  const [sendEmail, setSendEmail] = useState(true);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const trimmed = email.trim();
  const sendBlockedReason = trimmed === ''
    ? t('invites.sendEmailNeedsAddress')
    : !isSendableAddress(trimmed) ? t('invites.sendEmailNoUmlauts') : null;
  const willSend = canSendLinks && sendEmail && sendBlockedReason === null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors: FieldErrors = {};
    if (trimmed && !isPlausibleEmail(email)) errors.email = tAuth('validation.emailInvalid');
    const expiresInDays = Number(days);
    if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > MAX_EXPIRY_DAYS) {
      errors.expiresInDays = t('invites.expiryInvalid', { max: MAX_EXPIRY_DAYS });
    }
    setFieldErrors(errors);
    setFormError(null);
    if (Object.keys(errors).length > 0) {
      document.getElementById(errors.email ? 'invite-email' : 'invite-days')?.focus();
      return;
    }
    setSaving(true);
    try {
      const created = await adminApi.createInvite({
        ...(trimmed ? { email: trimmed } : {}),
        role,
        expiresInDays,
        ...(willSend ? { sendEmail: true } : {}),
      });
      onCreated(created.invite, absoluteUrl(registerPath(created.token)), created.mail);
      setEmail('');
      setRole('user');
      setDays(String(DEFAULT_EXPIRY_DAYS));
    } catch (error) {
      const described = describeAuthError(error, tAuth, { shownFields: ['email', 'expiresInDays'] });
      setFieldErrors(described.fields);
      setFormError(described.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard title={t('invites.createTitle')} description={t('invites.createDescription')}>
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        {formError && <FormMessage>{formError}</FormMessage>}
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
          <FormField
            id="invite-email"
            type="email"
            label={t('invites.email')}
            hint={t('invites.emailHint')}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            maxLength={EMAIL_MAX_LENGTH}
            autoComplete="off"
            error={fieldErrors.email}
          />
          <FormField
            id="invite-days"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_EXPIRY_DAYS}
            label={t('invites.expiry')}
            hint={t('invites.expiryHint', { max: MAX_EXPIRY_DAYS })}
            value={days}
            onChange={(event) => setDays(event.target.value)}
            error={fieldErrors.expiresInDays}
          />
        </div>
        {canSendLinks ? (
          <SwitchRow
            id="invite-send-email"
            label={t('invites.sendEmail')}
            description={sendBlockedReason ?? t('invites.sendEmailDescription')}
            checked={sendEmail && sendBlockedReason === null}
            onCheckedChange={setSendEmail}
            disabled={sendBlockedReason !== null}
          />
        ) : !mailLoading && (
          <p className="text-sm text-muted-foreground">
            {t('invites.mailSetupHint')}{' '}
            <Link to={settingsPath('mail')} className="ui-focus rounded-sm font-medium text-primary-text underline underline-offset-4">
              {t('invites.mailSetupLink')}
            </Link>
          </p>
        )}
        <OptionGroup
          label={t('invites.role')}
          value={role}
          onChange={(next) => setRole(next)}
          options={ROLES.map((option) => ({ value: option, label: t(`roles.${option}`) }))}
        />
        <Button type="submit" disabled={saving} aria-busy={saving}>
          {saving ? <Loader2 className="animate-spin" aria-hidden="true" /> : willSend ? <Send aria-hidden="true" /> : <MailPlus aria-hidden="true" />}
          {t(willSend ? 'invites.createAndSend' : 'invites.create')}
        </Button>
      </form>
    </SettingsCard>
  );
}

const STATUS_BADGE: Record<InviteStatus, 'default' | 'secondary' | 'outline'> = {
  open: 'default',
  used: 'secondary',
  expired: 'outline',
};

interface CreatedState {
  invite: Invite;
  url: string;
  /** Result of mailing it (only when sent by e-mail). */
  mail?: MailResult;
  /** The link comes from "Erneut senden" (a new token). */
  resent?: boolean;
}

/** Settings tab "Einladungen" (admins): create invitation links (optionally by e-mail), list them with status, resend, revoke. */
export function InvitesSettings() {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { dateLocale } = useLocale();
  const { data: invites, setData: setInvites, status, reload } = useAdminData((signal) => adminApi.listInvites({ signal }));
  const mailStatus = useMailStatus();
  const [created, setCreated] = useState<CreatedState | null>(null);
  const [toDelete, setToDelete] = useState<Invite | null>(null);
  const [toResend, setToResend] = useState<Invite | null>(null);
  const [resendingId, setResendingId] = useState<number | null>(null);
  const now = Date.now();

  const replaceInvite = (invite: Invite) =>
    setInvites((current) => (current ?? []).map((entry) => (entry.id === invite.id ? invite : entry)));

  const confirmDelete = async () => {
    const invite = toDelete;
    setToDelete(null);
    if (!invite) return;
    try {
      await adminApi.deleteInvite(invite.id);
      setInvites((current) => (current ?? []).filter((entry) => entry.id !== invite.id));
      if (created?.invite.id === invite.id) setCreated(null);
      toast.success(t('invites.deleted'));
    } catch (error) {
      toast.error(errorMessage(error, tAuth));
    }
  };

  const confirmResend = async () => {
    const invite = toResend;
    setToResend(null);
    if (!invite?.email) return;
    const email = invite.email;
    setResendingId(invite.id);
    const toastId = toast.loading(t('invites.resending'));
    try {
      const result = await adminApi.resendInvite(invite.id);
      replaceInvite(result.invite);
      if (result.token !== null && result.mail.status === 'sent') {
        toast.success(t('invites.resent', { email }), { id: toastId });
        setCreated({ invite: result.invite, url: absoluteUrl(registerPath(result.token)), mail: result.mail, resent: true });
      } else {
        toast.error(t('invites.resendFailed', { message: failedMailText(t, result.mail) }), { id: toastId });
        // The link in the result box (if any) is still the valid one.
        setCreated((current) => (current?.invite.id === invite.id ? { ...current, invite: result.invite, mail: result.mail } : current));
      }
    } catch (error) {
      toast.error(errorMessage(error, tAuth), { id: toastId });
    } finally {
      setResendingId(null);
    }
  };

  const toDeleteIsOpen = toDelete ? inviteStatus(toDelete, now) === 'open' : false;
  const createdLabel = created
    ? created.resent && created.invite.email
      ? t('invites.newLinkFor', { email: created.invite.email })
      : created.invite.email ? t('invites.linkFor', { email: created.invite.email }) : t('invites.linkForAnyone')
    : '';
  const createdDate = created ? formatDateTime(created.invite.expiresAt, dateLocale, true) : '';
  const createdHint = created?.mail?.status === 'sent'
    ? `${t('invites.linkValidUntil', { date: createdDate })} ${t('invites.mailSentCopyHint')}`
    : t('invites.linkHint', { date: createdDate });

  return (
    <SettingsSection title={t('invites.title')} description={t('invites.description')}>
      <CreateInviteForm
        canSendLinks={mailStatus.canSendLinks}
        mailLoading={mailStatus.loading}
        onCreated={(invite, url, mail) => {
          setCreated({ invite, url, mail });
          setInvites((current) => [invite, ...(current ?? [])]);
        }}
      />

      {created && (
        <div
          role="status"
          className={
            created.mail?.status === 'failed'
              ? 'space-y-3 rounded-lg border border-warning/60 bg-warning/10 p-4'
              : 'space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-4'
          }
        >
          {created.mail?.status === 'sent' && !created.resent && created.invite.email && (
            <p className="flex gap-2 text-sm font-medium">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary-text" aria-hidden="true" />
              {t('invites.mailSent', { email: created.invite.email })}
            </p>
          )}
          {created.mail?.status === 'failed' && (
            <p className="flex gap-2 text-sm text-warning-text">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {t('invites.mailFailed', { message: failedMailText(t, created.mail) })}
            </p>
          )}
          <CopyField id="invite-link" label={createdLabel} value={created.url} hint={createdHint} />
          {created.mail?.status === 'failed' && mailStatus.canSendLinks && inviteStatus(created.invite, now) === 'open' && (
            <Button variant="outline" size="sm" disabled={resendingId !== null} onClick={() => setToResend(created.invite)}>
              <Send aria-hidden="true" />
              {t('invites.resend')}
            </Button>
          )}
        </div>
      )}

      <AdminLoadState status={status} onRetry={() => void reload()} />
      {status === 'ready' && invites && (
        <SettingsCard title={t('invites.listTitle')}>
          {invites.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('invites.empty')}</p>
          ) : (
            <ul className="divide-y">
              {invites.map((invite) => {
                const state = inviteStatus(invite, now);
                const who = invite.email ?? t('invites.anyone');
                const canResend = mailStatus.canSendLinks && state === 'open' && !!invite.email && isSendableAddress(invite.email);
                return (
                  <li key={invite.id} className="flex items-start gap-3 py-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-medium">{who}</span>
                        <Badge variant={STATUS_BADGE[state]}>{t(`invites.status.${state}`)}</Badge>
                        <Badge variant="outline">{t(`roles.${invite.role}`)}</Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {state === 'used'
                          ? t('invites.usedBy', {
                              name: invite.usedBy?.name ?? t('invites.unknownPerson'),
                              date: formatDateTime(invite.usedAt, dateLocale),
                            })
                          : t(state === 'open' ? 'invites.expiresAt' : 'invites.expiredAt', {
                              date: formatDateTime(invite.expiresAt, dateLocale, true),
                            })}
                        {' · '}
                        {t('invites.createdBy', {
                          name: invite.createdBy?.name ?? t('invites.unknownPerson'),
                          date: formatDateTime(invite.createdAt, dateLocale),
                        })}
                      </p>
                      {invite.mail && (
                        invite.mail.lastStatus === 'failed' ? (
                          <p className="text-xs text-warning-text">
                            {t('invites.mailInfoFailed', {
                              date: formatDateTime(invite.mail.lastAttemptAt, dateLocale, true),
                              error: invite.mail.lastError ?? '',
                            })}
                          </p>
                        ) : invite.mail.sentAt && (
                          <p className="text-xs text-muted-foreground">
                            {t('invites.mailInfoSent', {
                              count: invite.mail.sentCount,
                              date: formatDateTime(invite.mail.sentAt, dateLocale, true),
                            })}
                          </p>
                        )
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-1">
                      {canResend && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={resendingId !== null}
                          aria-busy={resendingId === invite.id}
                          onClick={() => setToResend(invite)}
                          aria-label={t('invites.resendFor', { email: invite.email })}
                        >
                          {resendingId === invite.id ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Send aria-hidden="true" />}
                          <span className="hidden sm:inline">{t('invites.resend')}</span>
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setToDelete(invite)}
                        className="text-destructive-text"
                        aria-label={t(state === 'open' ? 'invites.revokeFor' : 'invites.removeFor', { who })}
                      >
                        <Trash2 aria-hidden="true" />
                        <span className="hidden sm:inline">{t(state === 'open' ? 'invites.revoke' : 'invites.remove')}</span>
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </SettingsCard>
      )}

      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        title={t(toDeleteIsOpen ? 'invites.revokeTitle' : 'invites.removeTitle')}
        description={toDeleteIsOpen ? t('invites.revokeDescription') : undefined}
        confirmLabel={t(toDeleteIsOpen ? 'invites.revoke' : 'invites.remove')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void confirmDelete()}
      />

      <ConfirmDialog
        open={toResend !== null}
        onOpenChange={(open) => !open && setToResend(null)}
        title={t('invites.resendTitle')}
        description={t('invites.resendDescription', { email: toResend?.email ?? '' })}
        confirmLabel={t('invites.resendConfirm')}
        cancelLabel={t('common.cancel')}
        destructive={false}
        onConfirm={() => void confirmResend()}
      />
    </SettingsSection>
  );
}
