import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { KeyRound, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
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
import { FormField, FormMessage, PasswordField } from '@/components/auth/AuthFormFields';
import { describeAuthError, type FieldErrors } from '@/components/auth/authFormUtils';
import { useAuth } from '@/contexts/AuthContext';
import { useLocale } from '@/contexts/LocaleContext';
import { signalAcceptedPasskeys } from '@/hooks/usePasskeyAutofill';
import {
  createPasskey,
  deletePasskey,
  getPasskeyCreationOptions,
  listPasskeys,
  passkeyErrorReason,
  renamePasskey,
} from '@/lib/api/passkeys';
import type { Passkey, PasskeyList } from '@/lib/api/types';
import {
  classifyWebAuthnError,
  createPasskeyCredential,
  isWebAuthnDomError,
  passkeysSupported,
  signalCurrentUserDetails,
} from '@/lib/webauthn';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { SettingsCard } from './SettingsParts';
import { errorMessage, formatDateTime } from './settingsUtils';

/** Same limit as the server (`SP_PASSKEY_NAME_MAX`). */
export const PASSKEY_NAME_MAX_LENGTH = 100;

interface DescribedPasskeyError {
  message: string | null;
  tone: 'error' | 'info';
  fields: FieldErrors;
}

/** Message for a failed "add passkey" attempt (browser error, API reason or general API error). */
function describePasskeySetupError(error: unknown, t: TFunction<'account'>, tAuth: TFunction<'auth'>): DescribedPasskeyError {
  if (isWebAuthnDomError(error)) {
    const kind = classifyWebAuthnError(error);
    if (kind === 'aborted') return { message: null, tone: 'info', fields: {} };
    if (kind === 'cancelled') return { message: t('passkeys.errors.cancelled'), tone: 'info', fields: {} };
    const key = kind === 'unknown' ? 'rejected' : kind;
    return { message: t(`passkeys.errors.${key}`), tone: 'error', fields: {} };
  }
  switch (passkeyErrorReason(error)) {
    case 'duplicate':
      return { message: t('passkeys.errors.duplicate'), tone: 'error', fields: {} };
    case 'challenge_invalid':
      return { message: t('passkeys.errors.expired'), tone: 'error', fields: {} };
    case 'rejected':
    case 'malformed':
      return { message: t('passkeys.errors.rejected'), tone: 'error', fields: {} };
    default: {
      const described = describeAuthError(error, tAuth, { shownFields: ['currentPassword', 'name'] });
      return { message: described.message, tone: 'error', fields: described.fields };
    }
  }
}

interface AddPasskeyDialogProps {
  open: boolean;
  /** The login is older than 10 minutes: ask for the password right away. */
  reauthRequired: boolean;
  onOpenChange(open: boolean): void;
  onAdded(passkey: Passkey): void;
}

function AddPasskeyDialog({ open, reauthRequired, onOpenChange, onAdded }: AddPasskeyDialogProps) {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { user } = useAuth();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [needPassword, setNeedPassword] = useState(reauthRequired);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<{ text: string; tone: 'error' | 'info' } | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage(null);
    if (needPassword && password === '') {
      setFieldErrors({ currentPassword: t('passkeys.addDialog.passwordRequired') });
      passwordRef.current?.focus();
      return;
    }
    if (name.trim().length > PASSKEY_NAME_MAX_LENGTH) {
      setFieldErrors({ name: t('passkeys.renameDialog.nameTooLong', { max: PASSKEY_NAME_MAX_LENGTH }) });
      nameRef.current?.focus();
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      const options = await getPasskeyCreationOptions(needPassword ? { currentPassword: password } : {});
      const credential = await createPasskeyCredential(options.publicKey);
      const passkey = await createPasskey(credential, name);
      onAdded(passkey);
      onOpenChange(false);
    } catch (error) {
      const described = describePasskeySetupError(error, t, tAuth);
      if (described.fields.currentPassword) setNeedPassword(true);
      setFieldErrors(described.fields);
      setMessage(described.message ? { text: described.message, tone: described.tone } : null);
      requestAnimationFrame(() => {
        if (described.fields.currentPassword) passwordRef.current?.focus();
        else if (described.fields.name) nameRef.current?.focus();
        else if (described.message && described.tone === 'error') alertRef.current?.focus();
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('passkeys.addDialog.title')}</DialogTitle>
          <DialogDescription>{t('passkeys.addDialog.description')}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={handleSubmit} className="space-y-4" aria-busy={busy}>
          {message && <FormMessage ref={alertRef} tone={message.tone}>{message.text}</FormMessage>}
          <FormField
            ref={nameRef}
            id="passkey-add-name"
            label={t('passkeys.addDialog.name')}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={PASSKEY_NAME_MAX_LENGTH}
            autoComplete="off"
            hint={t('passkeys.addDialog.nameHint')}
            error={fieldErrors.name}
          />
          {needPassword && (
            <>
              {/* Lets password managers fill in the password of this account. */}
              <input type="text" name="username" autoComplete="username" value={user?.email ?? ''} readOnly hidden />
              <PasswordField
                ref={passwordRef}
                id="passkey-add-password"
                label={t('passkeys.addDialog.password')}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                hint={t('passkeys.addDialog.passwordHint')}
                error={fieldErrors.currentPassword}
              />
            </>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy} aria-busy={busy}>
              {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <KeyRound aria-hidden="true" />}
              {busy ? t('passkeys.addDialog.submitting') : t('passkeys.addDialog.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface RenamePasskeyDialogProps {
  passkey: Passkey;
  onOpenChange(open: boolean): void;
  onRenamed(passkey: Passkey): void;
}

function RenamePasskeyDialog({ passkey, onOpenChange, onRenamed }: RenamePasskeyDialogProps) {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const [name, setName] = useState(passkey.name);
  const [error, setError] = useState<string | undefined>(undefined);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === '') {
      setError(t('passkeys.renameDialog.nameRequired'));
      nameRef.current?.focus();
      return;
    }
    setError(undefined);
    setFormError(null);
    if (trimmed === passkey.name) {
      onOpenChange(false);
      return;
    }
    setSaving(true);
    try {
      onRenamed(await renamePasskey(passkey.id, trimmed));
      onOpenChange(false);
    } catch (failure) {
      const described = describeAuthError(failure, tAuth, { shownFields: ['name'] });
      setError(described.fields.name);
      setFormError(described.message);
      if (described.fields.name) nameRef.current?.focus();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('passkeys.renameDialog.title')}</DialogTitle>
          <DialogDescription>{t('passkeys.renameDialog.description')}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={handleSubmit} className="space-y-4">
          {formError && <FormMessage>{formError}</FormMessage>}
          <FormField
            ref={nameRef}
            id="passkey-rename-name"
            label={t('passkeys.renameDialog.name')}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={PASSKEY_NAME_MAX_LENGTH}
            autoComplete="off"
            required
            error={error}
          />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={saving} aria-busy={saving}>
              {saving && <Loader2 className="animate-spin" aria-hidden="true" />}
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type LoadStatus = 'loading' | 'ready' | 'error';

/**
 * Settings → Profil: the person's passkeys (list, add, rename, remove).
 * Adding needs a login younger than 10 minutes or the current password.
 */
export function PasskeySettings() {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { dateLocale } = useLocale();
  const { user } = useAuth();
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [list, setList] = useState<PasskeyList | null>(null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Passkey | null>(null);
  const [toDelete, setToDelete] = useState<Passkey | null>(null);
  const [browserSupport] = useState(passkeysSupported);

  const load = useCallback(async (signal?: AbortSignal): Promise<PasskeyList> => {
    const data = await listPasskeys({ signal });
    setList(data);
    setStatus('ready');
    return data;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch(() => {
      if (!controller.signal.aborted) setStatus('error');
    });
    return () => controller.abort();
  }, [load]);

  /** Reload after a change; the current list stays visible if that fails. */
  const reload = async (): Promise<PasskeyList | null> => {
    try {
      return await load();
    } catch (error) {
      toast.error(errorMessage(error, tAuth));
      return null;
    }
  };

  const retry = () => {
    setStatus('loading');
    load().catch(() => setStatus('error'));
  };

  // Name or e-mail changed in the profile form: tell the password manager
  // (WebAuthn Signal API, best effort) so the passkey shows the new details.
  const shownDetails = useRef<{ name: string; email: string } | null>(null);
  useEffect(() => {
    if (!user) return;
    const previous = shownDetails.current;
    shownDetails.current = { name: user.name, email: user.email };
    if (!previous || (previous.name === user.name && previous.email === user.email)) return;
    if (list?.rpId && list.userHandle && list.passkeys.length > 0) {
      void signalCurrentUserDetails(list.rpId, list.userHandle, user.email, user.name);
    }
  }, [user, list]);

  const confirmDelete = async () => {
    const passkey = toDelete;
    setToDelete(null);
    if (!passkey) return;
    try {
      await deletePasskey(passkey.id);
      toast.success(t('passkeys.deleted', { name: passkey.name }));
      const fresh = await reload();
      if (fresh) void signalAcceptedPasskeys(fresh);
    } catch (error) {
      toast.error(errorMessage(error, tAuth));
    }
  };

  const passkeys = list?.passkeys ?? [];
  const enabled = list?.enabled ?? false;
  const limitReached = list !== null && passkeys.length >= list.max;
  const canAdd = status === 'ready' && enabled && browserSupport && !limitReached;

  return (
    <SettingsCard title={t('passkeys.title')} description={t('passkeys.description')}>
      <div className="space-y-4">
        {status === 'loading' && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t('common.loading')}
          </p>
        )}
        {status === 'error' && (
          <FormMessage>
            {t('common.loadFailed')}{' '}
            <Button variant="link" className="h-auto p-0" onClick={retry}>
              {t('common.retry')}
            </Button>
          </FormMessage>
        )}
        {status === 'ready' && list && (
          <>
            {!enabled && <FormMessage tone="info">{t('passkeys.disabled')}</FormMessage>}
            {enabled && !browserSupport && <FormMessage tone="info">{t('passkeys.unsupported')}</FormMessage>}
            {passkeys.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('passkeys.empty')}</p>
            ) : (
              <ul className="divide-y rounded-md border" aria-label={t('passkeys.listLabel')}>
                {passkeys.map((passkey) => (
                  <li key={passkey.id} className="flex items-start gap-3 p-3">
                    <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="break-words font-medium">{passkey.name}</span>
                        <Badge variant={passkey.synced ? 'secondary' : 'outline'} title={passkey.synced ? t('passkeys.syncedHint') : undefined}>
                          {passkey.synced ? t('passkeys.synced') : t('passkeys.deviceBound')}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {t('passkeys.created', { date: formatDateTime(passkey.createdAt, dateLocale) })}
                        {' · '}
                        {passkey.lastUsedAt
                          ? t('passkeys.lastUsed', { date: formatDateTime(passkey.lastUsedAt, dateLocale, true) })
                          : t('passkeys.neverUsed')}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('passkeys.renameLabel', { name: passkey.name })}
                        title={t('passkeys.rename')}
                        onClick={() => setRenaming(passkey)}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-destructive-text"
                        aria-label={t('passkeys.deleteLabel', { name: passkey.name })}
                        title={t('passkeys.delete')}
                        onClick={() => setToDelete(passkey)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {limitReached && <p className="text-sm text-muted-foreground">{t('passkeys.limitReached', { max: list.max })}</p>}
            {enabled && browserSupport && (
              <Button variant="outline" disabled={!canAdd} onClick={() => setAdding(true)}>
                <Plus aria-hidden="true" />
                {t('passkeys.add')}
              </Button>
            )}
          </>
        )}
      </div>

      {adding && list && (
        <AddPasskeyDialog
          open
          reauthRequired={list.reauthRequired}
          onOpenChange={(open) => !open && setAdding(false)}
          onAdded={(passkey) => {
            toast.success(t('passkeys.added', { name: passkey.name }));
            void reload();
          }}
        />
      )}

      {renaming && (
        <RenamePasskeyDialog
          key={renaming.id}
          passkey={renaming}
          onOpenChange={(open) => !open && setRenaming(null)}
          onRenamed={(updated) => {
            setList((current) => current && {
              ...current,
              passkeys: current.passkeys.map((entry) => (entry.id === updated.id ? updated : entry)),
            });
            toast.success(t('passkeys.renamed'));
          }}
        />
      )}

      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        title={t('passkeys.deleteDialog.title', { name: toDelete?.name ?? '' })}
        description={t('passkeys.deleteDialog.description')}
        confirmLabel={t('passkeys.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void confirmDelete()}
      />
    </SettingsCard>
  );
}
