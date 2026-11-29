import type { ModifierType } from '../../plate/part';

// The swatch each modifier type wears in the list, the theme's colour nearest
// the one the 3D view draws it in (plate-scene.ts): amber, grey, red, blue.
// Static strings chosen by key, so Tailwind emits each (svelte-5.md).
export const SWATCH: Readonly<Record<ModifierType, string>> = {
  ParameterModifier: 'bg-warning',
  NegativeVolume: 'bg-muted-foreground',
  SupportBlocker: 'bg-destructive',
  SupportEnforcer: 'bg-info',
};
