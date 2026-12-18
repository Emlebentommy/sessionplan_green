import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { usePageTitle } from '@/hooks/usePageTitle';
import { getResetInfo } from '@/lib/api/auth';
import { Button } from '@/components/primitives/button';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { FormMessage, PasswordField } from '@/components/auth/AuthFormFields';
import {
  describeAuthError,
  PASSWORD_MIN_LENGTH,
  validateAccountFields,
  type FieldErrors,
} from '@/components/auth/authFormUtils';
import { LoadingScreen } from '@/components/states/LoadingScreen';
import { ROUTES } from '@/lib/routes';

type LinkState =
  | { kind: 'checking' }
  | { kind: 'valid'; email: string | null }
  | { kind: 'invalid' }
  | { kind: 'error' };

/** `/reset/:token` – set a new password with a reset link created by an admin; logs the person in. */
export default function ResetPasswordPage() {
  const { t } = useTranslation('auth');
  const { token = '' } = useParams<{ token: string }>();
  const { resetPassword } = useAuth();
  const navigate = useNavigate();
  usePageTitle(t('reset.title'));

  const [link, setLink] = useState<LinkState>({ kind: 'checking' });
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLink({ kind: 'checking' });
    getResetInfo(token, { signal: controller.signal }).then(
      (info) => setLink(info.valid ? { kind: 'valid', email: info.email } : { kind: 'invalid' }),
      () => {
        if (!controller.signal.aborted) setLink({ kind: 'error' });
      },
    );
    return () => controller.abort();
  }, [token]);

  if (link.kind === 'checking') return <LoadingScreen />;

  const loginLink = (
    <p>
      <Link to={ROUTES.login} className="ui-focus rounded-sm font-medium text-primary-text underline underline-offset-4">
        {t('common.toLogin')}
      </Link>
    </p>
  );

  if (link.kind !== 'valid') {
    return (
      <AuthLayout title={t('reset.title')} footer={loginLink}>
        <FormMessage>{link.kind === 'invalid' ? t('reset.invalid') : t('errors.network')}</FormMessage>
      </AuthLayout>
    );
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors = validateAccountFields(t, { password });
    setFieldErrors(errors);
    setFormError(null);
    if (errors.password) {
      passwordRef.current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      await resetPassword(token, password);
      navigate(ROUTES.dashboard, { replace: true });
    } catch (error) {
      // A token problem (422 `fields.token`) becomes the form-level message.
      const described = describeAuthError(error, t, { shownFields: ['password'] });
      setFieldErrors(described.fields);
      setFormError(described.message);
      setSubmitting(false);
      requestAnimationFrame(() => (described.fields.password ? passwordRef.current : alertRef.current)?.focus());
    }
  };

  return (
    <AuthLayout
      title={t('reset.title')}
      description={link.email ? t('reset.forAccount', { email: link.email }) : undefined}
      footer={loginLink}
    >
      <form noValidate onSubmit={handleSubmit} className="space-y-5" aria-busy={submitting}>
        {formError && <FormMessage ref={alertRef}>{formError}</FormMessage>}
        {link.email && (
          <input type="email" name="email" autoComplete="username" value={link.email} readOnly hidden />
        )}
        <PasswordField
          ref={passwordRef}
          id="reset-password"
          label={t('reset.newPassword')}
          autoComplete="new-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={fieldErrors.password}
          hint={t('fields.passwordHint', { min: PASSWORD_MIN_LENGTH })}
        />
        <Button type="submit" className="w-full" disabled={submitting}>
          {submitting && <Loader2 className="animate-spin" aria-hidden="true" />}
          {submitting ? t('reset.submitting') : t('reset.submit')}
        </Button>
      </form>
    </AuthLayout>
  );
}
