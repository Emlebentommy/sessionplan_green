import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { usePageTitle } from '@/hooks/usePageTitle';
import { getInviteInfo } from '@/lib/api/auth';
import type { InviteInfo } from '@/lib/api/types';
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
import { registerPath, ROUTES } from '@/lib/routes';

type InviteState =
  | { kind: 'none' }
  | { kind: 'checking' }
  | { kind: 'valid'; info: InviteInfo }
  | { kind: 'invalid' }
  | { kind: 'error' };

const emailDomain = (email: string) => email.trim().toLowerCase().split('@')[1] ?? '';

const toLoginLink = (label: string) => (
  <Link to={ROUTES.login} className="ui-focus rounded-sm font-medium text-primary-text underline underline-offset-4">
    {label}
  </Link>
);

/** `/register?invite=<token>` – create an account with an invitation or, if enabled, openly. */
export default function RegisterPage() {
  const { t } = useTranslation('auth');
  const { status, user, setupRequired, registration, register } = useAuth();
  const [searchParams] = useSearchParams();
  const inviteToken = searchParams.get('invite') ?? '';
  usePageTitle(t('register.title'));

  const [invite, setInvite] = useState<InviteState>(() => (inviteToken ? { kind: 'checking' } : { kind: 'none' }));
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!inviteToken) {
      setInvite({ kind: 'none' });
      return;
    }
    const controller = new AbortController();
    setInvite({ kind: 'checking' });
    getInviteInfo(inviteToken, { signal: controller.signal }).then(
      (info) => {
        setInvite(info.valid ? { kind: 'valid', info } : { kind: 'invalid' });
        if (info.valid && info.email) setEmail(info.email);
      },
      () => {
        if (!controller.signal.aborted) setInvite({ kind: 'error' });
      },
    );
    return () => controller.abort();
  }, [inviteToken]);

  if (status === 'loading' || invite.kind === 'checking') return <LoadingScreen />;
  if (status === 'error') return <AuthUnavailable />;
  if (setupRequired) return <Navigate to={ROUTES.setup} replace />;
  if (user) return <Navigate to={ROUTES.dashboard} replace />;

  const isOpen = registration.mode === 'open';

  if (invite.kind === 'invalid' || invite.kind === 'error') {
    return (
      <AuthLayout
        title={t('register.title')}
        footer={<p>{toLoginLink(t('common.toLogin'))}</p>}
      >
        <FormMessage>{invite.kind === 'invalid' ? t('register.inviteInvalid') : t('errors.network')}</FormMessage>
        {invite.kind === 'invalid' && isOpen && (
          <p className="mt-4 text-sm">
            <Link to={registerPath()} className="ui-focus rounded-sm font-medium text-primary-text underline underline-offset-4">
              {t('register.withoutInvite')}
            </Link>
          </p>
        )}
      </AuthLayout>
    );
  }

  if (invite.kind === 'none' && !isOpen) {
    return (
      <AuthLayout title={t('register.title')} footer={<p>{toLoginLink(t('common.toLogin'))}</p>}>
        <FormMessage tone="info">{t('register.inviteOnly')}</FormMessage>
      </AuthLayout>
    );
  }

  const inviteEmail = invite.kind === 'valid' ? invite.info.email : null;
  const allowedDomains = invite.kind === 'none' ? registration.allowedDomains : [];

  const focusFirstProblem = (errors: FieldErrors) => {
    if (errors.name) nameRef.current?.focus();
    else if (errors.email) emailRef.current?.focus();
    else if (errors.password) passwordRef.current?.focus();
    else alertRef.current?.focus();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors = validateAccountFields(t, { name, email, password });
    if (!errors.email && allowedDomains.length > 0 && !allowedDomains.includes(emailDomain(email))) {
      errors.email = t('register.domainNotAllowed', { domains: allowedDomains.join(', ') });
    }
    setFieldErrors(errors);
    setFormError(null);
    if (Object.keys(errors).length > 0) {
      focusFirstProblem(errors);
      return;
    }
    setSubmitting(true);
    try {
      await register({
        name: name.trim(),
        email: email.trim(),
        password,
        ...(invite.kind === 'valid' ? { inviteToken } : {}),
      });
    } catch (error) {
      const described = describeAuthError(error, t, { shownFields: ['name', 'email', 'password'] });
      setFieldErrors(described.fields);
      setFormError(described.message);
      setSubmitting(false);
      requestAnimationFrame(() => focusFirstProblem(described.fields));
    }
  };

  return (
    <AuthLayout
      title={t('register.title')}
      description={invite.kind === 'valid' ? t('register.invited') : undefined}
      showLoginMessage
      footer={<p>{t('register.haveAccount')} {toLoginLink(t('register.toLogin'))}</p>}
    >
      <form noValidate onSubmit={handleSubmit} className="space-y-5" aria-busy={submitting}>
        {formError && <FormMessage ref={alertRef}>{formError}</FormMessage>}
        <FormField
          ref={nameRef}
          id="register-name"
          label={t('fields.name')}
          autoComplete="name"
          required
          maxLength={NAME_MAX_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
          error={fieldErrors.name}
        />
        <FormField
          ref={emailRef}
          id="register-email"
          label={t('fields.email')}
          type="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={EMAIL_MAX_LENGTH}
          readOnly={!!inviteEmail}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={fieldErrors.email}
          hint={
            inviteEmail
              ? t('register.emailFromInvite')
              : allowedDomains.length > 0
                ? t('register.allowedDomains', { domains: allowedDomains.join(', ') })
                : undefined
          }
        />
        <PasswordField
          ref={passwordRef}
          id="register-password"
          label={t('fields.password')}
          autoComplete="new-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={fieldErrors.password}
          hint={t('fields.passwordHint', { min: PASSWORD_MIN_LENGTH })}
        />
        <Button type="submit" className="w-full" disabled={submitting}>
          {submitting && <Loader2 className="animate-spin" aria-hidden="true" />}
          {submitting ? t('register.submitting') : t('register.submit')}
        </Button>
      </form>
    </AuthLayout>
  );
}
