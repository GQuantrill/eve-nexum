// Merge a file straight into a map (server: POST /api/maps/:id/merge-file).
// Works out which mapper the file came from and shapes it the way that
// format's import does, so the merge reads it the same.

export type MergeFileFormat = 'nexum' | 'wanderer' | 'pathfinder' | 'tripwire';

/** Display names; product names, so the same in every language. */
export const MERGE_FILE_FORMAT_NAMES: Record<MergeFileFormat, string> = {
  nexum: 'nexum', wanderer: 'Wanderer', pathfinder: 'Pathfinder', tripwire: 'Tripwire',
};

export interface MergeFilePayload { format: MergeFileFormat; file: Record<string, unknown> }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The file's format and the body to send, or null when it's no map we read. */
export function mergeFilePayload(raw: string, fileName: string): MergeFilePayload | null {
  let o: unknown;
  try { o = JSON.parse(raw); } catch { return null; }
  if (!isObj(o)) return null;
  const fromName = fileName.replace(/\.(json|txt)$/i, '');

  // nexum's own export says so.
  if (o.format === 'nexum-map') return { format: 'nexum', file: o };

  // Pathfinder: { config: { name }, data: { systems, connections } }.
  if (isObj(o.data) && Array.isArray(o.data.systems)) {
    const name = (isObj(o.config) && text(o.config.name)) || fromName;
    return { format: 'pathfinder', file: { name, data: o.data } };
  }

  // Tripwire: the chain its client loads -- signatures and wormholes keyed by
  // id, no system list.
  if (!Array.isArray(o.systems) && o.signatures !== undefined && o.wormholes !== undefined) {
    return {
      format: 'tripwire',
      file: { name: fromName, signatures: o.signatures, wormholes: o.wormholes, notes: o.notes ?? {}, origin: o.origin ?? null },
    };
  }

  if (!Array.isArray(o.systems)) return null;
  const first = o.systems.find(isObj);
  // An older nexum export: the raw map, its systems keyed by uuid and carrying
  // eveSystemId. (Wanderer's systems are named too, so a name proves nothing;
  // they carry solar_system_id, or a numeric id in its older export.)
  if (Array.isArray(o.connections) && first && !('solar_system_id' in first)
      && ('eveSystemId' in first || typeof first.id === 'string')) {
    return { format: 'nexum', file: o };
  }
  // Wanderer: systems by EVE id (solar_system_id in its transfer export).
  const name = (isObj(o.map) && text(o.map.name)) || fromName;
  return {
    format: 'wanderer',
    file: { name, version: o.version, systems: o.systems, connections: o.connections ?? [], signatures: o.signatures ?? [] },
  };
}
