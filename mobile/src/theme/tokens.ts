// Graphite design tokens (ADR-0035): the values of :root in client/src/ui/styles.css. Change both together;
// __tests__/logic.test.ts compares them.

/** With the names of the custom properties there. */
export const named = {
  bg: '#0d0f11',
  surface: '#111417',
  field: '#121518',
  raise: '#16191c',
  line: '#23292d',
  line2: '#2c3237',
  line3: '#3a4248',
  text: '#f1f3f4',
  text2: '#c9d0d4',
  text3: '#9aa3aa',
  text4: '#7e878f',
  eyebrow: '#8e979f',
  accent: '#8fd3ca',
  accentSoft: 'rgba(143, 211, 202, 0.12)',
  accentLine: '#2e4744',
  accentFill: '#d8ece8',
  onAccent: '#0d1513',
  onAccent2: '#33423f',
  ok: '#9fd39a',
  warn: '#e2c48f',
  warnLine: '#4a4231',
  danger: '#e5867a',
  dangerLine: '#4d312d',
  hudPanel: 'rgba(12, 14, 16, 0.72)',
  hudBorder: 'rgba(255, 255, 255, 0.08)',
} as const;

/** Colours of single parts in client/src/ui/styles.css that have no name there. */
const parts = {
  button: '#d5dade',
  buttonStrong: '#e3e8ea',
  icon: '#a9b2b8',
  iconStrong: '#c3cacf',
  pill: '#b9c1c7',
  controlLine: '#262c30',
  strongLine: '#3a4a48',
  segmentOn: '#1e2427',
  accentPressed: '#c6e2dd',
  grid: 'rgba(255, 255, 255, 0.024)',
} as const;

export const color = { ...named, ...parts };

export const radius = { sm: 6, md: 10, lg: 16 } as const;

/**
 * The web app's fonts (files: modules/neontag-native/media/fonts). Each weight is a family of its own, so never add a `fontWeight`: Android
 * would look for another file or thicken the letters.
 */
export const font = {
  regular: 'Inter-Regular',
  medium: 'Inter-Medium',
  semibold: 'Inter-SemiBold',
  /** Titles, names, numbers. */
  display: 'InterTight-SemiBold',
  icons: 'LightOpsIcons',
} as const;
