import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/primitives/button';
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
import { changePassword, updateMe, type ProfilePatch } from '@/lib/api/me';
import { LOCALES, type Locale } from '@/lib/i18n';
import { OptionGroup, SettingsCard, SettingsSection } from './SettingsParts';
import { PasskeySettings } from './PasskeySettings';
import { AvatarSettings } from './AvatarSettings';

/** Native names: each option reads in its own language. */
const LANGUAGE_NAMES: Record<Locale, string> = { de: 'Deutsch', en: 'English' };

function ProfileForm() {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { user, setUser } = useAuth();
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setName(user?.name ?? '');
    setEmail(user?.email ?? '');
  }, [user?.name, user?.email]);

  if (!user) return null;
  const patch: ProfilePatch = {};
  if (name.trim() !== user.name) patch.name = name.trim();
  if (email.trim().toLowerCase() !== user.email) patch.email = email.trim();
  const changed = Object.keys(patch).length > 0;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors = validateAccountFields(tAuth, { name, email });
    setFieldErrors(errors);
    setFormError(null);
    if (errors.name || errors.email) {
      (errors.name ? nameRef : emailRef).current?.focus();
      return;
    }
    if (!changed) return;
    setSaving(true);
    try {
      setUser(await updateMe(patch));
      toast.success(t('profile.saved'));
    } catch (error) {
      const described = describeAuthError(error, tAuth, { shownFields: ['name', 'email'] });
      setFieldErrors(described.fields);
      setFormError(described.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard title={t('profile.account.title')}>
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        {formError && <FormMessage>{formError}</FormMessage>}
        <FormField
          ref={nameRef}
          id="profile-name"
          label={t('profile.account.name')}
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="name"
          maxLength={NAME_MAX_LENGTH}
          required
          error={fieldErrors.name}
        />
        <FormField
          ref={emailRef}
          id="profile-email"
          type="email"
          label={t('profile.account.email')}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="email"
          maxLength={EMAIL_MAX_LENGTH}
          required
          error={fieldErrors.email}
        />
        <p className="text-sm text-muted-foreground">
          {t('profile.account.roleInfo', { role: t(`roles.${user.role}`) })}
        </p>
        <Button type="submit" disabled={saving || !changed} aria-busy={saving}>
          {saving && <Loader2 className="animate-spin" aria-hidden="true" />}
          {t('profile.account.save')}
        </Button>
      </form>
    </SettingsCard>
  );
}

function PasswordForm() {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { user } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const refs = {
    currentPassword: useRef<HTMLInputElement>(null),
    newPassword: useRef<HTMLInputElement>(null),
    repeat: useRef<HTMLInputElement>(null),
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors: FieldErrors = {};
    if (current === '') errors.currentPassword = t('profile.password.currentRequired');
    const lengthError = validateAccountFields(tAuth, { password: next }).password;
    if (lengthError) errors.newPassword = lengthError;
    else if (next !== repeat) errors.repeat = t('profile.password.mismatch');
    setFieldErrors(errors);
    setFormError(null);
    const firstProblem = (['currentPassword', 'newPassword', 'repeat'] as const).find((key) => errors[key]);
    if (firstProblem) {
      refs[firstProblem].current?.focus();
      return;
    }
    setSaving(true);
    try {
      await changePassword({ currentPassword: current, newPassword: next });
      setCurrent('');
      setNext('');
      setRepeat('');
      toast.success(t('profile.password.changed'));
    } catch (error) {
      const described = describeAuthError(error, tAuth, { shownFields: ['currentPassword', 'newPassword'] });
      setFieldErrors(described.fields);
      setFormError(described.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard title={t('profile.password.title')} description={t('profile.password.description')}>
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        {formError && <FormMessage>{formError}</FormMessage>}
        {/* Lets password managers attach the new password to the right account. */}
        <input type="text" name="username" autoComplete="username" value={user?.email ?? ''} readOnly hidden />
        <PasswordField
          ref={refs.currentPassword}
          id="password-current"
          label={t('profile.password.current')}
          value={current}
          onChange={(event) => setCurrent(event.target.value)}
          autoComplete="current-password"
          error={fieldErrors.currentPassword}
        />
        <PasswordField
          ref={refs.newPassword}
          id="password-new"
          label={t('profile.password.new')}
          value={next}
          onChange={(event) => setNext(event.target.value)}
          autoComplete="new-password"
          maxLength={PASSWORD_MAX_LENGTH}
          hint={t('profile.password.hint', { min: PASSWORD_MIN_LENGTH })}
          error={fieldErrors.newPassword}
        />
        <PasswordField
          ref={refs.repeat}
          id="password-repeat"
          label={t('profile.password.repeat')}
          value={repeat}
          onChange={(event) => setRepeat(event.target.value)}
          autoComplete="new-password"
          maxLength={PASSWORD_MAX_LENGTH}
          error={fieldErrors.repeat}
        />
        <Button type="submit" disabled={saving} aria-busy={saving}>
          {saving && <Loader2 className="animate-spin" aria-hidden="true" />}
          {t('profile.password.submit')}
        </Button>
      </form>
    </SettingsCard>
  );
}

/** Settings tab "Profil": name, e-mail, password, language. */
export function ProfileSettings() {
  const { t } = useTranslation('account');
  const { locale, setLocale } = useLocale();
  return (
    <SettingsSection title={t('profile.title')} description={t('profile.description')}>
      <AvatarSettings />
      <ProfileForm />
      <PasswordForm />
      <PasskeySettings />
      <SettingsCard>
        <OptionGroup
          label={t('profile.language.label')}
          description={t('profile.language.description')}
          value={locale}
          onChange={setLocale}
          options={LOCALES.map((option) => ({ value: option, label: LANGUAGE_NAMES[option] }))}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
