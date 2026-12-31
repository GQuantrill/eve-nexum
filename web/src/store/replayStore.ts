import { create } from 'zustand';
import { api } from '../api/client';

// History replay (server/src/services/mapReplay.ts, routes/mapReplay.ts): the
// map's chain as saved after each change in the last 30 days, played back in
// its own view over the map. Read-only; the live map carries on underneath.

/** id, EVE id, name, alias, class, x, y, home */
export type ReplaySystem = [string, number | null, string, string | null, string, number, number, boolean];
/** from, to, kind, mass, life, size, hole type, broken */
export type ReplayLink = [string, string, string, string | null, string | null, string | null, string | null, boolean];
export interface ReplayFrame { at: string; s: ReplaySystem[]; c: ReplayLink[] }
export interface ReplayFrameInfo { id: string; at: string; systems: number; connections: number }

/** Frames kept in memory at once. */
const MAX_CACHED = 300;
/** Frames one request asks for (the server's REPLAY_BATCH). */
const REPLAY_BATCH = 20;
/** Frame id -> the batch request bringing it. */
const inflight = new Map<string, Promise<void>>();

export const REPLAY_SPEEDS = [1, 2, 4, 8] as const;
/** How long one frame shows at 1x. */
export const REPLAY_STEP_MS = 1200;

interface State {
  mapId: string | null;
  frames: ReplayFrameInfo[] | null;
  index: number;
  cache: Record<string, ReplayFrame>;
  playing: boolean;
  speed: number;
  error: boolean;
  open: (mapId: string) => Promise<void>;
  close: () => void;
  seek: (index: number) => void;
  setPlaying: (p: boolean) => void;
  setSpeed: (s: number) => void;
  /** The frame at this index, fetched once (frames never change). */
  frame: (index: number) => Promise<ReplayFrame | null>;
}

export const useReplayStore = create<State>()((set, get) => ({
  mapId: null,
  frames: null,
  index: 0,
  cache: {},
  playing: false,
  speed: 1,
  error: false,

  open: async (mapId) => {
    set({ mapId, frames: null, index: 0, cache: {}, playing: false, error: false });
    try {
      const { frames } = await api<{ frames: ReplayFrameInfo[] }>(`/api/maps/${mapId}/replay`);
      if (get().mapId !== mapId) return;
      // Opens at the start, ready to play forward.
      set({ frames, index: 0 });
    } catch {
      if (get().mapId === mapId) set({ error: true, frames: [] });
    }
  },
  close: () => set({ mapId: null, frames: null, cache: {}, playing: false }),
  seek: (index) => {
    const n = get().frames?.length ?? 0;
    set({ index: Math.max(0, Math.min(n - 1, index)) });
  },
  setPlaying: (playing) => {
    const { frames, index } = get();
    // Play from the end starts again from the start.
    if (playing && frames && index >= frames.length - 1) set({ index: 0 });
    set({ playing });
  },
  setSpeed: (speed) => set({ speed }),

  frame: async (index) => {
    const { mapId, frames, cache } = get();
    const info = frames?.[index];
    if (!mapId || !frames || !info) return null;
    if (cache[info.id]) return cache[info.id];
    // One request for this frame, the one before (for what changed) and the
    // next ones playing will want: a batch, not a request per frame.
    let pending = inflight.get(info.id);
    if (!pending) {
      const want = frames.slice(Math.max(0, index - 1), index - 1 + REPLAY_BATCH)
        .map((f) => f.id).filter((id) => !cache[id] && !inflight.has(id));
      pending = api<{ frames: Record<string, ReplayFrame> }>(`/api/maps/${mapId}/replay/${want.join(',')}`)
        .then(({ frames: got }) => {
          if (get().mapId !== mapId) return;
          set((s) => {
            const next = { ...s.cache, ...got };
            // A long play-through would keep every frame; the oldest fetched go first.
            const keys = Object.keys(next);
            for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CACHED))) delete next[k];
            return { cache: next };
          });
        })
        .catch(() => { /* shown as still loading; the next step asks again */ })
        .finally(() => { for (const id of want) inflight.delete(id); });
      for (const id of want) inflight.set(id, pending);
    }
    await pending;
    return get().cache[info.id] ?? null;
  },
}));
