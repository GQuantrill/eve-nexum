import i18n from 'i18next';
import { saveFile, type SaveResult } from './saveFile';
import { api } from '../api/client';
import type { AuthUser } from '../context/AuthContext';
import { SUPPORTED_LANGUAGES } from '../i18n';
import { MAP_FILTER_KEY } from './pilotWatch';
import { resyncSettings } from './settingsSync';
import { readUserSetting } from '../hooks/useUserSetting';

// Sidebar > Import / Export: take every setting of yours to another nexum (a corp's
// own instance, a self-hosted one) as a file, and bring one in.
//
// Exported from the server's copy rather than this browser's cache: the cache
// also holds defaults and values read off this device, which aren't choices.
// What the server keeps per device (pixel sizes, the last map open) isn't in
// it, so isn't in the file either. An uploaded background picture stays on
// the device, as it does everywhere else.
//
// Importing replaces the settings the file has and leaves the rest. The
// server still decides what it takes: a setting it doesn't know (a file from
// a newer nexum) is dropped there, not here.

export const SETTINGS_FILE_KIND = 'nexum-settings';

/** The preference columns (kept apart from ui_settings on the server). */
export interface SettingsPrefs {
  compactMode?: boolean;
  snapToGrid?: boolean;
  showMinimap?: boolean;
  uniformSize?: boolean;
  showStatics?: boolean;
  easyConnect?: boolean;
  connectionThickness?: string;
  routeMode?: string;
  uiZoom?: number;
  panelOrder?: string[];
}

export interface SettingsFile {
  kind: typeof SETTINGS_FILE_KIND;
  v: 1;
  exportedAt: string;
  lang?: string;
  prefs: SettingsPrefs;
  settings: Record<string, unknown>;
}

/** Settings that name something on this server only (one of its maps). */
const INSTANCE_KEYS = new Set<string>([MAP_FILTER_KEY]);

const BOOL_PREFS = ['compactMode', 'snapToGrid', 'showMinimap', 'uniformSize', 'showStatics', 'easyConnect'] as const;
const THICKNESS = new Set(['thin', 'standard', 'thick', 'extra']);
const ROUTE_MODES = new Set(['shortest', 'secure', 'safer']);

// The server's own caps on a user's settings (routes/auth.ts); a file past
// them couldn't be stored anyway.
const MAX_KEYS = 500;
const MAX_SETTINGS_BYTES = 256 * 1024;
/** Read no further than this: no settings file comes near it. */
export const MAX_FILE_BYTES = 512 * 1024;

function portable(key: string): boolean {
  return key.startsWith('nexum.') && key.length <= 128 && !INSTANCE_KEYS.has(key);
}

/** This account's settings, as a file's contents. */
export function settingsFileFrom(user: AuthUser, lang?: string): SettingsFile {
  const settings: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(user.uiSettings ?? {})) if (portable(k)) settings[k] = v;
  const prefs: SettingsPrefs = {
    compactMode: user.compactMode, snapToGrid: user.snapToGrid, showMinimap: user.showMinimap,
    uniformSize: user.uniformSize, showStatics: user.showStatics, easyConnect: user.easyConnect,
    connectionThickness: user.connectionThickness, routeMode: user.routeMode, uiZoom: user.uiZoom,
    panelOrder: user.panelOrder,
  };
  return {
    kind: SETTINGS_FILE_KIND, v: 1, exportedAt: new Date().toISOString(),
    ...(lang ? { lang } : {}), prefs: cleanPrefs(prefs), settings,
  };
}

/** Only the preferences that are the right shape; anything else is left out. */
function cleanPrefs(raw: unknown): SettingsPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const p = raw as Record<string, unknown>;
  const out: SettingsPrefs = {};
  for (const k of BOOL_PREFS) if (typeof p[k] === 'boolean') out[k] = p[k] as boolean;
  if (typeof p.connectionThickness === 'string' && THICKNESS.has(p.connectionThickness)) {
    out.connectionThickness = p.connectionThickness;
  }
  if (typeof p.routeMode === 'string' && ROUTE_MODES.has(p.routeMode)) out.routeMode = p.routeMode;
  if (typeof p.uiZoom === 'number' && Number.isFinite(p.uiZoom)) out.uiZoom = Math.min(1.5, Math.max(0.8, p.uiZoom));
  if (Array.isArray(p.panelOrder) && p.panelOrder.length <= 16
      && p.panelOrder.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 64)) {
    out.panelOrder = p.panelOrder as string[];
  }
  return out;
}

/** A settings file read back, or null when it isn't one. */
export function parseSettingsFile(text: string): SettingsFile | null {
  if (text.length > MAX_FILE_BYTES) return null;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  if (f.kind !== SETTINGS_FILE_KIND || f.v !== 1) return null;
  if (!f.settings || typeof f.settings !== 'object' || Array.isArray(f.settings)) return null;

  const settings: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f.settings as Record<string, unknown>)) {
    if (portable(k) && v !== undefined) settings[k] = v;
  }
  if (Object.keys(settings).length > MAX_KEYS) return null;
  if (JSON.stringify(settings).length > MAX_SETTINGS_BYTES) return null;

  const lang = typeof f.lang === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(f.lang)
    ? f.lang : undefined;
  return {
    kind: SETTINGS_FILE_KIND, v: 1,
    exportedAt: typeof f.exportedAt === 'string' ? f.exportedAt : '',
    ...(lang ? { lang } : {}), prefs: cleanPrefs(f.prefs), settings,
  };
}

/** How many settings a file carries, preferences and language included. */
export function settingsCount(f: SettingsFile): number {
  return Object.keys(f.settings).length + Object.keys(f.prefs).length + (f.lang ? 1 : 0);
}

/** Save this account's settings as a file: a download in a browser, the
 *  save dialog in the desktop app (whose window ignores download links). */
export async function exportSettings(): Promise<{ name: string; result: SaveResult }> {
  const { user } = await api<{ user: AuthUser | null }>('/auth/me');
  if (!user) throw new Error('not signed in');
  const file = settingsFileFrom(user, i18n.resolvedLanguage);
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const name = `nexum-settings-${file.exportedAt.slice(0, 10)}.json`;
  return { name, result: await saveFile(name, blob) };
}

/** Take on a file's settings: saved to the server, then applied here. */
export async function importSettings(f: SettingsFile): Promise<void> {
  if (Object.keys(f.settings).length) {
    await api('/auth/settings', { method: 'PATCH', body: JSON.stringify({ entries: f.settings }) });
  }
  if (Object.keys(f.prefs).length) {
    await api('/auth/preferences', { method: 'PATCH', body: JSON.stringify(f.prefs) });
  }
  if (f.lang && f.lang !== i18n.resolvedLanguage) await i18n.changeLanguage(f.lang);
  // Everything back from the server (what it actually took), then onto this
  // device's copy so the next page load starts from it rather than flashing
  // the old look first.
  await resyncSettings();
  for (const k of Object.keys(f.settings)) {
    const v = readUserSetting<unknown>(k, null);
    if (v === null) continue;
    try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota / private mode */ }
  }
}
