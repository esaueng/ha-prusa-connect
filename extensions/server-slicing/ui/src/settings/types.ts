// The shape of the generated catalog.ts: the settings a person may change in
// a job, as internal/options/generate.go reads them from PrusaSlicer.

/** The preset a setting is kept in. */
export type SettingSection = 'print' | 'filament';

/** How PrusaSlicer writes a value of a setting. */
export type SettingKind =
  'bool' | 'int' | 'float' | 'percent' | 'floatOrPercent' | 'enum';

/** The least detailed of PrusaSlicer's modes that shows a setting. */
export type SettingMode = 'simple' | 'advanced' | 'expert';

/** One setting, as PrusaSlicer defines it. Its texts are slicer.ps.setting.<key>.*. */
export interface SettingDefinition {
  readonly section: SettingSection;
  readonly kind: SettingKind;
  readonly mode: SettingMode;
  /** The setting holds a value for each extruder, with commas between them. */
  readonly vector?: true;
  /** The setting may be nil, which keeps the printer's value. */
  readonly nullable?: true;
  readonly min?: number;
  readonly max?: number;
  /** The catalogue key of the unit PrusaSlicer writes after the value. */
  readonly unit?: string;
  /** The catalogue holds a tooltip for the setting. */
  readonly tooltip?: true;
  /**
   * The catalogue holds a full label, which names the setting out of its
   * group: Nozzle temperature for the label Other layers.
   */
  readonly full?: true;
  /** The names an enum setting offers. Each one's text is slicer.ps.setting.<key>.choice.<name>. */
  readonly choices?: readonly string[];
  /** PrusaSlicer's own value, when a preset sets none. */
  readonly fallback?: string;
  /** No page of PrusaSlicer's tabs draws the setting. */
  readonly unplaced?: true;
}

/** One group of a page, with its settings in the order the tab draws them. */
export interface SettingGroup {
  readonly key: string;
  readonly settings: readonly string[];
}

/** One page of PrusaSlicer's Print or Filament tab. */
export interface SettingPage {
  readonly section: SettingSection;
  readonly key: string;
  readonly groups: readonly SettingGroup[];
}
