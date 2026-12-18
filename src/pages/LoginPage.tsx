import { useCallback, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { KeyRound, Loader2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { usePageTitle } from '@/hooks/usePageTitle';
import { describePasskeyLoginError, runPasskeyLogin, usePasskeyAutofill } from '@/hooks/usePasskeyAutofill';
import { Button } from '@/components/primitives/button';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { FormField, FormMessage, PasswordField } from '@/components/auth/AuthFormFields';
import { describeAuthError, validateAccountFields, type FieldErrors } from '@/components/auth/authFormUtils';
import { AuthUnavailable } from '@/components/auth/RequireAuth';
import { LoadingScreen } from '@/components/states/LoadingScreen';
import { ROUTES, safeNextPath } from '@/lib/routes';
import { passkeysSupported } from '@/lib/webauthn';

/**
 * `/login?next=<path>` – e-mail and password, or a passkey (autofill in the
 * e-mail field or the "Mit Passkey anmelden" button); afterwards back to
 * `next` (internal paths only) or the overview.
 */
export default function LoginPage() {
  const { t } = useTranslation('auth');
  const { status, user, setupRequired, registration, signOutReason, login, loginWithPasskey, passkeys } = useAuth();
  const [searchParams] = useSearchParams();
  const next = safeNextPath(searchParams.get('next')) ?? ROUTES.dashboard;
  usePageTitle(t('login.title'));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [formTone, setFormTone] = useState<'error' | 'info'>('error');
  const [submitting, setSubmitting] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [browserSupportsPasskeys] = useState(passkeysSupported);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const passkeyButtonRef = useRef<HTMLButtonElement>(null);

  const showPasskeyError = useCallback((error: unknown, fromButton = false) => {
    const message = describePasskeyLoginError(error, t);
    setFieldErrors({});
    setFormError(message?.text ?? null);
    setFormTone(message?.tone ?? 'error');
    if (message?.tone === 'error') requestAnimationFrame(() => alertRef.current?.focus());
    // Cancelled: the keyboard stays on the button (the browser's passkey dialog may have taken the focus).
    else if (fromButton) requestAnimationFrame(() => passkeyButtonRef.current?.focus());
  }, [t]);

  const showPasskeys = passkeys.enabled && browserSupportsPasskeys;
  const autofill = usePasskeyAutofill({
    enabled: status === 'ready' && !user && !setupRequired && showPasskeys,
    login: loginWithPasskey,
    onError: showPasskeyError,
  });

  if (status === 'loading') return <LoadingScreen />;
  if (status === 'error') return <AuthUnavailable />;
  if (setupRequired) return <Navigate to={ROUTES.setup} replace />;
  if (user) return <Navigate to={next} replace />;

  const focusFirstProblem = (errors: FieldErrors) => {
    if (errors.email) emailRef.current?.focus();
    else if (errors.password) passwordRef.current?.focus();
    else alertRef.current?.focus();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors = validateAccountFields(t, { email, passwordForLogin: password });
    setFieldErrors(errors);
    setFormError(null);
    if (Object.keys(errors).length > 0) {
      focusFirstProblem(errors);
      return;
    }
    setSubmitting(true);
    autofill.pause();
    try {
      await login(email.trim(), password);
      // The page re-renders with the user and redirects to `next`.
    } catch (error) {
      const described = describeAuthError(error, t, {
        shownFields: ['email', 'password'],
        unauthenticatedMessage: t('login.invalidCredentials'),
      });
      setFieldErrors(described.fields);
      setFormError(described.message);
      setFormTone('error');
      setSubmitting(false);
      autofill.resume();
      requestAnimationFrame(() => focusFirstProblem(described.fields));
    }
  };

  const handlePasskeyLogin = async () => {
    if (submitting || passkeyBusy) return;
    // Only one WebAuthn request may be pending: end the autofill request first.
    autofill.pause();
    setPasskeyBusy(true);
    setFormError(null);
    setFieldErrors({});
    try {
      await runPasskeyLogin(loginWithPasskey);
      // The page re-renders with the user and redirects to `next`.
    } catch (error) {
      showPasskeyError(error, true);
      setPasskeyBusy(false);
      autofill.resume();
    }
  };

  const busy = submitting || passkeyBusy;

  return (
    <AuthLayout
      title={t('login.title')}
      showLoginMessage
      footer={
        <>
          {registration.mode === 'open' && (
            <p>
              {t('login.noAccount')}{' '}
              <Link to={ROUTES.register} className="ui-focus rounded-sm font-medium text-primary-text underline underline-offset-4">
                {t('login.toRegister')}
              </Link>
            </p>
          )}
          <p>{t('login.forgotPassword')}</p>
        </>
      }
    >
      <form noValidate onSubmit={handleSubmit} className="space-y-5" aria-busy={busy}>
        {signOutReason === 'expired' && !formError && <FormMessage tone="info">{t('login.expired')}</FormMessage>}
        {formError && <FormMessage ref={alertRef} tone={formTone}>{formError}</FormMessage>}
        <FormField
          ref={emailRef}
          id="login-email"
          label={t('fields.email')}
          type="email"
          // "webauthn" lets the browser offer passkeys here (autofill, conditional UI).
          autoComplete={showPasskeys ? 'username webauthn' : 'email'}
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={fieldErrors.email}
        />
        <PasswordField
          ref={passwordRef}
          id="login-password"
          label={t('fields.password')}
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={fieldErrors.password}
        />
        <Button type="submit" className="w-full" disabled={busy}>
          {submitting && <Loader2 className="animate-spin" aria-hidden="true" />}
          {submitting ? t('login.submitting') : t('login.submit')}
        </Button>
        {showPasskeys && (
          <>
            <div className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden="true">
              <span className="h-px flex-1 bg-border" />
              {t('login.passkey.or')}
              <span className="h-px flex-1 bg-border" />
            </div>
            <Button
              ref={passkeyButtonRef}
              type="button"
              variant="outline"
              // Not `disabled`: a disabled button loses the keyboard focus (to <body>) while the
              // passkey request runs; aria-disabled keeps it here and the handler ignores clicks.
              className="w-full aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              aria-disabled={busy || undefined}
              aria-busy={passkeyBusy}
              onClick={() => void handlePasskeyLogin()}
            >
              {passkeyBusy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <KeyRound aria-hidden="true" />}
              {passkeyBusy ? t('login.passkey.busy') : t('login.passkey.button')}
            </Button>
          </>
        )}
      </form>
    </AuthLayout>
  );
}
