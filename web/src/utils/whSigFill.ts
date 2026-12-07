import { whDestClass } from './whDest';
import type { WormholeSpec } from '../hooks/useWormholeTypes';

// A hole's type and destination live in two places: on its signature, and on
// the link it backs on the map. A signature filled in updates its link
// (whAutoDetect.ts), but a link that got its type another way (typed on the
// link, the K162 end of a hole typed at the far end, a jump, an import) never
// told its signature: the map showed "B735" while the row stayed blank, and so
// did anything read from the rows (a copy, an export). This works out what a
// blank signature can take from its link. Only blanks: a pilot's entry stands.

export interface FillSig { id: string; whType: string; leadsTo: string }
export interface FillSystem { id: string; name: string; systemClass: string }
export interface FillLink {
  sourceId: string; targetId: string; connectionType: string; type: string | null; broken?: boolean;
  sourceSignatureId?: string | null; targetSignatureId?: string | null;
}
type WhTypes = Readonly<Record<string, Pick<WormholeSpec, 'dest'>>>;

/** The signature at `hereId`'s end of a link: the one it is backed by, else
 *  the only one there pinned to the far system by name. As linkSigIds.ts. */
export function tiedSig(link: FillLink, hereId: string, far: FillSystem, sigs: readonly FillSig[]): FillSig | undefined {
  const backing = link.sourceId === hereId ? link.sourceSignatureId : link.targetSignatureId;
  if (backing) {
    const s = sigs.find((g) => g.id === backing);
    if (s) return s;
  }
  const name = far.name.trim().toUpperCase();
  if (!name) return undefined;
  const pinned = sigs.filter((g) => g.leadsTo.trim().toUpperCase() === name);
  return pinned.length === 1 ? pinned[0] : undefined;
}

/**
 * The hole's type at `here`'s end of a link, or null when it can't be told.
 * One end of a hole is its code and the other a K162: what the far end's
 * signature says settles it, else where the code leads (a C5-bound code
 * between a C3 and a C5 sits in the C3). Between two of the same class it
 * could be either end, so nothing.
 */
export function endType(
  link: FillLink, here: FillSystem, far: FillSystem, farType: string, whTypes: WhTypes,
): string | null {
  const code = (link.type ?? '').trim().toUpperCase();
  const other = farType.trim().toUpperCase();
  if (other === 'K162') return code && code !== 'K162' ? code : null;
  if (other) return 'K162';
  if (!code || code === 'K162') return null;
  const dest = whDestClass(code, whTypes);
  if (!dest) return null;
  const toFar = dest === far.systemClass, toHere = dest === here.systemClass;
  if (toFar && !toHere) return code;
  if (toHere && !toFar) return 'K162';
  return null;
}

/** The link `sig` (a wormhole signature in `here`) is tied to, with the
 *  system at its far end and that end's signature, if any. */
export function tiedLink(
  sig: FillSig,
  here: FillSystem,
  systems: ReadonlyMap<string, FillSystem>,
  links: readonly FillLink[],
  sigsBySystem: Readonly<Record<string, readonly FillSig[]>>,
): { link: FillLink; far: FillSystem; farSig: FillSig | undefined } | null {
  for (const link of links) {
    if (link.connectionType !== 'standard' || link.broken) continue;
    const farId = link.sourceId === here.id ? link.targetId : link.targetId === here.id ? link.sourceId : null;
    const far = farId ? systems.get(farId) : undefined;
    if (!far) continue;
    if (tiedSig(link, here.id, far, sigsBySystem[here.id] ?? [sig])?.id !== sig.id) continue;
    return { link, far, farSig: tiedSig(link, far.id, here, sigsBySystem[far.id] ?? []) };
  }
  return null;
}

/** What `sig` can take from the link it is tied to: its leads-to and type,
 *  where it has none. Empty when nothing. */
export function linkFill(
  sig: FillSig,
  here: FillSystem,
  systems: ReadonlyMap<string, FillSystem>,
  links: readonly FillLink[],
  sigsBySystem: Readonly<Record<string, readonly FillSig[]>>,
  whTypes: WhTypes,
): { whType?: string; whLeadsTo?: string } {
  const noLeads = !sig.leadsTo.trim();
  const noType = !sig.whType.trim();
  if (!noLeads && !noType) return {};
  const tied = tiedLink(sig, here, systems, links, sigsBySystem);
  if (!tied) return {};
  const out: { whType?: string; whLeadsTo?: string } = {};
  if (noLeads && tied.far.name.trim()) out.whLeadsTo = tied.far.name.trim();
  if (noType) {
    const t = endType(tied.link, here, tied.far, tied.farSig?.whType ?? '', whTypes);
    if (t) out.whType = t;
  }
  return out;
}
