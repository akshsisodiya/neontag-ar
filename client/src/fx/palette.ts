// Graphite design tokens for everything drawn on the AR canvas (#57, docs/design/ui-refresh/graphite/tokens.css).
// Tactical minimal: graphite surfaces, 1 px hairlines, one ice-teal accent, no glow. The CSS of the app shell uses
// the same values; keep them in step.

/** The one accent (ice teal). */
export const ACCENT = '#8FD3CA';
/** Lighter accent tone for small accent text on dark panels. */
export const ACCENT_TEXT = '#A9DDD6';
export const TEXT = '#F1F3F4';
export const TEXT_2 = '#C9D0D4';
export const TEXT_3 = '#9AA3AA';
export const TEXT_4 = '#7E878F';
export const OK = '#9FD39A';
export const WARN = '#E2C48F';
export const DANGER = '#E5867A';

/** Translucent dark HUD panel over the camera (#0C0E10B8) and its hairline border (#FFFFFF14, 1F where it must read). */
export const PANEL_BG = 'rgba(12,14,16,0.72)';
export const PANEL_LINE = 'rgba(255,255,255,0.12)';
/** Track behind a bar (#FFFFFF1F) and behind the thin shield bar (#FFFFFF14). */
export const BAR_TRACK = 'rgba(255,255,255,0.12)';
export const BAR_TRACK_THIN = 'rgba(255,255,255,0.08)';
/** Leader tick from a nameplate to the head (#FFFFFF40). */
export const LEADER = 'rgba(255,255,255,0.25)';
/** Soft dark underlay for strokes drawn straight over the camera image (thin, never a heavy outline). */
export const UNDERLAY = 'rgba(12,14,16,0.55)';
