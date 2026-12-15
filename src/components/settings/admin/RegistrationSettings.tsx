import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/primitives/button';
import { Input } from '@/components/primitives/input';
import { Label } from '@/components/primitives/label';
import { FormMessage } from '@/components/auth/AuthFormFields';
import { describeAuthError } from '@/components/auth/authFormUtils';
import { useAuth } from '@/contexts/AuthContext';
import * as adminApi from '@/lib/api/admin';
import type { Registration } from '@/lib/api/types';
import { OptionGroup, SettingsCard, SettingsSection } from '../SettingsParts';
import { normalizeDomain } from '../settingsUtils';
import { AdminLoadState } from './AdminLoadState';
import { useAdminData } from './useAdminData';

const MAX_DOMAINS = 20;

const MODES: readonly Registration['mode'][] = ['invite', 'open'];

/** Settings tab "Registrierung" (admins): invitation only or open, optionally limited to e-mail domains. */
export function RegistrationSettings() {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { setRegistration, setBranding } = useAuth();
  const { data, setData, status, reload } = useAdminData((signal) => adminApi.getAdminSettings({ signal }));
  const [mode, setMode] = useState<Registration['mode']>('invite');
  const [domains, setDomains] = useState<string[]>([]);
  const [domainInput, setDomainInput] = useState('');
  const [domainError, setDomainError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!data) return;
    setMode(data.registration.mode);
    setDomains(data.registration.allowedDomains);
  }, [data]);

  const saved = data?.registration;
  const changed = !!saved && (saved.mode !== mode || saved.allowedDomains.join(',') !== domains.join(','));

  const addDomain = () => {
    if (domainInput.trim() === '') return;
    const domain = normalizeDomain(domainInput);
    if (!domain) {
      setDomainError(t('registration.domainInvalid'));
      return;
    }
    if (domains.length >= MAX_DOMAINS) {
      setDomainError(t('registration.domainLimit', { max: MAX_DOMAINS }));
      return;
    }
    setDomainError(null);
    setDomainInput('');
    if (!domains.includes(domain)) setDomains([...domains, domain]);
  };

  const handleDomainKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addDomain();
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const result = await adminApi.updateAdminSettings({ registration: { mode, allowedDomains: domains } });
      setData(result);
      setRegistration(result.registration);
      setBranding(result.branding);
      toast.success(t('registration.saved'));
    } catch (error) {
      const described = describeAuthError(error, tAuth);
      setFormError(described.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection title={t('registration.title')} description={t('registration.description')}>
      <AdminLoadState status={status} onRetry={() => void reload()} />
      {status === 'ready' && (
        <form noValidate onSubmit={handleSubmit} className="space-y-6">
          {formError && <FormMessage>{formError}</FormMessage>}
          <SettingsCard>
            <OptionGroup
              label={t('registration.mode.label')}
              value={mode}
              onChange={(next) => setMode(next)}
              options={MODES.map((option) => ({
                value: option,
                label: t(`registration.mode.${option}`),
                description: t(`registration.mode.${option}Description`),
              }))}
            />
          </SettingsCard>

          <SettingsCard title={t('registration.domains.title')} description={t('registration.domains.description')}>
            <div className="space-y-3">
              {domains.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('registration.domains.none')}</p>
              ) : (
                <ul className="flex flex-wrap gap-2" aria-label={t('registration.domains.listLabel')}>
                  {domains.map((domain) => (
                    <li key={domain} className="inline-flex items-center gap-1 rounded-full border bg-secondary py-0.5 pl-3 pr-1 text-sm">
                      {domain}
                      <Button
                        type="button"
                        variant="ghost"
                        size="none"
                        className="h-6 w-6 rounded-full"
                        aria-label={t('registration.domains.remove', { domain })}
                        onClick={() => setDomains(domains.filter((entry) => entry !== domain))}
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="space-y-2">
                <Label htmlFor="registration-domain">{t('registration.domains.add')}</Label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id="registration-domain"
                    value={domainInput}
                    placeholder="example.org"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      setDomainInput(event.target.value);
                      setDomainError(null);
                    }}
                    onKeyDown={handleDomainKey}
                    aria-invalid={domainError ? true : undefined}
                    aria-describedby={domainError ? 'registration-domain-error' : 'registration-domain-hint'}
                    className="sm:max-w-xs"
                  />
                  <Button type="button" variant="secondary" onClick={addDomain}>
                    <Plus aria-hidden="true" />
                    {t('registration.domains.addButton')}
                  </Button>
                </div>
                {domainError
                  ? <p id="registration-domain-error" className="text-sm text-destructive-text">{domainError}</p>
                  : <p id="registration-domain-hint" className="text-xs text-muted-foreground">{t('registration.domains.hint')}</p>}
              </div>
              {mode === 'invite' && domains.length > 0 && (
                <p className="text-sm text-muted-foreground">{t('registration.domains.inviteModeNote')}</p>
              )}
            </div>
          </SettingsCard>

          <Button type="submit" disabled={saving || !changed} aria-busy={saving}>
            {saving && <Loader2 className="animate-spin" aria-hidden="true" />}
            {t('common.save')}
          </Button>
        </form>
      )}
    </SettingsSection>
  );
}
