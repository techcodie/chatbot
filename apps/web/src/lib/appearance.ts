import type { Appearance } from '@sutra/shared';

/** The style options' first values, as a new bot gets them (apps/api/src/services/bots.ts defaultSettings). */
export const STYLE_DEFAULTS: Pick<Appearance, 'palette' | 'follow' | 'font' | 'launcher' | 'launcherLabel' | 'nudge' | 'corners' | 'pattern' | 'header'> = {
  palette: null,
  follow: false,
  font: 'brand',
  launcher: 'round',
  launcherLabel: 'Ask us',
  nudge: '',
  corners: 'soft',
  pattern: 'weave',
  header: 'plain',
};

/**
 * Saved settings with every style option present. Settings saved before an option existed, or served by an API
 * from before it, lack it (or hold null): the Appearance page starts from the first values instead, so a missing
 * field can never blank the page.
 */
export function withStyleDefaults(saved: Partial<Appearance> & Pick<Appearance, 'preset' | 'accent' | 'mode' | 'botName' | 'welcome' | 'logoUrl' | 'position'>): Appearance {
  const out = { ...STYLE_DEFAULTS, ...saved } as Appearance;
  for (const k of Object.keys(STYLE_DEFAULTS) as (keyof typeof STYLE_DEFAULTS)[]) {
    if (k !== 'palette' && (out[k] === null || out[k] === undefined)) (out as unknown as Record<string, unknown>)[k] = STYLE_DEFAULTS[k];
  }
  if (typeof out.welcome !== 'string') out.welcome = '';
  return out;
}
