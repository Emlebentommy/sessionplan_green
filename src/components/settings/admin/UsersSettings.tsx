import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, FingerprintPattern, ImageOff, KeyRound, Loader2, MoreHorizontal, Pencil, Power, Send, Trash2, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/primitives/badge';
import { Button } from '@/components/primitives/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/primitives/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { FormField, FormMessage, PasswordField } from '@/components/auth/AuthFormFields';
import {
  describeAuthError,
  EMAIL_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  validateAccountFields,
  type FieldErrors,
} from '@/components/auth/authFormUtils';
import { useAuth } from '@/contexts/AuthContext';
import { useLocale } from '@/contexts/LocaleContext';
import * as adminApi from '@/lib/api/admin';
import { deleteUserPasskeys } from '@/lib/api/passkeys';
import { removeUserAvatar } from '@/lib/api/avatar';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import type { AdminUser, Role } from '@/lib/api/types';
import { absoluteUrl, resetPath } from '@/lib/routes';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { CopyField, OptionGroup, SettingsSection } from '../SettingsParts';
import { errorMessage, formatDateTime } from '../settingsUtils';
import { AdminLoadState } from './AdminLoadState';
import { failedMailText, isSendableAddress } from './mailForm';
import { useAdminData } from './useAdminData';
import { useMailStatus } from './useMailStatus';

const ROLES: readonly Role[] = ['user', 'admin'];

interface UserDialogProps {
  /** The person to edit, or null to create one. */
  user: AdminUser | null;
  isSelf: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  onSaved(user: AdminUser): void;
}

function UserDialog({ user, isSelf, open, onOpenChange, onSaved }: UserDialogProps) {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [role, setRole] = useState<Role>(user?.role ?? 'user');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const refs = {
    name: useRef<HTMLInputElement>(null),
    email: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors = validateAccountFields(tAuth, user ? { name, email } : { name, email, password });
    setFieldErrors(errors);
    setFormError(null);
    const firstProblem = (['name', 'email', 'password'] as const).find((key) => errors[key]);
    if (firstProblem) {
      refs[firstProblem].current?.focus();
      return;
    }
    setSaving(true);
    try {
      const saved = user
        ? await adminApi.updateUser(user.id, {
            ...(name.trim() !== user.name ? { name: name.trim() } : {}),
            ...(email.trim().toLowerCase() !== user.email ? { email: email.trim() } : {}),
            ...(role !== user.role ? { role } : {}),
          })
        : await adminApi.createUser({ name: name.trim(), email: email.trim(), role, password });
      onSaved(saved);
      onOpenChange(false);
    } catch (error) {
      const described = describeAuthError(error, tAuth, { shownFields: ['name', 'email', 'password', 'role'] });
      setFieldErrors(described.fields);
      setFormError(described.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{user ? t('users.editTitle', { name: user.name }) : t('users.createTitle')}</DialogTitle>
          <DialogDescription>{user ? t('users.editDescription') : t('users.createDescription')}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={handleSubmit} className="space-y-4">
          {formError && <FormMessage>{formError}</FormMessage>}
          <FormField
            ref={refs.name}
            id="admin-user-name"
            label={t('users.name')}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={NAME_MAX_LENGTH}
            autoComplete="off"
            error={fieldErrors.name}
          />
          <FormField
            ref={refs.email}
            id="admin-user-email"
            type="email"
            label={t('users.email')}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            maxLength={EMAIL_MAX_LENGTH}
            autoComplete="off"
            error={fieldErrors.email}
          />
          <OptionGroup
            label={t('users.role')}
            description={isSelf ? t('users.ownRoleHint') : undefined}
            value={role}
            onChange={(next) => setRole(next)}
            options={ROLES.map((option) => ({ value: option, label: t(`roles.${option}`), disabled: isSelf }))}
          />
          {fieldErrors.role && <p className="text-sm text-destructive-text">{fieldErrors.role}</p>}
          {!user && (
            <PasswordField
              ref={refs.password}
              id="admin-user-password"
              label={t('users.password')}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
              maxLength={PASSWORD_MAX_LENGTH}
              hint={t('users.passwordHint', { min: PASSWORD_MIN_LENGTH })}
              error={fieldErrors.password}
            />
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={saving} aria-busy={saving}>
              {saving && <Loader2 className="animate-spin" aria-hidden="true" />}
              {user ? t('common.save') : t('users.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface ResetLinkState {
  user: AdminUser;
  url: string;
  expiresAt: string;
  /** Set when the link was meant to be mailed but the mail failed. */
  mailError?: string;
}

/** Settings tab "Nutzer*innen" (admins): accounts, roles, activation, reset links, deletion. */
export function UsersSettings() {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { dateLocale } = useLocale();
  const { user: me, setUser } = useAuth();
  const { data: users, setData: setUsers, status, reload } = useAdminData((signal) => adminApi.listUsers({ signal }));
  const [dialog, setDialog] = useState<{ user: AdminUser | null } | null>(null);
  const [toDelete, setToDelete] = useState<AdminUser | null>(null);
  const [resetLink, setResetLink] = useState<ResetLinkState | null>(null);
  const [passkeysToRemove, setPasskeysToRemove] = useState<AdminUser | null>(null);
  const [avatarToRemove, setAvatarToRemove] = useState<AdminUser | null>(null);
  const [resetMailTo, setResetMailTo] = useState<AdminUser | null>(null);
  const mailStatus = useMailStatus();

  const replace = (updated: AdminUser) =>
    setUsers((current) => {
      const list = current ?? [];
      return list.some((entry) => entry.id === updated.id)
        ? list.map((entry) => (entry.id === updated.id ? updated : entry))
        : [...list, updated];
    });

  const toggleActive = async (user: AdminUser) => {
    try {
      const updated = await adminApi.updateUser(user.id, { isActive: !user.isActive });
      replace(updated);
      toast.success(t(updated.isActive ? 'users.activated' : 'users.deactivated', { name: updated.name }));
    } catch (error) {
      toast.error(errorMessage(error, tAuth));
    }
  };

  const createResetLink = async (user: AdminUser) => {
    try {
      const link = await adminApi.createResetLink(user.id);
      setResetLink({ user, url: absoluteUrl(resetPath(link.token)), expiresAt: link.expiresAt });
    } catch (error) {
      toast.error(errorMessage(error, tAuth));
    }
  };

  const confirmResetMail = async () => {
    const user = resetMailTo;
    setResetMailTo(null);
    if (!user) return;
    const toastId = toast.loading(t('users.resetMailSending'));
    try {
      const link = await adminApi.createResetLink(user.id, { sendEmail: true });
      if (link.mail?.status === 'sent') {
        toast.success(t('users.resetMailSent', { email: user.email }), { id: toastId });
      } else {
        toast.dismiss(toastId);
        // The link exists anyway: show it to copy, with the reason.
        setResetLink({
          user,
          url: absoluteUrl(resetPath(link.token)),
          expiresAt: link.expiresAt,
          mailError: t('users.resetMailFailed', { message: failedMailText(t, link.mail) }),
        });
      }
    } catch (error) {
      toast.error(errorMessage(error, tAuth), { id: toastId });
    }
  };

  const confirmRemovePasskeys = async () => {
    const user = passkeysToRemove;
    setPasskeysToRemove(null);
    if (!user) return;
    try {
      const count = await deleteUserPasskeys(user.id);
      replace({ ...user, passkeyCount: 0 });
      toast.success(t('passkeys.admin.removed', { name: user.name, count }));
    } catch (error) {
      toast.error(errorMessage(error, tAuth));
    }
  };

  const confirmRemoveAvatar = async () => {
    const user = avatarToRemove;
    setAvatarToRemove(null);
    if (!user) return;
    try {
      const updated = await removeUserAvatar(user.id);
      replace(updated);
      if (updated.id === me?.id) setUser(updated);
      toast.success(t('avatar.admin.removed', { name: user.name }));
    } catch (error) {
      toast.error(errorMessage(error, tAuth));
    }
  };

  const confirmDelete = async () => {
    const user = toDelete;
    setToDelete(null);
    if (!user) return;
    try {
      const transferred = await adminApi.deleteUser(user.id);
      setUsers((current) => (current ?? []).filter((entry) => entry.id !== user.id));
      toast.success(t('users.deleted', { name: user.name, count: transferred }));
    } catch (error) {
      toast.error(errorMessage(error, tAuth));
    }
  };

  return (
    <SettingsSection
      title={t('users.title')}
      description={t('users.description')}
      actions={(
        <Button onClick={() => setDialog({ user: null })}>
          <UserPlus aria-hidden="true" />
          {t('users.create')}
        </Button>
      )}
    >
      <AdminLoadState status={status} onRetry={() => void reload()} />
      {status === 'ready' && users && (
        <ul className="divide-y rounded-lg border bg-card shadow-sm" aria-label={t('users.listLabel')}>
          {users.map((user) => {
            const isSelf = user.id === me?.id;
            return (
              <li key={user.id} className="flex items-start gap-3 p-4">
                <UserAvatar user={user} size="lg" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-medium">{user.name}</span>
                    {isSelf && <span className="text-xs text-muted-foreground">({t('users.you')})</span>}
                    <Badge variant={user.role === 'admin' ? 'default' : 'secondary'}>{t(`roles.${user.role}`)}</Badge>
                    {!user.isActive && <Badge variant="outline">{t('users.inactive')}</Badge>}
                  </div>
                  <p className="truncate text-sm text-muted-foreground">{user.email}</p>
                  <p className="text-xs text-muted-foreground">
                    {t('users.sessionCount', { count: user.sessionCount })}
                    {user.passkeyCount !== undefined && <>{' · '}{t('passkeys.admin.count', { count: user.passkeyCount })}</>}
                    {' · '}
                    {user.lastLoginAt
                      ? t('users.lastLogin', { date: formatDateTime(user.lastLoginAt, dateLocale, true) })
                      : t('users.neverLoggedIn')}
                  </p>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={t('users.actions', { name: user.name })}>
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64">
                    <DropdownMenuItem className="gap-2" onSelect={() => setDialog({ user })}>
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                      {t('users.edit')}
                    </DropdownMenuItem>
                    <DropdownMenuItem className="gap-2" disabled={isSelf} onSelect={() => void toggleActive(user)}>
                      <Power className="h-4 w-4" aria-hidden="true" />
                      {user.isActive ? t('users.deactivate') : t('users.activate')}
                    </DropdownMenuItem>
                    <DropdownMenuItem className="gap-2" disabled={!user.isActive} onSelect={() => void createResetLink(user)}>
                      <KeyRound className="h-4 w-4" aria-hidden="true" />
                      {t('users.resetLink')}
                    </DropdownMenuItem>
                    {mailStatus.canSendLinks && (
                      <DropdownMenuItem
                        className="gap-2"
                        disabled={!user.isActive || !isSendableAddress(user.email)}
                        onSelect={() => setResetMailTo(user)}
                      >
                        <Send className="h-4 w-4" aria-hidden="true" />
                        {t('users.resetMail')}
                      </DropdownMenuItem>
                    )}
                    {user.avatarUrl && (
                      <DropdownMenuItem className="gap-2" onSelect={() => setAvatarToRemove(user)}>
                        <ImageOff className="h-4 w-4" aria-hidden="true" />
                        {t('avatar.admin.remove')}
                      </DropdownMenuItem>
                    )}
                    {(user.passkeyCount ?? 0) > 0 && (
                      <DropdownMenuItem className="gap-2" onSelect={() => setPasskeysToRemove(user)}>
                        <FingerprintPattern className="h-4 w-4" aria-hidden="true" />
                        {t('passkeys.admin.remove')}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="gap-2 text-destructive-text focus:text-destructive-text"
                      disabled={isSelf}
                      onSelect={() => setToDelete(user)}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      {t('users.delete')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            );
          })}
        </ul>
      )}

      {dialog && (
        <UserDialog
          key={dialog.user?.id ?? 'new'}
          user={dialog.user}
          isSelf={dialog.user?.id === me?.id}
          open
          onOpenChange={(open) => !open && setDialog(null)}
          onSaved={(saved) => {
            replace(saved);
            if (saved.id === me?.id) setUser(saved);
            toast.success(t(dialog.user ? 'users.saved' : 'users.created', { name: saved.name }));
          }}
        />
      )}

      <ConfirmDialog
        open={avatarToRemove !== null}
        onOpenChange={(open) => !open && setAvatarToRemove(null)}
        title={t('avatar.admin.removeTitle', { name: avatarToRemove?.name ?? '' })}
        description={t('avatar.admin.removeDescription', { name: avatarToRemove?.name ?? '' })}
        confirmLabel={t('avatar.admin.remove')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void confirmRemoveAvatar()}
      />

      <ConfirmDialog
        open={resetMailTo !== null}
        onOpenChange={(open) => !open && setResetMailTo(null)}
        title={t('users.resetMailTitle', { name: resetMailTo?.name ?? '' })}
        description={t('users.resetMailDescription', { email: resetMailTo?.email ?? '' })}
        confirmLabel={t('users.resetMailConfirm')}
        cancelLabel={t('common.cancel')}
        destructive={false}
        onConfirm={() => void confirmResetMail()}
      />

      <ConfirmDialog
        open={passkeysToRemove !== null}
        onOpenChange={(open) => !open && setPasskeysToRemove(null)}
        title={t('passkeys.admin.removeTitle', { name: passkeysToRemove?.name ?? '' })}
        description={t('passkeys.admin.removeDescription', { name: passkeysToRemove?.name ?? '' })}
        confirmLabel={t('passkeys.admin.remove')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void confirmRemovePasskeys()}
      />

      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        title={t('users.deleteTitle', { name: toDelete?.name ?? '' })}
        description={t('users.deleteDescription', { count: toDelete?.sessionCount ?? 0 })}
        confirmLabel={t('users.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void confirmDelete()}
      />

      <Dialog open={resetLink !== null} onOpenChange={(open) => !open && setResetLink(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('users.resetLinkTitle', { name: resetLink?.user.name ?? '' })}</DialogTitle>
            <DialogDescription>{t('users.resetLinkDescription')}</DialogDescription>
          </DialogHeader>
          {resetLink?.mailError && (
            <p role="alert" className="flex gap-2 rounded-md border border-warning/60 bg-warning/10 p-3 text-sm text-warning-text">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {resetLink.mailError}
            </p>
          )}
          {resetLink && (
            <CopyField
              id="admin-reset-link"
              label={t('users.resetLinkLabel')}
              value={resetLink.url}
              hint={t('users.resetLinkExpires', { date: formatDateTime(resetLink.expiresAt, dateLocale, true) })}
            />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetLink(null)}>{t('common.close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsSection>
  );
}
