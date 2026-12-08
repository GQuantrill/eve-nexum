// Parsing for maps exported from Wanderer (routes/maps.ts /import/wanderer).

export const W_MASS: Record<number, string> = { 0: 'stable', 1: 'destabilized', 2: 'critical' };
// The original export: 0 fresh, 1 end of life.
const W_TIME_V0: Record<number, string> = { 0: 'fresh', 1: 'eol' };
// Version 1: Wanderer's TimeStatus, the hours the hole has left (0 = not set).
const W_TIME_HOURS: Record<number, number> = { 1: 1, 2: 4, 3: 4.5, 4: 16, 5: 24, 6: 48 };
// 4 is Wanderer's "capital" size, which we fold into XL.
export const W_SIZE: Record<number, string> = { 0: 'small', 1: 'medium', 2: 'large', 3: 'xl', 4: 'xl' };
// Wanderer signature groups -> ours.
const W_SIG_TYPE: Record<string, string> = {
  'wormhole': 'wormhole', 'data site': 'data', 'relic site': 'relic',
  'gas site': 'gas', 'ore site': 'ore', 'combat site': 'combat',
};

export interface WSystem {
  id?: unknown; solar_system_id?: unknown; position?: { x?: unknown; y?: unknown };
  locked?: unknown; tag?: unknown; description?: unknown; custom_name?: unknown; temporary_name?: unknown;
}
export interface WConn {
  source?: unknown; target?: unknown; type?: unknown; mass_status?: unknown; time_status?: unknown;
  ship_size_type?: unknown; wormhole_type?: unknown;
}
export interface WSig { solar_system_id?: unknown; eve_id?: unknown; kind?: unknown; group?: unknown; type?: unknown; name?: unknown; description?: unknown }

/** A Wanderer system's EVE id, in either export shape. */
export function wandererSystemId(s: WSystem): number {
  const n = Number(s.id ?? s.solar_system_id);
  return Number.isInteger(n) && n > 0 ? n : NaN;
}

/** A Wanderer connection's life, as our bucket plus an expiry. Version 1 says
 *  how many hours the hole has left; the original only knew end of life. */
export function wandererLife(c: WConn, v1: boolean, now = Date.now()): { timeStatus: string; lifetimeExpiresAt: string | null } {
  const code = Number(c.time_status);
  if (!v1) return { timeStatus: W_TIME_V0[code] ?? 'fresh', lifetimeExpiresAt: null };
  const hours = W_TIME_HOURS[code];
  if (!hours) return { timeStatus: 'fresh', lifetimeExpiresAt: null };
  const timeStatus = hours <= 1 ? 'lessThan1h' : hours <= 4 ? 'lessThan4h' : hours <= 24 ? 'lessThan24h' : 'fresh';
  // Just inside the bucket, as the life picker sets it (web utils/whState lifePatch).
  return { timeStatus, lifetimeExpiresAt: new Date(now + hours * 3_600_000 - 60_000).toISOString() };
}

/** A Wanderer cosmic signature as ours, or null for anything else (anomalies,
 *  structures, ships) or a row without a usable id. */
export function wandererSig(sig: WSig): { sigId: string; sigType: string; name: string; whType: string; notes: string } | null {
  if (typeof sig.kind === 'string' && sig.kind !== 'Cosmic Signature') return null;
  const sigId = typeof sig.eve_id === 'string' ? sig.eve_id.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}-\d{3}$/.test(sigId)) return null;
  const sigType = W_SIG_TYPE[String(sig.group ?? '').trim().toLowerCase()] ?? 'unknown';
  const code = typeof sig.type === 'string' ? sig.type.trim().toUpperCase() : '';
  return {
    sigId, sigType,
    name: sigType !== 'wormhole' && typeof sig.name === 'string' ? sig.name.slice(0, 200) : '',
    whType: sigType === 'wormhole' && /^[A-Z0-9]{2,8}$/.test(code) ? code : '',
    notes: typeof sig.description === 'string' ? sig.description.slice(0, 2000) : '',
  };
}

