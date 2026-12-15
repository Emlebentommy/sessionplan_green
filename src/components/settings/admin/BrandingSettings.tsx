import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useTheme } from 'next-themes';
import { ImageUp, Loader2, Trash2, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button, buttonVariants } from '@/components/primitives/button';
import { Label } from '@/components/primitives/label';
import { Textarea } from '@/components/primitives/textarea';
import { FormField, FormMessage } from '@/components/auth/AuthFormFields';
import { describeAuthError, type FieldErrors } from '@/components/auth/authFormUtils';
import { useAuth } from '@/contexts/AuthContext';
import * as adminApi from '@/lib/api/admin';
import type { Branding } from '@/lib/api/types';
import {
  BUILT_IN_ACCENT,
  FONT_FAMILY_OPTIONS,
  FONT_FAMILY_VALUES,
  isFontFamilyPreference,
  scopedAccentVariables,
  type FontFamilyPreference,
} from '@/lib/theme/design';
import { AccentColorField } from '../AccentColorField';
import { OptionGroup, SettingsCard, SettingsSection } from '../SettingsParts';
import { readFileAsDataUrl } from '../settingsUtils';
import { AdminLoadState } from './AdminLoadState';
import { useAdminData } from './useAdminData';

const APP_NAME_MAX_LENGTH = 60;
const LOGIN_MESSAGE_MAX_LENGTH = 1000;
const LOGO_MAX_BYTES = 256 * 1024;
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'] as const;
const DEFAULT_LOGO = '/pwa/favicon.svg';
/** CSS font stack of the built-in font (Archivo, `--font-sans` in ui-theme.css). */
const BUILT_IN_FONT_STACK = "'Archivo', system-ui, sans-serif";

/** The organisation font of a branding; null (or unknown) = built-in Archivo. */
const brandingFont = (branding: Pick<Branding, 'fontFamily'>): FontFamilyPreference =>
  isFontFamilyPreference(branding.fontFamily) ? branding.fontFamily : 'archivo';

/** CSS `font-family` for a font option (previews). */
const fontStack = (font: FontFamilyPreference): string => FONT_FAMILY_VALUES[font] ?? BUILT_IN_FONT_STACK;

/** Server field names (`branding.appName` …) → form fields. */
const brandingFields = (fields: FieldErrors): FieldErrors =>
  Object.fromEntries(Object.entries(fields).map(([key, value]) => [key.replace(/^branding\./, ''), value]));

interface BrandingPreviewProps {
  draft: Branding;
}

/** Login page and header as they would look with the draft branding (accent scoped to the preview). */
function BrandingPreview({ draft }: BrandingPreviewProps) {
  const { t } = useTranslation('account');
  const { resolvedTheme } = useTheme();
  const font = brandingFont(draft);
  const style = useMemo(
    () => ({
      ...scopedAccentVariables(draft.accentColor, resolvedTheme === 'dark' ? 'dark' : 'light'),
      fontFamily: fontStack(font),
    }) as CSSProperties,
    [draft.accentColor, font, resolvedTheme],
  );
  const name = draft.appName.trim() || t('branding.appNamePlaceholder');
  const message = draft.loginMessage.trim();
  return (
    <div aria-hidden="true" style={style} className="pointer-events-none select-none overflow-hidden rounded-lg border bg-background">
      <div className="flex items-center gap-2 border-b px-4 py-3 font-semibold">
        <img src={draft.logoDataUrl ?? DEFAULT_LOGO} alt="" className="h-6 w-6 object-contain" />
        <span className="truncate">{name}</span>
        <span className="ml-auto inline-flex h-7 items-center rounded-md bg-secondary px-2 text-xs">{t('branding.preview.nav')}</span>
      </div>
      <div className="space-y-3 p-4">
        <div className="flex flex-col items-center gap-1 text-center">
          <img src={draft.logoDataUrl ?? DEFAULT_LOGO} alt="" className="h-10 w-10 object-contain" />
          <span className="font-semibold">{name}</span>
        </div>
        <div className="space-y-3 rounded-lg border bg-card p-4 shadow-sm">
          <p className="font-bold">{t('branding.preview.login')}</p>
          {message && <p className="whitespace-pre-line rounded-md border bg-muted/40 p-2 text-xs">{message}</p>}
          <div className="h-8 rounded-md border bg-background" />
          <span className={buttonVariants({ size: 'sm', className: 'w-full' })}>{t('branding.preview.submit')}</span>
          <p className="text-center text-xs">
            <span className="inline-link">{t('branding.preview.link')}</span>
          </p>
        </div>
      </div>
    </div>
  );
}

/** Settings tab "Branding" (admins): app name, logo, default accent colour, login message, with preview. */
export function BrandingSettings() {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { setBranding, setRegistration } = useAuth();
  const { data, setData, status, reload } = useAdminData((signal) => adminApi.getAdminSettings({ signal }));
  const [draft, setDraft] = useState<Branding | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (data) setDraft(data.branding);
  }, [data]);

  const saved = data?.branding;
  const changed = !!saved && !!draft && (
    saved.appName !== draft.appName
    || saved.logoDataUrl !== draft.logoDataUrl
    || saved.accentColor !== draft.accentColor
    || saved.loginMessage !== draft.loginMessage
    || brandingFont(saved) !== brandingFont(draft)
  );

  const patch = (changes: Partial<Branding>) => setDraft((current) => (current ? { ...current, ...changes } : current));

  const handleLogo = async (file: File) => {
    if (!(LOGO_TYPES as readonly string[]).includes(file.type)) {
      setFieldErrors((current) => ({ ...current, logoDataUrl: t('branding.logo.wrongType') }));
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      setFieldErrors((current) => ({ ...current, logoDataUrl: t('branding.logo.tooLarge', { max: LOGO_MAX_BYTES / 1024 }) }));
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setFieldErrors((current) => ({ ...current, logoDataUrl: undefined }));
      patch({ logoDataUrl: dataUrl });
    } catch {
      setFieldErrors((current) => ({ ...current, logoDataUrl: t('branding.logo.readFailed') }));
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft) return;
    const errors: FieldErrors = {};
    if (draft.appName.trim() === '') errors.appName = t('branding.appNameRequired');
    setFieldErrors(errors);
    setFormError(null);
    if (errors.appName) {
      document.getElementById('branding-app-name')?.focus();
      return;
    }
    setSaving(true);
    try {
      const result = await adminApi.updateAdminSettings({ branding: { ...draft, appName: draft.appName.trim() } });
      setData(result);
      setBranding(result.branding);
      setRegistration(result.registration);
      toast.success(t('branding.saved'));
    } catch (error) {
      const described = describeAuthError(error, tAuth, {
        shownFields: ['branding.appName', 'branding.logoDataUrl', 'branding.accentColor', 'branding.loginMessage', 'branding.fontFamily'],
      });
      setFieldErrors(brandingFields(described.fields));
      setFormError(described.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection title={t('branding.title')} description={t('branding.description')}>
      <AdminLoadState status={status} onRetry={() => void reload()} />
      {status === 'ready' && draft && (
        <form noValidate onSubmit={handleSubmit} className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="space-y-6">
            {formError && <FormMessage>{formError}</FormMessage>}
            <SettingsCard>
              <div className="space-y-6">
                <FormField
                  id="branding-app-name"
                  label={t('branding.appName')}
                  value={draft.appName}
                  onChange={(event) => patch({ appName: event.target.value })}
                  maxLength={APP_NAME_MAX_LENGTH}
                  autoComplete="off"
                  error={fieldErrors.appName}
                />

                <div className="space-y-2">
                  <p id="branding-logo-label" className="text-sm font-medium">{t('branding.logo.label')}</p>
                  <div className="flex flex-wrap items-center gap-4">
                    <img
                      src={draft.logoDataUrl ?? DEFAULT_LOGO}
                      alt={draft.logoDataUrl ? t('branding.logo.current') : t('branding.logo.default')}
                      className="h-14 w-14 rounded-md border bg-background object-contain p-1"
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => fileInputRef.current?.click()}
                        aria-describedby={`branding-logo-hint${fieldErrors.logoDataUrl ? ' branding-logo-error' : ''}`}
                      >
                        <ImageUp aria-hidden="true" />
                        {t('branding.logo.upload')}
                      </Button>
                      {draft.logoDataUrl && (
                        <Button type="button" variant="ghost" onClick={() => patch({ logoDataUrl: null })}>
                          <Trash2 aria-hidden="true" />
                          {t('branding.logo.remove')}
                        </Button>
                      )}
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={LOGO_TYPES.join(',')}
                      className="hidden"
                      aria-hidden="true"
                      tabIndex={-1}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        if (file) void handleLogo(file);
                      }}
                    />
                  </div>
                  <p id="branding-logo-hint" className="text-xs text-muted-foreground">
                    {t('branding.logo.hint', { max: LOGO_MAX_BYTES / 1024 })}
                  </p>
                  {fieldErrors.logoDataUrl && (
                    <p id="branding-logo-error" className="text-sm text-destructive-text">{fieldErrors.logoDataUrl}</p>
                  )}
                </div>

                <AccentColorField
                  label={t('branding.accent.label')}
                  description={t('branding.accent.description')}
                  value={draft.accentColor}
                  onChange={(accentColor) => patch({ accentColor })}
                  defaultLabel={t('design.accent.default')}
                  defaultColor={BUILT_IN_ACCENT}
                />
                {fieldErrors.accentColor && <p className="text-sm text-destructive-text">{fieldErrors.accentColor}</p>}

                <div className="space-y-2">
                  <OptionGroup
                    label={t('branding.fontFamily.label')}
                    description={t('branding.fontFamily.description')}
                    value={brandingFont(draft)}
                    // The built-in font is stored as null, so a later default change applies.
                    onChange={(font) => patch({ fontFamily: font === 'archivo' ? null : font })}
                    options={FONT_FAMILY_OPTIONS.map((option) => ({
                      value: option,
                      label: t(`design.fontFamily.${option}`),
                      description: option === 'archivo' ? t('design.fontFamily.builtInDefault') : undefined,
                      preview: <span className="text-lg leading-none" style={{ fontFamily: fontStack(option) }}>Ag</span>,
                    }))}
                  />
                  {fieldErrors.fontFamily && <p className="text-sm text-destructive-text">{fieldErrors.fontFamily}</p>}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="branding-login-message">{t('branding.loginMessage.label')}</Label>
                  <Textarea
                    id="branding-login-message"
                    value={draft.loginMessage}
                    onChange={(event) => patch({ loginMessage: event.target.value })}
                    maxLength={LOGIN_MESSAGE_MAX_LENGTH}
                    rows={4}
                    aria-describedby={`branding-login-message-hint${fieldErrors.loginMessage ? ' branding-login-message-error' : ''}`}
                    aria-invalid={fieldErrors.loginMessage ? true : undefined}
                  />
                  <p id="branding-login-message-hint" className="text-xs text-muted-foreground">
                    {t('branding.loginMessage.hint', { count: draft.loginMessage.length, max: LOGIN_MESSAGE_MAX_LENGTH })}
                  </p>
                  {fieldErrors.loginMessage && (
                    <p id="branding-login-message-error" className="text-sm text-destructive-text">{fieldErrors.loginMessage}</p>
                  )}
                </div>
              </div>
            </SettingsCard>

            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={saving || !changed} aria-busy={saving}>
                {saving && <Loader2 className="animate-spin" aria-hidden="true" />}
                {t('common.save')}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={saving || !changed}
                onClick={() => {
                  if (saved) setDraft(saved);
                  setFieldErrors({});
                  setFormError(null);
                }}
              >
                <Undo2 aria-hidden="true" />
                {t('branding.discard')}
              </Button>
            </div>
          </div>

          <div className="space-y-2 xl:sticky xl:top-20 xl:self-start">
            <h3 className="text-sm font-medium">{t('branding.preview.title')}</h3>
            <BrandingPreview draft={draft} />
            <p className="text-xs text-muted-foreground">{t('branding.preview.hint')}</p>
          </div>
        </form>
      )}
    </SettingsSection>
  );
}
