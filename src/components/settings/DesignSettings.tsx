import { useTranslation } from 'react-i18next';
import { Monitor, Moon, RotateCcw, Sun } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/primitives/button';
import { useDesignPreferences } from '@/lib/theme/useDesignPreferences';
import {
  BUILT_IN_ACCENT,
  DENSITY_OPTIONS,
  DESIGN_DEFAULTS,
  FONT_FAMILY_OPTIONS,
  FONT_FAMILY_VALUES,
  FONT_SCALE_OPTIONS,
  RADIUS_OPTIONS,
  RADIUS_VALUES,
  THEME_OPTIONS,
  type ThemePreference,
} from '@/lib/theme/design';
import { AccentColorField } from './AccentColorField';
import { DesignPreview } from './DesignPreview';
import { OptionGroup, SettingsCard, SettingsSection } from './SettingsParts';

const THEME_ICONS: Record<ThemePreference, typeof Sun> = { light: Sun, dark: Moon, system: Monitor };
const FONT_SAMPLE_SIZES = { sm: 'text-sm', md: 'text-base', lg: 'text-lg', xl: 'text-xl' } as const;

/** Settings tab "Darstellung": personal theme, accent, font size, density, corners, font. */
export function DesignSettings() {
  const { t } = useTranslation('account');
  const { design, brandingAccent, brandingFont, update, setTheme, reset } = useDesignPreferences();
  const personalAccent = design.accentSource === 'person' ? design.accentColor : null;
  // Choosing the default font removes the personal choice, so a later change
  // of the organisation's default font applies again.
  const defaultFont = brandingFont ?? DESIGN_DEFAULTS.fontFamily;

  return (
    <SettingsSection
      title={t('design.title')}
      description={t('design.description')}
      actions={(
        <Button
          variant="outline"
          onClick={() => {
            reset();
            toast.success(t('design.resetDone'));
          }}
        >
          <RotateCcw aria-hidden="true" />
          {t('design.reset')}
        </Button>
      )}
    >
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-6">
          <SettingsCard>
            <div className="space-y-6">
              <OptionGroup
                label={t('design.theme.label')}
                value={design.theme}
                onChange={setTheme}
                options={THEME_OPTIONS.map((option) => {
                  const Icon = THEME_ICONS[option];
                  return { value: option, label: t(`design.theme.${option}`), preview: <Icon className="h-5 w-5" /> };
                })}
              />
              <AccentColorField
                label={t('design.accent.label')}
                description={t('design.accent.description')}
                value={personalAccent}
                onChange={(accentColor) => update({ accentColor: accentColor ?? undefined })}
                defaultLabel={brandingAccent ? t('design.accent.organisation') : t('design.accent.default')}
                defaultColor={brandingAccent ?? BUILT_IN_ACCENT}
              />
            </div>
          </SettingsCard>

          <SettingsCard>
            <div className="space-y-6">
              <OptionGroup
                label={t('design.fontScale.label')}
                value={design.fontScale}
                onChange={(fontScale) => update({ fontScale })}
                options={FONT_SCALE_OPTIONS.map((option) => ({
                  value: option,
                  label: t(`design.fontScale.${option}`),
                  preview: <span className={`${FONT_SAMPLE_SIZES[option]} font-semibold leading-none`}>Aa</span>,
                }))}
              />
              <OptionGroup
                label={t('design.density.label')}
                description={t('design.density.description')}
                value={design.density}
                onChange={(density) => update({ density })}
                options={DENSITY_OPTIONS.map((option) => ({ value: option, label: t(`design.density.${option}`) }))}
              />
              <OptionGroup
                label={t('design.radius.label')}
                value={design.radius}
                onChange={(radius) => update({ radius })}
                options={RADIUS_OPTIONS.map((option) => ({
                  value: option,
                  label: t(`design.radius.${option}`),
                  preview: (
                    <span
                      className="block h-5 w-8 border-2 border-current"
                      style={{ borderRadius: RADIUS_VALUES[option] ?? '0.625rem' }}
                    />
                  ),
                }))}
              />
              <OptionGroup
                label={t('design.fontFamily.label')}
                description={brandingFont ? t('design.fontFamily.organisationHint') : undefined}
                value={design.fontFamily}
                onChange={(fontFamily) => update({ fontFamily: fontFamily === defaultFont ? undefined : fontFamily })}
                options={FONT_FAMILY_OPTIONS.map((option) => ({
                  value: option,
                  label: t(`design.fontFamily.${option}`),
                  description: option === defaultFont
                    ? t(brandingFont ? 'design.fontFamily.organisationDefault' : 'design.fontFamily.builtInDefault')
                    : undefined,
                  preview: (
                    <span className="text-lg leading-none" style={{ fontFamily: FONT_FAMILY_VALUES[option] ?? "'Archivo', system-ui, sans-serif" }}>
                      Ag
                    </span>
                  ),
                }))}
              />
            </div>
          </SettingsCard>
        </div>

        <div className="space-y-2 xl:sticky xl:top-20 xl:self-start">
          <h3 className="text-sm font-medium">{t('design.preview.title')}</h3>
          <DesignPreview />
          <p className="text-xs text-muted-foreground">{t('design.savedAutomatically')}</p>
        </div>
      </div>
    </SettingsSection>
  );
}
