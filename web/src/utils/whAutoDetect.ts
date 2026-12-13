import { useMapStore } from '../store/mapStore';
import type { Signature, MapConnection } from '../types';
import { pendingWhState, lifePatch } from './whState';
import { isUnresolvedLeadsTo } from './whDest';

/**
 * After a signature was edited or deleted, re-evaluate every connection that
 * touches `systemId` against the latest set of sigs on this system.
 *
 * For each such connection:
 *  - If any sig backs the link (whType + whLeadsTo, where whLeadsTo matches the
 *    other endpoint by class OR by name), fill / upgrade conn.type with the
 *    best non-K162 match.
 *  - If no sig backs it any more AND the previously-edited sig used to back
 *    it AND conn.type still matches that old whType, clear the connection
 *    back to `null` (so it's eligible for auto-fill again).
 *  - User-cleared connections (conn.type === '') and unrelated manual values
 *    are left alone.
 *
 * The `oldSig` argument is the sig's state BEFORE the edit/delete — it lets us
 * detect "this sig used to back this connection" so we don't accidentally
 * clear a value the user typed manually.
 */
export function reevaluateConnectionsForSystem(
  systemId: string,
  allSigs:  Signature[],
  oldSig:   Signature | undefined,
  // When true, a connection that this (deleted) sig used to back is QUARANTINED
  // — flagged `broken` rather than just having its type cleared — because a sig
  // vanishing means the wormhole collapsed. Used by sig deletion / overwrite-
  // paste; sig edits pass false and keep the old "clear the type" behaviour.
  breakOnOrphan = false,
  // Called with a signature's id once its staged mass/life has been moved onto
  // a connection, so the caller can clear the sig's copy.
  onStagedConsumed?: (sigId: string) => void,
  // The signature the PILOT said they jumped. When two holes in a system lead
  // to the same place, the tie-break below cannot tell them apart and guesses;
  // this is the answer, so it wins outright.
  preferSigId?: string,
): void {
  const { map, updateConnection } = useMapStore.getState();
  const oldType  = oldSig?.whType?.toUpperCase();
  const oldLeads = oldSig?.whLeadsTo?.toUpperCase();

  for (const conn of map.connections) {
    // Only wormhole ('standard') connections carry a WH type — skip gates and
    // Ansiblex links so a sig that leads to a bare class ("HS") can't stamp a
    // WH code onto a gate link to a same-class neighbour.
    if (conn.connectionType !== 'standard') continue;
    const otherId =
      conn.sourceId === systemId ? conn.targetId :
      conn.targetId === systemId ? conn.sourceId :
      null;
    if (!otherId) continue;
    const otherSys = map.systems.find(s => s.id === otherId);
    if (!otherSys) continue;
    const oc = otherSys.systemClass.toUpperCase();
    const on = (otherSys.name ?? '').toUpperCase();

    // Sigs on this system that back the link: a scanned wormhole whose leads-to
    // points at the other endpoint, by exact system name (pinned) or by class.
    const backing = allSigs.filter(
      (s) => s.whType && s.whLeadsTo &&
        (s.whLeadsTo.toUpperCase() === oc || s.whLeadsTo.toUpperCase() === on),
    );
    const backingCodes = backing.map((s) => (s.whType ?? '').toUpperCase());

    // Normally prefer a typed sig over a K162: a K162 names no type of its
    // own, so when both back a link the typed one says more.
    //
    // But that is a guess, and it was overriding a fact. With two holes to the
    // same system -- a K162 and, say, a C008 frigate hole -- the pilot is asked
    // which one they jumped, and this then stamped the C008 on it regardless.
    // An answer beats a heuristic, so a chosen signature wins even when it is
    // the K162.
    const chosen = preferSigId ? backing.find((s) => s.id === preferSigId) : undefined;
    const best = (chosen?.whType ?? '').toUpperCase()
      || backingCodes.find(t => t !== 'K162')
      || backingCodes[0];

    // True when this connection's current type was auto-filled from the sig
    // being re-evaluated (its OLD whType still equals conn.type, and its old
    // leadsTo pointed at the other endpoint). Lets us follow edits to that sig
    // without clobbering a type the user typed by hand.
    const oldBackedThis = !!(
      oldType && oldLeads &&
      (oldLeads === oc || oldLeads === on) &&
      conn.type && conn.type.toUpperCase() === oldType
    );

    const endField = conn.sourceId === systemId ? 'sourceSignatureId' : 'targetSignatureId';

    // A deleted sig that was tied to THIS link specifically -- linked as its
    // backing signature, or pinned to the connected system by name -- was the
    // hole, whatever its type says. The type test in oldBackedThis misses the
    // K162 end: a link labelled with the code on the far side is backed here
    // by a K162, which never equals the label, so deleting it did nothing.
    // (eve-scout copies hit this every time: the code goes on one end only.)
    //
    // And only another sig tied to the link just as tightly keeps it alive. A
    // sig that merely leads to the same CLASS is a different hole -- Thera has
    // dozens of "HS" exits -- and must not stand in for the one deleted.
    //
    // Pinned by name is enough without a type: a hole jumped before it was
    // scanned (or whose code nobody typed in) leads to the system it names
    // just the same, and its vanishing from a re-scan should cut the link.
    if (breakOnOrphan && !conn.broken && oldSig) {
      const linkedOld = conn[endField] === oldSig.id;
      const pinnedOld = !!(on && oldLeads === on);
      if (linkedOld || pinnedOld) {
        const tied = !!on && allSigs.some((s) =>
          s.id !== oldSig.id && (s.whLeadsTo ?? '').toUpperCase() === on);
        if (!tied) { updateConnection(conn.id, { broken: true }); continue; }
      }
    }

    // Still tied to a sig here: its backing signature, or one pinned to the
    // connected system by name. A sig that only matches the CLASS is a
    // different hole -- an overwrite paste brings today's H296 -> C5 in as it
    // removes yesterday's -- so it can fill in a type but can't keep a link
    // alive or bring a severed one back.
    const tiedNow = backing.some((s) =>
      s.id === conn[endField] || (!!on && (s.whLeadsTo ?? '').toUpperCase() === on));

    if (breakOnOrphan && !conn.broken && oldBackedThis && !tiedNow) {
      updateConnection(conn.id, { broken: true });
      continue;
    }

    // The deleted sig led to the other end's class and nothing here leads
    // there any more. A link jumped before its hole was scanned never gets
    // tied to the sig (a class match found later isn't trusted as the backing
    // one) or typed from it, so the tests above passed it by: the hole to Paala
    // vanished from a re-scan and its link stayed live. With no sig left that
    // could be that hole, it has gone. Only untyped links: a typed one is
    // handled above by its type.
    if (breakOnOrphan && !conn.broken && oldSig && !conn.type && conn[endField] == null &&
        (oldSig.sigType === 'wormhole' || !!oldType) &&
        (oldLeads === oc || oldLeads === on) && backing.length === 0 &&
        !allSigs.some((s) => s.id !== oldSig.id && (s.whLeadsTo ?? '').toUpperCase() === oc)) {
      updateConnection(conn.id, { broken: true });
      continue;
    }

    const patch: Partial<Omit<MapConnection, 'id'>> = {};

    if (best) {
      if (conn.broken) {
        // A sig tied to this link is back (e.g. it reappeared in a re-scan) —
        // un-quarantine it and restore the type.
        if (tiedNow) { patch.broken = false; patch.type = best; }
      } else if (conn.type === null || (conn.type.toUpperCase() === 'K162' && best !== 'K162')) {
        // Empty, or a K162 placeholder being upgraded to a real code.
        patch.type = best;
      } else if (oldBackedThis && conn.type.toUpperCase() !== best.toUpperCase()) {
        // The sig that auto-filled this connection had its WH type changed —
        // follow it so editing a sig's type updates the map label too.
        patch.type = best;
      }
      // else: '' (user cleared) or a manual real code — leave the type.
    } else if (oldBackedThis && !conn.broken) {
      // No sig backs the connection any more. If this sig used to back it:
      //  - on a delete (breakOnOrphan), quarantine it — the hole collapsed, so
      //    sever the chain visually but keep it traceable;
      //  - on an edit, just clear the orphaned auto-filled type as before.
      if (breakOnOrphan) patch.broken = true; else patch.type = null;
    }

    // Record which sig backs this end, so both ends of the hole share one
    // state (the connection's): a change at either end shows at the other.
    // Only an UNAMBIGUOUS sig -- the single hole whose leads-to names the
    // connected system -- and never overriding a manual link. (A K162 twin
    // pinned alongside the real code is fine: the real code wins.) Not on a
    // severed link, which a re-scan has to bring back on its own.
    //
    // The sig tied to this end now names ANOTHER system: it's that hole now,
    // so untie it here (the pass over that system's link ties it there, and
    // it shows that hole's state). Cleared or a bare class doesn't count --
    // that isn't saying it goes elsewhere.
    const tiedSig = conn[endField] ? allSigs.find((s) => s.id === conn[endField]) : undefined;
    const tiedLeads = (tiedSig?.whLeadsTo ?? '').trim();
    const repoint = !!(tiedSig && on && !isUnresolvedLeadsTo(tiedLeads) && tiedLeads.toUpperCase() !== on);
    if (repoint) patch[endField] = null;

    if ((!conn[endField] || repoint) && !conn.broken && on) {
      // Pinned by name is enough without a type: the hole goes there whatever
      // it's called.
      const pinned = allSigs.filter((s) =>
        (s.whLeadsTo ?? '').toUpperCase() === on && (s.sigType === 'wormhole' || !!s.whType));
      const pinnedReal = pinned.filter((s) => (s.whType ?? '').toUpperCase() !== 'K162');
      // Only a sig whose leads-to NAMES the connected system is that hole.
      // A class match ("C5", which picking a type fills in by itself) could
      // be any hole of that class, and linking it hands it this link's
      // mass and life -- an exit sig took the hole's state the moment its
      // type was picked, before anyone said where it goes. The jump prompt
      // pins the hole jumped, so scan-then-jump still links.
      const linkSig =
        pinnedReal.length === 1 ? pinnedReal[0] :
        pinned.length === 1     ? pinned[0]     :
        undefined; // several plausible holes — ambiguous, leave it to the user
      if (linkSig) {
        patch[endField] = linkSig.id;
        // Hand over anything the scout noted at the hole before it was
        // jumped. Only fills gaps — a value already on the connection came
        // from the other side or from someone flying it, either of which
        // beats a staged observation. The sig's copy is cleared so there's
        // one place holding the state from here on.
        const staged = pendingWhState(linkSig);
        if (staged) {
          // 'stable' is a new connection's default, not a reading.
          if (staged.massStatus && (!conn.massStatus || conn.massStatus === 'stable')) {
            patch.massStatus = staged.massStatus;
          }
          // A connection always has a size (large until known), so a size
          // seen at the hole wins: it was read off the hole itself.
          if (staged.whSize) patch.size = staged.whSize;
          // Life is an expiry with the bucket derived from it, so hand the
          // staged EOL over as an expiry — copying the bucket alone would be
          // recomputed away seconds later.
          // A typed connection already carries an expiry from its type's
          // full life; that's an estimate, not a reading, so the hole's own
          // reading still wins when it's sooner. A checked ">24h" only marks
          // a connection nobody has noted a life for.
          if (staged.timeStatus) {
            const life = lifePatch(staged.timeStatus, conn);
            const cur = conn.lifetimeExpiresAt ? Date.parse(conn.lifetimeExpiresAt) : NaN;
            const next = life.lifetimeExpiresAt ? Date.parse(life.lifetimeExpiresAt) : NaN;
            if (staged.timeStatus === 'moreThan24h') {
              if (!conn.timeStatus || conn.timeStatus === 'fresh') patch.timeStatus = 'moreThan24h';
            } else if (!conn.lifetimeExpiresAt || (next < cur)) {
              Object.assign(patch, life);
            }
          }
          onStagedConsumed?.(linkSig.id);
        }
      }
    }

    if (Object.keys(patch).length) updateConnection(conn.id, patch);
  }
}
