/**
 * colorPresets — the curated palette of the colour pickers (categories,
 * persons, teams, groups and breakouts).
 *
 * Every colour reaches at least 3:1 against light (#FFFFFF) and dark
 * (#1D222A) cards, so stripes, dots and borders stay visible in both themes.
 * The default categories (`DEFAULT_BLOCK_TYPES`) and the default group colour
 * (violet) are part of it. Names are translated via `colors.<key>`.
 */
export const PRESET_COLORS = [
  { value: '#DC2626', key: 'red' },
  { value: '#E11D48', key: 'rose' },
  { value: '#C2410C', key: 'orange' },
  { value: '#D97706', key: 'amber' },
  { value: '#A16207', key: 'mustard' },
  { value: '#4D7C0F', key: 'olive' },
  { value: '#16A34A', key: 'green' },
  { value: '#059669', key: 'emerald' },
  { value: '#0891B2', key: 'cyan' },
  { value: '#3B82F6', key: 'blue' },
  { value: '#6366F1', key: 'indigo' },
  { value: '#8B5CF6', key: 'violet' },
  { value: '#C026D3', key: 'magenta' },
  { value: '#6B7280', key: 'gray' },
] as const;

export type PresetColor = (typeof PRESET_COLORS)[number];

/** The preset with this colour (case-insensitive), or undefined for any other colour. */
export const findPresetColor = (color: string | null | undefined): PresetColor | undefined => {
  const value = color?.toLowerCase();
  return value ? PRESET_COLORS.find((preset) => preset.value.toLowerCase() === value) : undefined;
};
