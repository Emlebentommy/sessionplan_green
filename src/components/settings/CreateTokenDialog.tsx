/**
 * CreateTokenDialog — creates a personal access token for the AI connection
 * (`POST /api/me/mcp/tokens`): name, permission (read, or read and edit) and
 * validity. Afterwards it shows the secret exactly once, with a copy button
 * and the ready `claude mcp add … --header` command. The secret only lives
 * in this dialog's state and is dropped when it closes.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, Loader2 } from 'lucide-react';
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
import { claudeCodeCommand, DEFAULT_TOKEN_EXPIRY_DAYS, TOKEN_NAME_MAX_LENGTH } from '@/components/ai/mcpConnect';
import { useAuth, useBranding } from '@/contexts/AuthContext';
import { createToken } from '@/lib/api/mcp';
import type { McpScope, McpToken } from '@/lib/api/types';
import { CopyField, OptionGroup } from './SettingsParts';

type TokenAccess = 'read' | 'write';

const SCOPES: Record<TokenAccess, McpScope[]> = {
  read: ['sessions:read'],
  write: ['sessions:read', 'sessions:write'],
};

interface CreateTokenDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** MCP endpoint, for the ready Claude Code command. */
  serverUrl: string;
  /** Allowed validity in days (server limits). */
  expiryOptions?: readonly number[];
  /** Preselected validity (default 90 days, else the first option). */
  defaultExpiry?: number;
  /** The login is older than 10 minutes: ask for the current password right away (`GET /api/me/mcp`). */
  reauthRequired?: boolean;
  /** A token was created (without its secret): add it to the list. */
  onCreated(token: McpToken): void;
}

const SECRET_FIELD_ID = 'mcp-token-secret';

export function CreateTokenDialog({
  open,
  onOpenChange,
  serverUrl,
  expiryOptions = DEFAULT_TOKEN_EXPIRY_DAYS,
  defaultExpiry = 90,
  reauthRequired = false,
  onCreated,
}: CreateTokenDialogProps) {
  const { t } = useTranslation('ai');
  const { t: tAuth } = useTranslation('auth');
  const { t: tAccount } = useTranslation('account');
  const { appName } = useBranding();
  const { user } = useAuth();
  const initialExpiry = expiryOptions.includes(defaultExpiry) ? defaultExpiry : expiryOptions[0];

  const [name, setName] = useState('');
  const [access, setAccess] = useState<TokenAccess>('write');
  const [expiry, setExpiry] = useState(String(initialExpiry));
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [needPassword, setNeedPassword] = useState(reauthRequired);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Every opening starts with an empty form; the secret of last time is gone.
  useEffect(() => {
    if (!open) return;
    setName('');
    setAccess('write');
    setExpiry(String(initialExpiry));
    setFieldErrors({});
    setFormError(null);
    setSaving(false);
    setSecret(null);
    setPassword('');
    setNeedPassword(reauthRequired);
  }, [open, initialExpiry, reauthRequired]);

  // The form is replaced by the secret: put the keyboard there (it selects the token for copying).
  useEffect(() => {
    if (secret) document.getElementById(SECRET_FIELD_ID)?.focus();
  }, [secret]);

  const handleOpenChange = (next: boolean) => {
    if (!next) setSecret(null);
    onOpenChange(next);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    const errors: FieldErrors = {};
    if (!trimmed) errors.name = t('createToken.nameRequired');
    else if (trimmed.length > TOKEN_NAME_MAX_LENGTH) errors.name = t('createToken.nameTooLong');
    if (needPassword && password === '') errors.currentPassword = t('createToken.passwordRequired');
    setFieldErrors(errors);
    setFormError(null);
    if (errors.name) {
      document.getElementById('mcp-token-name')?.focus();
      return;
    }
    if (errors.currentPassword) {
      passwordRef.current?.focus();
      return;
    }
    setSaving(true);
    try {
      const created = await createToken({
        name: trimmed,
        scopes: SCOPES[access],
        expiresInDays: Number(expiry),
        ...(needPassword ? { currentPassword: password } : {}),
      });
      setPassword('');
      setSecret(created.secret);
      onCreated(created.token);
    } catch (error) {
      const described = describeAuthError(error, tAuth, { shownFields: ['name', 'currentPassword'] });
      // The login got older than 10 minutes while the dialog was open: ask for the password now.
      if (described.fields.currentPassword) setNeedPassword(true);
      setFieldErrors(described.fields);
      setFormError(described.message);
      requestAnimationFrame(() => {
        if (described.fields.name) document.getElementById('mcp-token-name')?.focus();
        else if (described.fields.currentPassword) passwordRef.current?.focus();
      });
    } finally {
      setSaving(false);
    }
  };

  const expiryLabel = (days: number) => (days === 365 ? t('createToken.year') : t('createToken.days', { count: days }));

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-lg"
        // The secret is shown only once: a stray click next to the dialog, Escape or the "×" must
        // not throw it away – only "Fertig" closes the dialog then.
        hideClose={secret !== null}
        onInteractOutside={(event) => {
          if (secret) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (secret) event.preventDefault();
        }}
      >
        {secret ? (
          <>
            <DialogHeader>
              <DialogTitle>{t('createToken.createdTitle')}</DialogTitle>
              <DialogDescription>{t('createToken.createdDescription')}</DialogDescription>
            </DialogHeader>
            <div className="space-y-5">
              <CopyField id={SECRET_FIELD_ID} label={t('createToken.secretLabel')} value={secret} />
              <CopyField
                id="mcp-token-command"
                label={t('createToken.commandLabel')}
                value={claudeCodeCommand(serverUrl, secret)}
                hint={t('createToken.commandHint', { appName })}
              />
            </div>
            <DialogFooter>
              <Button type="button" onClick={() => handleOpenChange(false)}>{t('createToken.done')}</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('createToken.title')}</DialogTitle>
              <DialogDescription>{t('createToken.description')}</DialogDescription>
            </DialogHeader>
            <form noValidate onSubmit={handleSubmit} className="space-y-5" aria-busy={saving}>
              {formError && <FormMessage>{formError}</FormMessage>}
              <FormField
                id="mcp-token-name"
                label={t('createToken.name')}
                hint={t('createToken.nameHint')}
                placeholder={t('createToken.namePlaceholder')}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={TOKEN_NAME_MAX_LENGTH}
                autoComplete="off"
                error={fieldErrors.name}
              />
              <OptionGroup<TokenAccess>
                label={t('createToken.scope')}
                value={access}
                onChange={setAccess}
                options={[
                  { value: 'read', label: t('scopes.read'), description: t('scopes.readDescription') },
                  { value: 'write', label: t('scopes.write'), description: t('scopes.writeDescription') },
                ]}
              />
              <OptionGroup
                label={t('createToken.expiry')}
                value={expiry}
                onChange={setExpiry}
                options={expiryOptions.map((days) => ({ value: String(days), label: expiryLabel(days) }))}
              />
              {needPassword && (
                <>
                  {/* Lets password managers fill in the password of this account. */}
                  <input type="text" name="username" autoComplete="username" value={user?.email ?? ''} readOnly hidden />
                  <PasswordField
                    ref={passwordRef}
                    id="mcp-token-password"
                    label={t('createToken.password')}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    hint={t('createToken.passwordHint')}
                    error={fieldErrors.currentPassword}
                  />
                </>
              )}
              <DialogFooter className="gap-2">
                <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                  {tAccount('common.cancel')}
                </Button>
                <Button type="submit" disabled={saving} aria-busy={saving}>
                  {saving ? <Loader2 className="animate-spin" aria-hidden="true" /> : <KeyRound aria-hidden="true" />}
                  {t('createToken.submit')}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
