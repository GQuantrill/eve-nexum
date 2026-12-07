// Export selected systems as rows for another mapper or a spreadsheet: one row
// per signature (a system with none still gets a row), wormhole details filled
// in from the link the signature backs. Built from the same clip that Copy
// systems uses (mapClipboard.ts), so it sees exactly what Copy would.

import type { GroupMeaning } from './selectionImport';
import { endType, tiedLink, type FillSig, type FillSystem, type FillLink } from './whSigFill';
import type { WormholeSpec } from '../hooks/useWormholeTypes';

export interface ClipSystem {
  id: string; name: string; alias?: string | null; locked?: boolean; customLabels?: string[]; systemClass?: string;
}
export interface ClipSignature {
  id: string; systemId: string; sigId: string; sigType: string; name: string;
  whType: string; whLeadsTo?: string; massStatus?: string; timeStatus?: string;
}
export interface ClipConnection {
  sourceId: string; targetId: string; size: string; massStatus: string | null; timeStatus: string | null;
  sourceSignatureId: string | null; targetSignatureId: string | null;
  connectionType?: string; type?: string | null; broken?: boolean;
}
export interface Clip {
  name: string;
  systems: ClipSystem[];
  signatures: ClipSignature[];
  connections: ClipConnection[];
  chains?: { name: string; systemIds: string[] }[];
}

export const EXPORT_COLUMNS = [
  'group', 'system', 'signature', 'sig-type', 'name', 'to-system', 'from-type', 'to-type',
  'size', 'mass-remaining', 'life-remaining',
] as const;
export type ExportRow = Record<(typeof EXPORT_COLUMNS)[number], string>;

// Mass left, as the percentage bands EVE shows.
const MASS: Record<string, string> = { stable: '100', destabilized: '50', critical: '10' };
// Hours of life left, as the bands EVE shows.
const LIFE: Record<string, string> = {
  fresh: '48', lessThan24h: '24', eol: '4', lessThan4h: '4', lessThan1h: '1', expired: '0',
};

// The text of a custom label: 't:<text>' or 't:#rrggbb:<text>'; icons have none.
const labelText = (l: string) => (l.startsWith('t:') ? l.replace(/^t:(#[0-9a-fA-F]{6}:)?/, '') : '');

export function exportRows(
  clip: Clip, skipLocked: boolean, meaning: GroupMeaning = 'map',
  whTypes: Readonly<Record<string, Pick<WormholeSpec, 'dest'>>> = {},
): ExportRow[] {
  // What goes in "group": the map's name, the saved chain the system is in,
  // or its first text label.
  const chainOf = new Map<string, string>();
  for (const c of clip.chains ?? []) for (const id of c.systemIds) if (!chainOf.has(id)) chainOf.set(id, c.name);
  const groupOf = (s: ClipSystem) => meaning === 'chain' ? chainOf.get(s.id) ?? ''
    : meaning === 'label' ? (s.customLabels ?? []).map(labelText).find(Boolean) ?? ''
      : clip.name;

  const systems = clip.systems.filter((s) => !(skipLocked && s.locked));
  const keep = new Set(systems.map((s) => s.id));
  const nameOf = new Map(clip.systems.map((s) => [s.id, s.name]));
  const sigById = new Map(clip.signatures.map((g) => [g.id, g]));
  // Signature id -> the link it backs, and which end it is on.
  const linkOf = new Map<string, { c: ClipConnection; other: string; otherSig: string | null }>();
  for (const c of clip.connections) {
    if (c.sourceSignatureId) linkOf.set(c.sourceSignatureId, { c, other: c.targetId, otherSig: c.targetSignatureId });
    if (c.targetSignatureId) linkOf.set(c.targetSignatureId, { c, other: c.sourceId, otherSig: c.sourceSignatureId });
  }

  // A signature not formally tied to its link can still be the hole: the only
  // one there pinned to the far system by name (whSigFill.ts). And a blank
  // type can be worked out from the link, as the signature list fills it in.
  const fillSystems = new Map<string, FillSystem>(clip.systems.map((s) =>
    [s.id, { id: s.id, name: s.name, systemClass: s.systemClass ?? '' }]));
  const fillSigs: Record<string, FillSig[]> = {};
  for (const g of clip.signatures) {
    if (g.sigType !== 'wormhole') continue;
    (fillSigs[g.systemId] ??= []).push({ id: g.id, whType: g.whType ?? '', leadsTo: g.whLeadsTo ?? '' });
  }
  const clipOf = new Map<FillLink, ClipConnection>();
  const fillLinks: FillLink[] = clip.connections.map((c) => {
    const f = { ...c, connectionType: c.connectionType ?? 'standard', type: c.type ?? null };
    clipOf.set(f, c);
    return f;
  });
  const tiedOf = (g: ClipSignature) => {
    const here = fillSystems.get(g.systemId);
    const me = fillSigs[g.systemId]?.find((x) => x.id === g.id);
    return here && me ? { here, t: tiedLink(me, here, fillSystems, fillLinks, fillSigs) } : null;
  };

  const empty = (s: ClipSystem): ExportRow => ({
    group: groupOf(s), system: s.name, signature: '', 'sig-type': '', name: '', 'to-system': '', 'from-type': '',
    'to-type': '', size: '', 'mass-remaining': '', 'life-remaining': '',
  });

  const rows: ExportRow[] = [];
  for (const s of systems) {
    const sigs = clip.signatures.filter((g) => g.systemId === s.id && keep.has(g.systemId));
    if (sigs.length === 0) { rows.push(empty(s)); continue; }
    for (const g of sigs) {
      const row = { ...empty(s), signature: g.sigId, 'sig-type': g.sigType, name: g.name };
      if (g.sigType === 'wormhole') {
        const tied = tiedOf(g);
        const l = linkOf.get(g.id) ?? (tied?.t
          ? { c: clipOf.get(tied.t.link)!, other: tied.t.far.id, otherSig: tied.t.farSig?.id ?? null }
          : undefined);
        const mass = l?.c.massStatus ?? g.massStatus ?? '';
        const life = l?.c.timeStatus ?? g.timeStatus ?? '';
        row['to-system'] = l ? nameOf.get(l.other) ?? '' : '';
        const farType = l?.otherSig ? sigById.get(l.otherSig)?.whType ?? '' : '';
        const t = tied?.t;
        row['from-type'] = g.whType
          || (t ? endType(t.link, tied!.here, t.far, farType, whTypes) ?? '' : '');
        row['to-type'] = farType
          || (t ? endType(t.link, t.far, tied!.here, g.whType ?? '', whTypes) ?? '' : '');
        row.size = l?.c.size ?? '';
        row['mass-remaining'] = MASS[mass] ?? '';
        row['life-remaining'] = LIFE[life] ?? '';
      }
      rows.push(row);
    }
  }
  return rows;
}

// A spreadsheet runs a cell starting with = + - @ as a formula, and signature
// names and notes are typed by other pilots. Such a cell gets a leading '.
const guard = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export function toDelimited(rows: ExportRow[], sep: ',' | '\t'): string {
  const cell = (raw: string) => {
    const v = guard(raw);
    if (sep === '\t') return v.replace(/[\t\r\n]+/g, ' ');
    return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  return [EXPORT_COLUMNS.join(sep), ...rows.map((r) => EXPORT_COLUMNS.map((c) => cell(r[c])).join(sep))].join('\r\n') + '\r\n';
}

export function toJson(rows: ExportRow[]): string {
  return JSON.stringify(rows, null, 2);
}
