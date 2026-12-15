/**
 * CreateTokenDialog — creates a personal access token for the AI connection
 * (`POST /api/me/mcp/tokens`): name, permission (read, or read and edit) and
 * validity. Afterwards it shows the secret exactly once, with a copy button
 * and the ready `claude mcp add … --header` command. The secret only lives
 * in this dialog's state and is dropped when it closes.
 */
import { useEffect, useState, type FormEvent } from 'react';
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
import { FormField, FormMessage } from '@/components/auth/AuthFormFields';
import { describeAuthError, type FieldErrors } from '@/components/auth/authFormUtils';
import { claudeCodeCommand, DEFAULT_TOKEN_EXPIRY_DAYS, TOKEN_NAME_MAX_LENGTH } from '@/components/ai/mcpConnect';
import { useBranding } from '@/contexts/AuthContext';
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
  onCreated,
}: CreateTokenDialogProps) {
  const { t } = useTranslation('ai');
  const { t: tAuth } = useTranslation('auth');
  const { t: tAccount } = useTranslation('account');
  const { appName } = useBranding();
  const initialExpiry = expiryOptions.includes(defaultExpiry) ? defaultExpiry : expiryOptions[0];

  const [name, setName] = useState('');
  const [access, setAccess] = useState<TokenAccess>('write');
  const [expiry, setExpiry] = useState(String(initialExpiry));
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);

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
  }, [open, initialExpiry]);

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
    setFieldErrors(errors);
    setFormError(null);
    if (errors.name) {
      document.getElementById('mcp-token-name')?.focus();
      return;
    }
    setSaving(true);
    try {
      const created = await createToken({ name: trimmed, scopes: SCOPES[access], expiresInDays: Number(expiry) });
      setSecret(created.secret);
      onCreated(created.token);
    } catch (error) {
      const described = describeAuthError(error, tAuth, { shownFields: ['name'] });
      setFieldErrors(described.fields);
      setFormError(described.message);
      if (described.fields.name) document.getElementById('mcp-token-name')?.focus();
    } finally {
      setSaving(false);
    }
  };

  const expiryLabel = (days: number) => (days === 365 ? t('createToken.year') : t('createToken.days', { count: days }));

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-lg"
        // A stray click next to the dialog must not throw away a secret that is shown only once.
        onInteractOutside={(event) => {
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
