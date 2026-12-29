import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { CorpAd } from '../utils/adCycle';
import type { AdFreeInfo } from '../components/ui/AdFreeBox';

export interface AdsInfo {
  enabled: boolean;
  slotSeconds?: number;
  priceIsk?: number;
  days?: number;
  corpId?: number;
  corpName?: string | null;
  ads?: CorpAd[];
  /** The caller's account has paid to hide the adverts: no banner. */
  hidden?: boolean;
  adFree?: AdFreeInfo;
  /** How full the rotation is (at most `max` adverts at once; more wait). */
  spots?: { max: number; live: number; waiting: number; newcomerStartsAt: string | null };
}

/** Ten minutes: adverts change when a corp pays, which is rare. */
const REFRESH_MS = 10 * 60_000;

/**
 * What the banner cycles, fetched once and then every ten minutes. Null while
 * loading or when the server says no: ads are off on every corp and alliance
 * install, and on a public one that hasn't opted in.
 */
export function useAds(active: boolean): AdsInfo | null {
  const [info, setInfo] = useState<AdsInfo | null>(null);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const load = () => api<AdsInfo>('/api/ads')
      .then((d) => { if (alive) setInfo(d.enabled ? d : null); })
      .catch(() => { /* keep what we had: a blip must not flash the banner away */ });
    void load();
    const id = setInterval(load, REFRESH_MS);
    return () => { alive = false; clearInterval(id); };
  }, [active]);
  return active ? info : null;
}
