import type { Signature, SigType } from '../types';
import { GHOST_SUFFIX } from './ghostSites';
import { leadsToFromSigName, isDrifterHole } from './whDest';
import { SITE_GROUPS, siteKind, ANOM_GROUPS, scanKey } from './scanLocale';

// Reading a probe-scanner paste, and what it may change on a signature that is
// already on the map. Kept out of SignaturePane so the rules can be tested.

export interface ParsedSig { sigId: string; sigType: SigType; name: string; whLeadsTo: string; whType: string; }

export function parseSigClipboard(text: string): ParsedSig[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((line): ParsedSig[] => {
      const parts = line.split('\t');
      const sigId = parts[0]?.trim().toUpperCase() ?? '';
      if (!/^[A-Z]{3}-\d{3}$/.test(sigId)) return [];
      // Skip cosmic anomalies — they live in the Anomalies pane. The scanner's
      // group column ("Cosmic Anomaly" vs "Cosmic Signature") lets a single
      // Ctrl+A/Ctrl+C of the whole window route each row to the right pane.
      // Rows without a group column (partial/manual pastes) still pass through.
      // In the client's language (scanLocale.ts).
      if (ANOM_GROUPS.has(scanKey(parts[1]))) return [];
      const group = scanKey(parts[2]);
      const col3 = parts[3]?.trim() ?? '';
      // A Spanish client writes "40.0 %".
      const name = /^\d+\.?\d*\s?%$/.test(col3) ? '' : col3;
      // Working out a type we don't know the name of (siteKind) is only for a
      // full scanner row; a partial paste can have anything in that column.
      const full = parts.length >= 5 && !!scanKey(parts[1]);
      // Ghost sites report as an ordinary site in the scanner's type column —
      // the name is what gives them away ("Superior Blood Raider Covert
      // Research Facility"). Same string the server already uses to log them.
      const sigType: SigType = GHOST_SUFFIX.test(name)
        ? 'ghost'
        : full ? siteKind(group) : (SITE_GROUPS[group] ?? 'unknown');
      // "Unidentified Wormhole" is a Drifter hole and says so before anyone
      // identifies it. Only for a row we already know is a wormhole — the
      // leads-to cell isn't rendered for other types, so it would be storing a
      // value nobody could see or correct.
      const whLeadsTo = sigType === 'wormhole' ? leadsToFromSigName(name) : '';
      return [{ sigId, sigType, name, whLeadsTo, whType: '' }];
    });
}

/**
 * Where a hole's mass and life start when a paste first shows it as a
 * wormhole: more than half its mass left, less than a day to live -- what
 * nearly every hole reads at show-info, so a scout only changes the odd one.
 * Staged on the sig like any reading (utils/whState.ts), so on a jump it only
 * fills what the connection hasn't got, and a sooner life from the other side
 * still wins.
 */
export const PASTED_WH_STATE = { massStatus: 'moreThan50', timeStatus: 'lessThan24h' } as const;

/**
 * What a pasted row changes on the signature already holding its scan id.
 *
 * A paste only ever ADDS what the scanner knows. Probe a sig down, mark it a
 * wormhole by hand, then re-paste after a disconnect while the scanner still
 * shows it as a bare "Cosmic Signature": that row reads as type 'unknown' with
 * no name, so it changes nothing, overwrite mode or not. The hole's type,
 * mass and life are never touched, and where it leads is only filled if blank.
 * A sig this paste first shows as a wormhole gets PASTED_WH_STATE, unless
 * someone already noted its mass or life.
 */
export function pasteUpdatesFor(match: Signature, p: ParsedSig): Partial<Signature> {
  const updates: Partial<Signature> = {};
  if (p.sigType !== 'unknown') updates.sigType = p.sigType;
  if (p.sigType === 'wormhole' && match.sigType !== 'wormhole' && !match.massStatus && !match.timeStatus) {
    Object.assign(updates, PASTED_WH_STATE);
  }
  if (p.name) updates.name = p.name;
  // Fill a blank only — never overwrite a destination someone scouted.
  if (p.whLeadsTo && !match.whLeadsTo) updates.whLeadsTo = p.whLeadsTo;
  // Likewise the hole type: only ever into a blank (forScannedSystem).
  if (p.whType && !match.whType) updates.whType = p.whType;
  return updates;
}

/**
 * Inside a Drifter system the "Unidentified Wormhole"s are the way OUT, to
 * k-space, not into Drifter space -- so the name says nothing about where they
 * lead and the leads-to it implied is dropped. They are the far end of a hole
 * opened from outside, so each one is a K162: filled in (into a blank only).
 * Outside the hub the name gives no type: the hole into each Drifter system
 * has its own.
 */
export function forScannedSystem(parsed: ParsedSig[], systemClass: string | null | undefined): ParsedSig[] {
  if (systemClass !== 'Drifter') return parsed;
  return parsed.map((p) => (isDrifterHole(p) ? { ...p, whLeadsTo: '', whType: 'K162' } : p));
}
