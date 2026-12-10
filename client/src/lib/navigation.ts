/**
 * Order of the built-in pages shared by the menus, the swipe gestures and the position indicator ("3 / 8").
 * Pure helpers (tested with node:test); the actual navigation entries incl. module pages are built by
 * components/Navigation.tsx.
 */
import { t } from './i18n.ts';

/** Built-in pages in navigation order (the settings are not part of it); `label` is a catalog key. */
export const PAGES = [
  { id: 'home', label: 'common.overview' },
  { id: 'weather', label: 'common.weather' },
  { id: 'rooms', label: 'common.rooms' },
  { id: 'lights', label: 'common.lights' },
  { id: 'climate', label: 'common.climate' },
  { id: 'energy', label: 'common.energy' },
  { id: 'cameras', label: 'common.cameras' },
  { id: 'spotify', label: 'common.spotify' },
  { id: 'printer', label: 'common.n3dPrinter' },
  { id: 'mower', label: 'common.lawnMower' },
  { id: 'radar', label: 'common.radar' },
] as const;

/**
 * Pages of the navigation: the weather page can be switched off, Spotify and the printer page exist once they are
 * set up, the radar page once a wall display reported its presence radar, the mower page once a robotic mower is
 * configured.
 */
export const enabledPages = (
  weatherEnabled = true,
  printerEnabled = false,
  spotifyEnabled = false,
  radarEnabled = false,
  mowerEnabled = false,
) =>
  PAGES.filter(
    (p) =>
      (p.id !== 'weather' || weatherEnabled) &&
      (p.id !== 'printer' || printerEnabled) &&
      (p.id !== 'spotify' || spotifyEnabled) &&
      (p.id !== 'radar' || radarEnabled) &&
      (p.id !== 'mower' || mowerEnabled),
  );
/** Minimal shape of a navigation entry. */
type Page = { id: string; label: string };

/** Next (`1`) or previous (`-1`) page of `view`; undefined at the ends or for pages outside the list. */
export function adjacentPage(pages: readonly Page[], view: string, direction: 1 | -1) {
  const index = pages.findIndex((p) => p.id === view);
  return index < 0 ? undefined : pages[index + direction];
}

/** Direction of a page change for the slide animation: 1 = forward, -1 = back, 0 = unknown page (fade). */
export function navigationDirection(pages: readonly Page[], from: string, to: string): -1 | 0 | 1 {
  const a = pages.findIndex((p) => p.id === from);
  const b = pages.findIndex((p) => p.id === to);
  return a < 0 || b < 0 ? 0 : (Math.sign(b - a) as -1 | 0 | 1);
}

/**
 * Label and position ("3 of 8") of `view` for the page indicator; pages outside the list have no ordinal.
 * Pages of the list keep the label they carry (the navigation entries are already translated); pages outside
 * it (the settings, a built-in page opened through the URL hash) are named in the current language.
 */
export function pagePosition(pages: readonly Page[], view: string) {
  const index = pages.findIndex((p) => p.id === view);
  const outsideLabel = () =>
    view === 'settings' ? t('common.settings') : view === 'setup' ? t('setup.title') : t(PAGES.find((p) => p.id === view)?.label ?? view);
  return { label: index < 0 ? outsideLabel() : pages[index].label, ordinal: index < 0 ? null : index + 1, total: pages.length };
}
