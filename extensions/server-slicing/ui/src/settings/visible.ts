// Which settings the drawer shows in each mode, and which match a search.
import { SETTING_PAGES, SETTINGS } from './catalog';
import type { SettingPage, SettingSection } from './types';

/** The drawer's three modes, PrusaSlicer's own. */
export const MODES = ['simple', 'advanced', 'expert'] as const;
export type DrawerMode = (typeof MODES)[number];

/** The page of PrusaSlicer's Print tab that sets more than one extruder. */
const EXTRUDERS_PAGE = 'slicer.ps.page.print.multipleExtruders';

/** The key of the group of settings no tab draws. */
export const OTHER_GROUP = 'slicer.settings.other';

/**
 * The pages of a mode. Advanced shows what PrusaSlicer's Advanced mode does,
 * Expert every setting a job may change. The page of several extruders is
 * left out for a printer of one.
 */
export const visiblePages = (
  mode: Exclude<DrawerMode, 'simple'>,
  extruders: number,
): SettingPage[] => {
  const shows = (key: string): boolean =>
    mode === 'expert' || SETTINGS[key]?.mode !== 'expert';
  const pages = SETTING_PAGES.filter(
    (page) => extruders > 1 || page.key !== EXTRUDERS_PAGE,
  )
    .map((page) => ({
      ...page,
      groups: page.groups
        .map((group) => ({ ...group, settings: group.settings.filter(shows) }))
        .filter((group) => group.settings.length > 0),
    }))
    .filter((page) => page.groups.length > 0);
  if (mode !== 'expert') return pages;
  for (const section of ['print', 'filament'] as const) {
    const other = Object.keys(SETTINGS).filter(
      (key) => SETTINGS[key]?.section === section && SETTINGS[key].unplaced,
    );
    if (other.length > 0)
      pages.push({
        section,
        key: OTHER_GROUP,
        groups: [{ key: OTHER_GROUP, settings: other }],
      });
  }
  return pages;
};

/** The most settings a search lists. */
export const MAX_FOUND = 60;

const folded = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/**
 * The settings of either preset whose label, full label or key holds every
 * word of the query, in any mode.
 */
export const searchSettings = (
  query: string,
  labelOf: (key: string) => string,
): { section: SettingSection; key: string }[] => {
  const words = folded(query).split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [];
  const found: { section: SettingSection; key: string }[] = [];
  for (const [key, definition] of Object.entries(SETTINGS)) {
    const text = folded(`${labelOf(key)} ${key.replaceAll('_', ' ')}`);
    if (words.every((word) => text.includes(word)))
      found.push({ section: definition.section, key });
    if (found.length >= MAX_FOUND) break;
  }
  return found;
};
