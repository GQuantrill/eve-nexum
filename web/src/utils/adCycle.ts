/** One corp advert, as GET /api/ads lists it. */
/** website: where a click goes ('' for none: the corp on EveWho). */
export interface CorpAd { corpId: number; name: string; ticker: string; tagline: string; website?: string }

/** A slot in the banner: a corp's advert, or "how to advertise here". */
export type AdSlot = { kind: 'ad'; ad: CorpAd } | { kind: 'howto' };

/**
 * The banner's running order: two adverts, then "how to advertise", and so on,
 * always ending on "how to" so the wrap back to the start never puts three
 * adverts in a row. With no adverts it is just "how to".
 *
 *   []        -> [H]
 *   [a]       -> [a, H]
 *   [a, b, c] -> [a, b, H, c, H]
 */
export function buildCycle(ads: CorpAd[]): AdSlot[] {
  const out: AdSlot[] = [];
  ads.forEach((ad, i) => {
    out.push({ kind: 'ad', ad });
    if (i % 2 === 1) out.push({ kind: 'howto' });
  });
  if (out.length === 0 || out[out.length - 1].kind !== 'howto') out.push({ kind: 'howto' });
  return out;
}

/**
 * Which slot shows at `nowMs`. Driven by the clock rather than a timer started
 * when the page opened, so every pilot sees the same corp in the same minute
 * and each advertiser gets the same share of the time.
 */
export function slotIndexAt(nowMs: number, slotSeconds: number, length: number): number {
  if (length <= 0) return 0;
  const slot = Math.floor(nowMs / (slotSeconds * 1000));
  return ((slot % length) + length) % length;
}

/** Milliseconds until the next slot starts. */
export function msToNextSlot(nowMs: number, slotSeconds: number): number {
  const ms = slotSeconds * 1000;
  return ms - (nowMs % ms);
}

/** Whole millions or billions, short: 500m, 1.5b. */
export function iskShort(n: number): string {
  if (n >= 1e9) return `${+(n / 1e9).toFixed(2)}b`;
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}m`;
  return String(n);
}
