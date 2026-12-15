import { useState, useEffect, useRef } from 'react';
import { rememberStar } from '../utils/starPositions';
import { api } from '../api/client';
import { CLASS_LABELS } from '../data/wormholes';
import type { SystemClass } from '../types';

export interface SystemSearchResult {
  id: number;
  name: string;
  security: number;
  systemClass: string;
  regionName?: string | null;
  /** Special-region NPC type, e.g. 'Triglavian' for Pochven. Used to exclude
   *  Pochven (LS/NS by security but not jump-capable) from jump-point pickers. */
  npcType?: string | null;
}

const K_SPACE_CLASSES = new Set(['HS', 'LS', 'NS']);

/** Secondary label shown next to a system in the search dropdowns. Wormhole /
 *  J-space systems show their class (C3, C5, Thera…) — the J-space region code
 *  ("C-R00012") means nothing to a hunter — while k-space systems keep their
 *  region name. */
export function systemResultLabel(r: SystemSearchResult): string {
  const cls = r.systemClass;
  if (K_SPACE_CLASSES.has(cls)) return r.regionName ?? CLASS_LABELS[cls as SystemClass] ?? cls;
  return CLASS_LABELS[cls as SystemClass] ?? cls;
}

export interface SystemDetail extends SystemSearchResult {
  effect: string;
  statics: string[];
  regionName?: string;
  npcType?: string;
  /** Which way across New Eden a K-space system lies; null otherwise. */
  bearing?: number | null;
  /** Its spot on the star map (K-space only). */
  star?: { x: number; y: number } | null;
}

export async function fetchSystemDetail(id: number): Promise<SystemDetail> {
  const d = await api<SystemDetail>(`/api/systems/${id}`);
  rememberStar(id, d.star);
  return d;
}

export function useEsiSearch(query: string, debounceMs = 300) {
  const [results, setResults] = useState<SystemSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (query.length < 2) {
      // Deliberate: clears results when the query stops qualifying.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setResults([]);
      return;
    }

    const timer = setTimeout(async () => {
      abortRef.current?.abort();
      abortRef.current = new AbortController();

      setLoading(true);
      setError(null);

      try {
        const data = await api<SystemSearchResult[]>(
          `/api/systems/search?q=${encodeURIComponent(query)}`,
          { signal: abortRef.current.signal },
        );
        setResults(data);
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setError('Search failed');
      } finally {
        setLoading(false);
      }
    }, debounceMs);

    return () => clearTimeout(timer);
  }, [query, debounceMs]);

  return { results, loading, error };
}
