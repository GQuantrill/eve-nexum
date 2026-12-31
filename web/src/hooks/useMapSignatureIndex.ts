import { useEffect, useRef } from 'react';
import { api } from '../api/client';
import { lastScanIndex } from '../utils/scanAge';
import { useMapStore, sigRevTotal } from '../store/mapStore';
import type { SystemContent } from '../store/mapStore';
import type { WhSig } from '../utils/undivedWormholes';
import { useShareMode } from '../context/ShareModeContext';

interface SigRow { id: string; sigId: string; systemId: string; sigType: string; name: string; whType: string; whLeadsTo: string; updatedAt?: string }
interface AnomRow { systemId: string; anomType: string; name: string; updatedAt?: string }

/** How long a burst of sig / anom changes has to go quiet before refetching. */
const REFETCH_SETTLE_MS = 400;

function uniqPush(arr: string[], v: string) {
  if (v && !arr.includes(v)) arr.push(v);
}

/**
 * Mounted once (in MapCanvas). Keeps two map-wide indexes fresh without opening
 * every system's pane:
 *  - sigTypesBySystem: the scanned wormhole-type codes per system (watchlist).
 *  - contentBySystem:  the sig types, anomaly types and site names per system,
 *    powering the content filter.
 * Bulk-fetches on map switch and re-fetches whenever any system's sigs/anoms
 * change remotely (sigRev/anomRev tick). The open sig pane also pushes its own
 * edits straight into sigTypesBySystem so the user's scans reflect instantly.
 */
export function useMapSignatureIndex() {
  const activeMapId = useMapStore((s) => s.activeMapId);
  const setSigTypesBulk = useMapStore((s) => s.setSigTypesBulk);
  const setScanBulk = useMapStore((s) => s.setScanBulk);
  const setLastScanBulk = useMapStore((s) => s.setLastScanBulk);
  const setContentBulk = useMapStore((s) => s.setContentBulk);
  const setWhSigsBulk = useMapStore((s) => s.setWhSigsBulk);
  const setSigIndexMapId = useMapStore((s) => s.setSigIndexMapId);
  const setSigIndexRev = useMapStore((s) => s.setSigIndexRev);
  const { isShareMode } = useShareMode();
  // Sum of all per-system sig + anom revisions — bumps when any remote change
  // arrives, so we re-pull. Cheap; the map's system set is small.
  const rev = useMapStore(sigRevTotal);

  // The map last loaded: a new map loads at once, a change on the same map waits.
  const loadedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!activeMapId || isShareMode) { loadedFor.current = null; setSigTypesBulk({}); setScanBulk({}); setLastScanBulk({}); setContentBulk({}); setWhSigsBulk({}); setSigIndexMapId(null); setSigIndexRev(null); return; }
    let cancelled = false;
    const ctrl = new AbortController();
    // Changes arrive in bursts -- a paste or a sweep sends one event per
    // system -- and each used to refetch the whole map's sigs and anoms. Wait
    // for the burst to settle, and abort a fetch a newer change has overtaken.
    const delay = loadedFor.current === activeMapId ? REFETCH_SETTLE_MS : 0;
    loadedFor.current = activeMapId;
    const timer = setTimeout(() => {
      // A failed fetch keeps what's already loaded rather than blanking it: an
      // empty index followed by a good one makes every signature look new to the
      // watchlist. The next sig change (or map switch) tries again.
      Promise.all([
        api<SigRow[]>(`/api/maps/${activeMapId}/signatures`, { signal: ctrl.signal }),
        api<AnomRow[]>(`/api/maps/${activeMapId}/anomalies`, { signal: ctrl.signal }),
      ])
        .then(([sigs, anoms]) => {
          if (cancelled) return;
          const whBySystem: Record<string, string[]> = {};
          const whSigs: Record<string, WhSig[]> = {};
          const content: Record<string, SystemContent> = {};
          // Scan progress. Derived from the same fetch, so the badge costs no
          // extra request: a signature counts as scanned once it has any type
          // other than 'unknown', which is what the probe-scanner paste leaves
          // behind for a hole nobody has identified yet.
          const scan: Record<string, { total: number; scanned: number }> = {};
          const ensure = (id: string): SystemContent => (content[id] ??= { sigTypes: [], anomTypes: [], names: [] });

          for (const r of sigs) {
            if (r.whType) (whBySystem[r.systemId] ??= []).push(r.whType.toUpperCase());
            if (r.sigType === 'wormhole') {
              (whSigs[r.systemId] ??= []).push({
                id: r.id, sigId: r.sigId ?? '', whType: r.whType ?? '', leadsTo: r.whLeadsTo ?? '',
              });
            }
            const c = ensure(r.systemId);
            uniqPush(c.sigTypes, r.sigType);
            if (r.name) uniqPush(c.names, r.name.toLowerCase());
            const sc = (scan[r.systemId] ??= { total: 0, scanned: 0 });
            sc.total++;
            if (r.sigType && r.sigType !== 'unknown') sc.scanned++;
          }
          for (const r of anoms) {
            const c = ensure(r.systemId);
            uniqPush(c.anomTypes, r.anomType);
            if (r.name) uniqPush(c.names, r.name.toLowerCase());
          }
          setSigTypesBulk(whBySystem);
          setScanBulk(scan);
          setLastScanBulk(lastScanIndex([...sigs, ...anoms]));
          setContentBulk(content);
          setWhSigsBulk(whSigs);
          setSigIndexMapId(activeMapId);
          setSigIndexRev(rev);
        })
        .catch(() => { /* non-fatal — filter/watchlist just won't see unopened content */ });
    }, delay);
    return () => { cancelled = true; clearTimeout(timer); ctrl.abort(); };
  }, [activeMapId, isShareMode, rev, setSigTypesBulk, setScanBulk, setLastScanBulk, setContentBulk, setWhSigsBulk, setSigIndexMapId, setSigIndexRev]);
}
