import { useRef, useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { usePageTitle } from '@/hooks/usePageTitle';
import { ApiError } from '@/lib/api/client';
import { Button } from '@/components/primitives/button';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { FormField, FormMessage, PasswordField } from '@/components/auth/AuthFormFields';
import {
  describeAuthError,
  EMAIL_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  validateAccountFields,
  type FieldErrors,
} from '@/components/auth/authFormUtils';
import { AuthUnavailable } from '@/components/auth/RequireAuth';
import { LoadingScreen } from '@/components/states/LoadingScreen';
import { ROUTES } from '@/lib/routes';

/** `/setup` – first start: creates the first admin account. Only reachable while no account exists. */
export default function SetupPage() {
  const { t } = useTranslation('auth');
  const { status, user, setupRequired, setupTokenRequired, setup, refresh } = useAuth();
  usePageTitle(t('setup.title'));

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const refs = {
    name: useRef<HTMLInputElement>(null),
    email: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
    setupToken: useRef<HTMLInputElement>(null),
  };
  const alertRef = useRef<HTMLDivElement>(null);

  if (status === 'loading') return <LoadingScreen />;
  if (status === 'error') return <AuthUnavailable />;
  if (!setupRequired) return <Navigate to={user ? ROUTES.dashboard : ROUTES.login} replace />;

  const focusFirstProblem = (errors: FieldErrors) => {
    const field = (['name', 'email', 'password', 'setupToken'] as const).find((key) => errors[key]);
    (field ? refs[field].current : alertRef.current)?.focus();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors = validateAccountFields(t, { name, email, password });
    if (setupTokenRequired && setupToken.trim() === '') errors.setupToken = t('setup.tokenRequired');
    setFieldErrors(errors);
    setFormError(null);
    if (Object.keys(errors).length > 0) {
      focusFirstProblem(errors);
      return;
    }
    setSubmitting(true);
    try {
      await setup({
        name: name.trim(),
        email: email.trim(),
        password,
        ...(setupTokenRequired ? { setupToken: setupToken.trim() } : {}),
      });
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.code === 'setup_done') {
        // Someone else finished the setup meanwhile: the new state leads to the login page.
        await refresh().catch(() => setFormError(t('setup.alreadyDone')));
        return;
      }
      if (error instanceof ApiError && error.code === 'forbidden') {
        const errors = { setupToken: t('setup.tokenWrong') };
        setFieldErrors(errors);
        requestAnimationFrame(() => focusFirstProblem(errors));
        return;
      }
      const described = describeAuthError(error, t, { shownFields: ['name', 'email', 'password', 'setupToken'] });
      setFieldErrors(described.fields);
      setFormError(described.message);
      requestAnimationFrame(() => focusFirstProblem(described.fields));
    }
  };

  return (
    <AuthLayout title={t('setup.title')} description={t('setup.description')}>
      <form noValidate onSubmit={handleSubmit} className="space-y-5" aria-busy={submitting}>
        {formError && <FormMessage ref={alertRef}>{formError}</FormMessage>}
        <FormField
          ref={refs.name}
          id="setup-name"
          label={t('fields.name')}
          autoComplete="name"
          required
          maxLength={NAME_MAX_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
          error={fieldErrors.name}
        />
        <FormField
          ref={refs.email}
          id="setup-email"
          label={t('fields.email')}
          type="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={EMAIL_MAX_LENGTH}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={fieldErrors.email}
        />
        <PasswordField
          ref={refs.password}
          id="setup-password"
          label={t('fields.password')}
          autoComplete="new-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={fieldErrors.password}
          hint={t('fields.passwordHint', { min: PASSWORD_MIN_LENGTH })}
        />
        {setupTokenRequired && (
          <PasswordField
            ref={refs.setupToken}
            id="setup-token"
            label={t('setup.token')}
            autoComplete="off"
            required
            value={setupToken}
            onChange={(event) => setSetupToken(event.target.value)}
            error={fieldErrors.setupToken}
            hint={t('setup.tokenHint')}
          />
        )}
        <Button type="submit" className="w-full" disabled={submitting}>
          {submitting && <Loader2 className="animate-spin" aria-hidden="true" />}
          {submitting ? t('setup.submitting') : t('setup.submit')}
        </Button>
      </form>
    </AuthLayout>
  );
}
