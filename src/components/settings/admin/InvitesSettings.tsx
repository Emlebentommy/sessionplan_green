import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, MailPlus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/primitives/badge';
import { Button } from '@/components/primitives/button';
import { FormField, FormMessage } from '@/components/auth/AuthFormFields';
import { describeAuthError, EMAIL_MAX_LENGTH, isPlausibleEmail, type FieldErrors } from '@/components/auth/authFormUtils';
import { useLocale } from '@/contexts/LocaleContext';
import * as adminApi from '@/lib/api/admin';
import type { Invite, Role } from '@/lib/api/types';
import { absoluteUrl, registerPath } from '@/lib/routes';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { CopyField, OptionGroup, SettingsCard, SettingsSection } from '../SettingsParts';
import { errorMessage, formatDateTime } from '../settingsUtils';
import { AdminLoadState } from './AdminLoadState';
import { useAdminData } from './useAdminData';

const ROLES: readonly Role[] = ['user', 'admin'];
const DEFAULT_EXPIRY_DAYS = 14;
const MAX_EXPIRY_DAYS = 90;

type InviteStatus = 'open' | 'used' | 'expired';

const inviteStatus = (invite: Invite, now: number): InviteStatus => {
  if (invite.usedAt) return 'used';
  return new Date(invite.expiresAt).getTime() <= now ? 'expired' : 'open';
};

function CreateInviteForm({ onCreated }: { onCreated(invite: Invite, url: string): void }) {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('user');
  const [days, setDays] = useState(String(DEFAULT_EXPIRY_DAYS));
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors: FieldErrors = {};
    if (email.trim() && !isPlausibleEmail(email)) errors.email = tAuth('validation.emailInvalid');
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
      const created = await adminApi.createInvite({ ...(email.trim() ? { email: email.trim() } : {}), role, expiresInDays });
      onCreated(created.invite, absoluteUrl(registerPath(created.token)));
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
        <OptionGroup
          label={t('invites.role')}
          value={role}
          onChange={(next) => setRole(next)}
          options={ROLES.map((option) => ({ value: option, label: t(`roles.${option}`) }))}
        />
        <Button type="submit" disabled={saving} aria-busy={saving}>
          {saving ? <Loader2 className="animate-spin" aria-hidden="true" /> : <MailPlus aria-hidden="true" />}
          {t('invites.create')}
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

/** Settings tab "Einladungen" (admins): create invitation links, list them with status, revoke. */
export function InvitesSettings() {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { dateLocale } = useLocale();
  const { data: invites, setData: setInvites, status, reload } = useAdminData((signal) => adminApi.listInvites({ signal }));
  const [created, setCreated] = useState<{ invite: Invite; url: string } | null>(null);
  const [toDelete, setToDelete] = useState<Invite | null>(null);
  const now = Date.now();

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

  const toDeleteIsOpen = toDelete ? inviteStatus(toDelete, now) === 'open' : false;

  return (
    <SettingsSection title={t('invites.title')} description={t('invites.description')}>
      <CreateInviteForm
        onCreated={(invite, url) => {
          setCreated({ invite, url });
          setInvites((current) => [invite, ...(current ?? [])]);
        }}
      />

      {created && (
        <div role="status" className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-4">
          <CopyField
            id="invite-link"
            label={created.invite.email
              ? t('invites.linkFor', { email: created.invite.email })
              : t('invites.linkForAnyone')}
            value={created.url}
            hint={t('invites.linkHint', { date: formatDateTime(created.invite.expiresAt, dateLocale, true) })}
          />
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
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setToDelete(invite)}
                      className="shrink-0 text-destructive-text"
                      aria-label={t(state === 'open' ? 'invites.revokeFor' : 'invites.removeFor', { who })}
                    >
                      <Trash2 aria-hidden="true" />
                      <span className="hidden sm:inline">{t(state === 'open' ? 'invites.revoke' : 'invites.remove')}</span>
                    </Button>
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
    </SettingsSection>
  );
}
