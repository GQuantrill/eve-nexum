import type { TFunction } from 'i18next';

/** The route mode as the panes name it next to a jump count ("secure"). */
export function routeModeLabel(t: TFunction, mode: string): string {
  return t(mode === 'secure' ? 'a0.modeSecure' : mode === 'safer' ? 'a0.modeSafer' : 'a0.modeShortest');
}

/** The "closest" sort option's name for the route mode ("Secure route"). */
export function routeSortLabel(t: TFunction, mode: string): string {
  return t(mode === 'secure' ? 'scout.sortSecure' : mode === 'safer' ? 'scout.sortSafer' : 'scout.sortShortest');
}
