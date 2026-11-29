import { expect, it } from 'vitest';

import { SETTINGS } from '../plate/object-settings';
import {
  SETTING_PAGES,
  SETTINGS as SETTINGS_CATALOG,
} from '../settings/catalog';
import { choiceKey } from '../settings/fields';
import { MODES, OTHER_GROUP } from '../settings/visible';
import { MODIFIER_SHAPES, MODIFIER_TYPES } from '../plate/part';
import { CUT_KEEPS } from '../plate/plate.svelte';
import { AXES } from '../plate/transforms';
import { importFaultKey } from '../views/prepare-panel/import-faults';
import {
  MODEL_LIMITS,
  MODEL_READ_REASONS,
  ModelLimitError,
  ModelReadError,
} from '../views/prepare-panel/import-limits';
import { ThreeMFRoleError } from '../views/prepare-panel/three-mf-roles';
import czech from './cs.json';
import english from './en.json';

// Every source file of the page, as text. Tests and stories are left out:
// they name texts by what a person reads, not by key.
const sources = import.meta.glob<string>(
  [
    '../**/*.ts',
    '../**/*.svelte',
    '!../**/*.test.ts',
    '!../**/*.stories.svelte',
  ],
  { query: '?raw', import: 'default', eager: true },
);

/** The keys the page names in full, as `t('a.b.c')` or `key: 'a.b.c'`. */
const keysInUse = (): Map<string, string> => {
  const keys = new Map<string, string>();
  for (const [file, text] of Object.entries(sources))
    for (const [, key] of text.matchAll(
      /\b(?:t\(\s*|key:\s*)'([a-z][\w-]*(?:\.[\w-]+)+)'/gu,
    ))
      if (key) keys.set(key, file);
  return keys;
};

it('reads the source files', () => {
  expect(Object.keys(sources).length).toBeGreaterThan(20);
  expect(keysInUse().get('slicer.plate.undo')).toMatch(
    /plate-toolbar\.svelte$/u,
  );
});

it.each<[string, Record<string, string>]>([
  ['English', english],
  ['Czech', czech],
])('has the %s text of every key the page names', (_language, catalogue) => {
  const missing = [...keysInUse()]
    .filter(([key]) => !(key in catalogue))
    .map(([key, file]) => `${key} in ${file}`);
  expect(missing).toEqual([]);
});

// The page builds these keys from a reason at run time, so no source file
// names them in full. Each reason a reader can give must have a text.
const importFaults: [string, unknown, boolean][] = [
  ...MODEL_READ_REASONS.map((reason): [string, unknown, boolean] => [
    reason,
    new ModelReadError(reason, reason),
    false,
  ]),
  ...MODEL_LIMITS.map((limit): [string, unknown, boolean] => [
    `limit ${limit}`,
    new ModelLimitError(limit, limit),
    false,
  ]),
  ['any other limit', new ModelLimitError('other'), false],
  ['unknown part roles', new ThreeMFRoleError(), false],
  ['a file Storage could not send', new Error('network'), true],
  ['any other fault', new Error('broken'), false],
];

it.each<[string, Record<string, string>]>([
  ['English', english],
  ['Czech', czech],
])('has the %s text of every import fault', (_language, catalogue) => {
  const missing = importFaults
    .map(([name, error, reading]) => [name, importFaultKey(error, reading)])
    .filter(([, key]) => key === undefined || !(key in catalogue));
  expect(missing).toEqual([]);
});

// A key Czech lacks falls back to English, so no other test sees it. The
// two catalogues hold the same keys, and a key only one of them holds fails.
it('has the same keys in English and Czech', () => {
  const inEnglish = new Set(Object.keys(english));
  const inCzech = new Set(Object.keys(czech));
  expect([...inEnglish].filter((key) => !inCzech.has(key))).toEqual([]);
  expect([...inCzech].filter((key) => !inEnglish.has(key))).toEqual([]);
});

// The object list and its settings build these keys from a type, a shape, a
// setting or a choice, so no source file names them in full.
const objectKeys = (): string[] => [
  ...MODIFIER_TYPES.flatMap((type) => [
    `slicer.objects.type.${type}`,
    `slicer.objects.typeNote.${type}`,
  ]),
  ...MODIFIER_SHAPES.map((shape) => `slicer.objects.shape.${shape}`),
  ...SETTINGS.flatMap((definition) => [
    `slicer.objects.setting.${definition.id}`,
    ...(definition.input.kind === 'choice'
      ? definition.input.values.map(
          (value) => `slicer.objects.${definition.id}.${value}`,
        )
      : []),
  ]),
  ...['x', 'y', 'z', 'width', 'depth', 'height'].map(
    (field) => `slicer.objects.box.${field}`,
  ),
];

it.each<[string, Record<string, string>]>([
  ['English', english],
  ['Czech', czech],
])(
  'has the %s text of every object setting and modifier',
  (_language, catalogue) => {
    expect(objectKeys().filter((key) => !(key in catalogue))).toEqual([]);
  },
);

// The settings drawer builds these keys from the generated catalog, a mode,
// a preset or a refusal, so no source file names them in full.
const drawerKeys = (): string[] => [
  ...Object.entries(SETTINGS_CATALOG).flatMap(([key, definition]) => [
    `slicer.ps.setting.${key}.label`,
    ...(definition.tooltip ? [`slicer.ps.setting.${key}.tooltip`] : []),
    ...(definition.full ? [`slicer.ps.setting.${key}.full`] : []),
    ...(definition.unit ? [definition.unit] : []),
    ...(definition.choices ?? []).map((choice) => choiceKey(key, choice)),
  ]),
  ...SETTING_PAGES.flatMap((one) => [
    one.key,
    ...one.groups.map((group) => group.key),
  ]),
  ...MODES.map((mode) => `slicer.settings.modes.${mode}`),
  ...['print', 'filament'].flatMap((section) => [
    `slicer.settings.section.${section}`,
    `slicer.presets.${section}`,
    `slicer.presets.actions.${section}`,
    `slicer.presets.saveAsTitle.${section}`,
  ]),
  ...['full', 'name', 'large', 'reading'].map(
    (refusal) => `slicer.presets.refused.${refusal}`,
  ),
  OTHER_GROUP,
];

it.each<[string, Record<string, string>]>([
  ['English', english],
  ['Czech', czech],
])('has the %s text of every setting of the drawer', (_language, catalogue) => {
  const keys = drawerKeys();
  expect(keys.length).toBeGreaterThan(500);
  expect(keys.filter((key) => !(key in catalogue))).toEqual([]);
});

// Two units once shared one key, so the bed showed the unit of a difference
// of temperatures. Each setting names its own unit.
it("names each setting's own unit", () => {
  expect(SETTINGS_CATALOG.bed_temperature?.unit).toBe(
    'slicer.ps.setting.bed_temperature.unit',
  );
  expect(english['slicer.ps.setting.bed_temperature.unit']).toBe('°C');
  expect(english['slicer.ps.setting.standby_temperature_delta.unit']).toBe(
    '∆°C',
  );
});

// The transform panel builds these keys from an axis, so no source file names
// them in full.
const transformKeys = (): string[] => [
  ...AXES.flatMap((axis) =>
    ['axis', 'place', 'turn', 'scaleAxis', 'sizeAxis', 'mirrorAxis'].map(
      (field) => `slicer.transform.${field}.${axis}`,
    ),
  ),
  ...CUT_KEEPS.map((keep) => `slicer.cut.keeps.${keep}`),
  ...(['open', 'missed', 'uncapped', 'unsound', 'noPart'] as const).map(
    (reason) => `slicer.plate.notice.cutRefused.${reason}`,
  ),
  ...(['point', 'edge', 'face'] as const).map(
    (kind) => `slicer.measure.kind.${kind}`,
  ),
  ...(['distance', 'planes', 'toPlane', 'toLine', 'angle'] as const).map(
    (kind) => `slicer.measure.result.${kind}`,
  ),
];

it.each<[string, Record<string, string>]>([
  ['English', english],
  ['Czech', czech],
])(
  'has the %s text of every field of the transform panel',
  (_language, catalogue) => {
    expect(transformKeys().filter((key) => !(key in catalogue))).toEqual([]);
  },
);
