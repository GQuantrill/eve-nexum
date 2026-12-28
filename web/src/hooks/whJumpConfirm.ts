import { api } from '../api/client';
import { toast } from '../utils/toastStore';
import { reevaluateConnectionsForSystem } from '../utils/whAutoDetect';
import { isUnresolvedLeadsTo } from '../utils/whDest';
import { useMapStore, awaitConnectionType } from '../store/mapStore';
import i18n from '../i18n';
import type { Signature } from '../types';
import { readUserSetting } from './useUserSetting';
import { wormholeTypesSnapshot } from './useWormholeTypes';
import {
  formatBookmarkName, DEFAULT_BOOKMARK_FORMAT, K162_BOOKMARK_FORMAT_KEY, wormholeBookmarkFormat, bookmarkSystemName } from '../utils/signatureBookmark';
import { copyWhenFocused } from '../utils/copyWhenFocused';
import { connectionForSig, effectiveWhSize } from '../utils/whState';
import {
  chainNumberSettled, forwardChainLabel, withChain, settleChainNumber, parentLabel, isChildLabel,
  noteChainWait,
} from '../utils/chainNumber';

export const COPY_BOOKMARK_ON_JUMP = 'nexum.sig.copyBookmarkOnJump';

// The jumped hole's bookmark name, now that it leads somewhere known, onto the
// clipboard -- the same name its row's copy button gives (map format over the
// pilot's own), so they can rename the in-game bookmark without opening the
// pane.
async function copyJumpedBookmark(sig: Signature, fromMapSystemId: string): Promise<void> {
  if (!readUserSetting<boolean>(COPY_BOOKMARK_ON_JUMP, true)) return;
  const byName = (n: string) => useMapStore.getState().map.systems
    .find((s) => s.name?.trim().toUpperCase() === n.trim().toUpperCase());
  // A number reserved on this hole before the jump is the arrival's number.
  const from = useMapStore.getState().map.systems.find((s) => s.id === fromMapSystemId);
  const parent = parentLabel(from);
  const reserved = sig.chainLabel && parent != null && isChildLabel(parent, sig.chainLabel) ? sig.chainLabel : '';
  // Otherwise a chain number for the system just reached may still be on its way.
  const arrival = byName(sig.whLeadsTo ?? '');
  if (!reserved && arrival && useMapStore.getState().map.chainNumbering) await chainNumberSettled(arrival.id);
  const map = useMapStore.getState().map;
  const format = withChain(wormholeBookmarkFormat(sig, map.bookmarkFormat,
    readUserSetting<string>('nexum.sig.bookmarkFormat', DEFAULT_BOOKMARK_FORMAT),
    readUserSetting<string>(K162_BOOKMARK_FORMAT_KEY, '')), map.chainNumbering);
  const chain = !map.chainNumbering ? ''
    : reserved || forwardChainLabel(map.systems.find((s) => s.id === fromMapSystemId), byName(sig.whLeadsTo ?? ''));
  const sized = { ...sig, whSize: effectiveWhSize(sig, connectionForSig(sig.id, map.connections)) };
  const name = formatBookmarkName(format, sized, wormholeTypesSnapshot(), Date.now(),
    (n) => { const c = byName(n)?.systemClass; return c && c !== 'unknown' ? c : null; },
    (n) => byName(n)?.alias?.trim() || null, chain, bookmarkSystemName(from));
  if (!name) return;
  void copyWhenFocused(name).then((ok) => {
    if (ok) toast.success(i18n.t('signatures.bookmarkCopied', { name }));
  });
}

// After a tracked wormhole jump, record which wormhole signature in the source
// system was jumped — pinning its leads-to to the SPECIFIC arrival system. A
// single plausible hole is filled directly (with an undo); ambiguous cases ask.
// See wh_jump_confirm_feature.md.

// The band value the dropdown uses for an exact C-space class.
function bandFor(cls: string): string {
  if (cls === 'C1' || cls === 'C2' || cls === 'C3') return 'C1-C3';
  if (cls === 'C4' || cls === 'C5') return 'C4-C5';
  return cls; // C6 / C13 / Thera / Pochven / Drifter / HS / LS / NS
}

// A hole is a plausible candidate when it isn't already pinned to a system, and
// its class/band is compatible with where we arrived ("unknown" always is; a
// hole that leads to a different class can't be the one we jumped).
function isCandidate(whLeadsTo: string, arrivalClass: string): boolean {
  const v = (whLeadsTo || '').trim();
  if (!isUnresolvedLeadsTo(v)) return false;           // already a specific system
  if (v === '' || v.toLowerCase() === 'unknown') return true; // unknown → plausible
  return v.toUpperCase() === bandFor(arrivalClass).toUpperCase()
      || v.toUpperCase() === arrivalClass.toUpperCase();
}

export interface WhJumpContext {
  mapId:           string;
  fromMapSystemId: string;       // source system's map-node id (where the hole sig lives)
  toEveSystemId:   number | null;
  toClass:         string;        // arrival system's class, e.g. 'C3'
  toName:          string;        // arrival system's name, e.g. 'J203753' — what we pin the hole to
  connId:          string | null; // the connection the jump traversed
  /** The arrival's map system id: its chain number may wait for the hole
   *  jumped to be known (utils/chainNumber.ts settleChainNumber). */
  toMapSystemId?:  string;
}

// Whether the connection jumped is a wormhole: the server's gate classification
// (the same check that draws the 'G' badge). A fresh connection awaits its
// create POST's result; an existing one is already classified in the store.
async function isWormholeLink(connId: string | null): Promise<boolean> {
  if (!connId) return true;
  const pending = awaitConnectionType(connId);
  const ct = pending
    ? await pending
    : useMapStore.getState().map.connections.find((c) => c.id === connId)?.connectionType ?? 'standard';
  return ct === 'standard';
}

export async function maybeConfirmWhJump(ctx: WhJumpContext): Promise<void> {
  // Nothing filled or asked: the jumped hole won't be known, so a chain number
  // waiting for it goes ahead now.
  const settle = () => { if (ctx.toMapSystemId) settleChainNumber(ctx.toMapSystemId); };
  const asked = await confirmWhJump(ctx, settle).catch(() => false);
  if (!asked) { settle(); return; }
  // Still waiting on the answer: the arrival's pane can ask again ("?").
  if (ctx.toMapSystemId) noteChainWait({ ...ctx, toMapSystemId: ctx.toMapSystemId });
}

// True when it filled a hole or asked the pilot which one; those settle the
// chain number themselves, once the answer is written.
async function confirmWhJump(ctx: WhJumpContext, settle: () => void): Promise<boolean> {
  const { mapId, fromMapSystemId, toEveSystemId, toClass, toName, connId } = ctx;

  let sigs: Signature[];
  try {
    sigs = await api<Signature[]>(`/api/maps/${mapId}/systems/${fromMapSystemId}/signatures`);
  } catch {
    return false;
  }

  // Already accounted for: a wormhole sig here is pinned to exactly where we
  // arrived, so this hole is solved and its connection's backing sig is (or will
  // be) linked by the sig auto-detect. Don't fill a second hole or prompt — this
  // is the "asked which sig on the way back even though one already leads home"
  // case.
  const arrived = toName.toUpperCase();
  if (sigs.some((s) => s.sigType === 'wormhole' && (s.whLeadsTo || '').toUpperCase() === arrived)) {
    // Tie it to the link now, though. The pane that would otherwise do it has
    // just moved on to the arrival, so the hole stayed untied until someone
    // reopened this system -- and a life or mass noted on the sig before the
    // jump never reached the link (only the far end's sig, if saved, did).
    if (await isWormholeLink(connId)) {
      reevaluateConnectionsForSystem(fromMapSystemId, sigs, undefined, false, consumeStaged);
    }
    return false;
  }

  // Eligible = known wormhole sigs not yet pinned to a system, whose class is
  // compatible with where we arrived. Unknowns (non-wormhole) are never touched.
  // Bail before the gate check when there's nothing to fill.
  const candidates = sigs.filter((s) => s.sigType === 'wormhole' && isCandidate(s.whLeadsTo, toClass));
  // No scanned hole fits, but there are signatures nobody has identified yet
  // (pasted before they were scanned down): one of them may be the hole just
  // jumped. Ask, never guess -- they could as well be data or relic sites.
  // Without this the hole was never tied to its link, so when it later
  // vanished from a scan nothing was cut.
  const unscanned = candidates.length === 0
    ? sigs.filter((s) => s.sigType === 'unknown' && !s.whLeadsTo && !!s.sigId)
    : [];
  if (candidates.length === 0 && unscanned.length === 0) return false;

  // Wormhole jump only. Use the connection's server gate classification — the
  // same map_stargates check that draws the 'G' badge, reliable now that gates
  // are classified from the endpoints' eve ids at create time. For a fresh
  // connection, await the create POST's result; an existing one is already
  // classified in the store. Proceed ONLY for a confirmed 'standard' (wormhole)
  // — a gate / jump-bridge / unknown is left alone, so no false fills on a gate.
  if (!(await isWormholeLink(connId))) return false;

  function consumeStaged(sigRowId: string): void {
    api(`/api/maps/${mapId}/systems/${fromMapSystemId}/signatures/${sigRowId}`, {
      method: 'PATCH',
      body:   JSON.stringify({ massStatus: '', timeStatus: '', whSize: '' }),
    }).catch(() => { /* the connection holds the state now; a stale copy only shows until linked */ });
  }

  const t = i18n.t.bind(i18n);
  const label = (s: Signature): string => s.sigId || s.whType || s.name || '???';
  const dedupeKey = `whjump:${fromMapSystemId}->${toEveSystemId ?? '?'}`;

  // Write a hole's leads-to and re-run the same connection auto-detect the sig
  // pane uses on edit, so the map edge picks up the WH type. `oldSig` is the
  // pre-write state — it lets the auto-detect follow/clear the right link.
  // `s` is the hole the pilot picked (or the only candidate), so pass it as the
  // preferred backing signature -- otherwise the auto-detect's K162 tie-break
  // can attribute the jump to the other hole leading to the same system.
  const writeLeadsTo = (s: Signature, value: string, oldSig: Signature): void => {
    // An unidentified sig the pilot says they jumped is a wormhole.
    const patch: Partial<Signature> = s.sigType === 'unknown'
      ? { whLeadsTo: value, sigType: 'wormhole' }
      : { whLeadsTo: value };
    api(`/api/maps/${mapId}/systems/${fromMapSystemId}/signatures/${s.id}`, {
      method: 'PATCH',
      body:   JSON.stringify(patch),
    }).catch(() => { /* best-effort; the user can still set it by hand */ })
      .finally(() => {
        // The pilot's own edits don't come back over the live feed, so a
        // signature pane still showing the origin reloads to show the hole's
        // leads-to (it used to need a click away and back).
        useMapStore.getState().bumpSigRev(fromMapSystemId);
        // The hole jumped is known now: number the arrival (a reserved number
        // is already taken by the write above).
        if (value === toName) settle();
      });
    const updated = sigs.map((x) => (x.id === s.id ? { ...x, ...patch } : x));
    reevaluateConnectionsForSystem(fromMapSystemId, updated, oldSig, false, consumeStaged, s.id);
  };

  // One plausible hole → fill it directly (no prompt), with an undo. Several →
  // ask which one (no safe way to guess).
  if (candidates.length === 1) {
    const sole = candidates[0];
    const prev = sole.whLeadsTo;
    writeLeadsTo(sole, toName, sole);
    void copyJumpedBookmark({ ...sole, whLeadsTo: toName }, fromMapSystemId);
    toast.show(t('whJump.filled', { sig: label(sole), system: toName }), {
      kind: 'success', dedupeKey, ttlMs: 8000,
      actions: [
        { label: t('whJump.undo'), onClick: () => writeLeadsTo(sole, prev, { ...sole, whLeadsTo: toName }) },
      ],
    });
    return true;
  }

  toast.show(t('whJump.confirmMany', { system: toName }), {
    kind: 'info', sticky: true, dedupeKey,
    actions: [
      // Alphabetical, so the list matches the scan window; "unmapped" last.
      ...[...(candidates.length ? candidates : unscanned)]
        .sort((a, b) => label(a).localeCompare(label(b)))
        .map((s) => ({ label: label(s), onClick: () => {
        writeLeadsTo(s, toName, s);
        void copyJumpedBookmark({ ...s, whLeadsTo: toName }, fromMapSystemId);
      } })),
      { label: t('whJump.unmapped'), onClick: settle },
    ],
  });
  return true;
}
