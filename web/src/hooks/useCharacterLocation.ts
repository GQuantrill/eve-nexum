import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api/client';
import { readXTab, writeXTab, xTabStorageKey } from './crossTabPoll';
import { setPilotOnline, pilotIsOffline } from './pilotActivity';
import { flushQueue } from '../store/pendingQueue';
import { setWorkerTimeout, clearWorkerTimeout, type WorkerTimeout } from '../utils/workerTimer';
import { useShareMode } from '../context/ShareModeContext';
import { useMapStore } from '../store/mapStore';
import { useAuth } from '../context/AuthContext';
import { onDesktopEvent } from '../desktop/bridge';
import { cloneSystemIds, peekClones } from './useClones';

export interface CharacterLocationSystem {
  eveSystemId: number;
  name:        string;
  systemClass: string;
  effect:      string;
  statics:     string[];
  regionName:  string | null;
  npcType:     string | null;
  /** Which way across New Eden a K-space system lies; null otherwise. */
  bearing?:    number | null;
  /** Its spot on the star map (K-space only). */
  star?:       { x: number; y: number } | null;
}

export interface CharacterShip {
  /** The ship's unique item id — a different hull, not just a different type.
   *  Null when ESI didn't supply it. See the clone-jump check in
   *  useLocationTracking. */
  itemId:   number | null;
  typeId:   number;
  typeName: string;
  shipName: string;
  /** Ship mass in kg from EVE SDE. null if the SDE row is missing. */
  mass:     number | null;
}

export interface CharacterLocation {
  online: boolean;
  system: CharacterLocationSystem | null;
  ship:   CharacterShip | null;
  /** Docked in a station or structure. A clone jump needs one at both ends,
   *  so the jump tracker uses this to tell one from a flown hop. */
  docked: boolean;
}

interface RawLocationResponse {
  online: boolean;
  system: CharacterLocationSystem | null;
  ship:   CharacterShip | null;
  docked?: boolean;
}

// ESI caches character location for ~5 s, and we poll at that rate: a quick
// in-and-back-out visit (jump in, jump straight back) lasts only a few seconds,
// and at 10 s those were often missed entirely. The server keeps each answer
// only until ESI's copy expires, so this doesn't pile a second cache on top.
// The aggregate is still well inside the per-user limit (see crossTabPoll: N
// tabs cost one). A visibility/focus catch-up (below) covers the gap the moment
// the tab is looked at.
const POLL_MS = 5_000;
// Cadence while the pilot is logged OUT of EVE. Their location cannot change,
// so the only thing this poll is still watching for is them coming back — and
// 60s is a fine latency for that, against six times the traffic. The moment the
// answer flips to online the fast cadence resumes.
const OFFLINE_POLL_MS = 60_000;
// Shorter than the interval on purpose: a request that hasn't answered within
// one poll period is not going to be useful, and letting it outlive its own tick
// is what used to wedge tracking. See the load() de-dupe below.
const POLL_TIMEOUT_MS = 4_500;
const EMPTY: CharacterLocation = { online: false, system: null, ship: null, docked: false };

// The users.id of the character THIS TAB currently acts as: the per-tab pinned
// character (routeOrigin) when set, else the tab's own session-active character.
// Kept in a module var (written by the hook, which has the auth context) so the
// shared poll can read it. Location is ALWAYS resolved by explicit id via
// /api/character/:id/location — never the session-global /api/character/location
// — so a tab's location always matches the character it displays, even when
// another tab has switched the session identity out from under it.
let currentActingId: number | null = null;
// The same character's EVE id and name, and whether its role is contributor:
// the desktop app's Local-log events name the EVE character, not users.id.
let currentActingEve: { id: number; name: string; contributor: boolean } | null = null;

let moduleCache: { charId: number | null; data: CharacterLocation; fetchedAt: number } | null = null;
let inflight: Promise<CharacterLocation> | null = null;
// The acting char id the in-flight request is for — so we only reuse it when
// it's still the character we want, not a stale one.
let inflightCharId: number | null = null;
const subscribers = new Set<() => void>();
let pollTimer: WorkerTimeout | null = null;

function notify() { subscribers.forEach((fn) => fn()); }

// Browsers throttle (or pause) timers in hidden/background tabs — and an EVE
// mapper usually sits behind the game client — so the interval can stall and the
// location go stale. Refetch immediately whenever the tab becomes visible or the
// window regains focus, so it's fresh the moment it's looked at. load() dedupes
// an in-flight request, so a double focus/visibility fire is harmless.
function catchUp(): void { if (document.visibilityState === 'visible') load(); }

// Live-adopt a location another tab (acting as the same character) publishes, so
// a tab that skipped the network updates the instant a peer fetches.
function onLocStorage(e: StorageEvent): void {
  const cid = currentActingId;
  if (cid == null || !e.newValue || e.key !== xTabStorageKey(xTabKey(cid))) return;
  try {
    const p = JSON.parse(e.newValue) as { v: CharacterLocation; at: number };
    adopt(cid, p.v, p.at);
  } catch { /* ignore malformed */ }
}

// setTimeout rather than setInterval: the gap is re-read every tick, so the
// cadence can change the moment the pilot logs in or out.
function scheduleNext(): void {
  clearWorkerTimeout(pollTimer);
  if (subscribers.size === 0) { pollTimer = null; return; }
  // Next tick is scheduled before this one runs, not after it settles — a
  // hung request must not be able to stop the poll (see load()'s timeout note).
  // A worker timer, so the poll keeps its pace in a hidden tab (workerTimer.ts).
  pollTimer = setWorkerTimeout(() => { scheduleNext(); void load(); },
                         pilotIsOffline() ? OFFLINE_POLL_MS : POLL_MS);
}

function subscribe(cb: () => void): () => void {
  subscribers.add(cb);
  if (!pollTimer) {
    scheduleNext();
    document.addEventListener('visibilitychange', catchUp);
    window.addEventListener('focus', catchUp);
    window.addEventListener('storage', onLocStorage);
  }
  return () => {
    subscribers.delete(cb);
    if (subscribers.size === 0 && pollTimer) {
      clearWorkerTimeout(pollTimer); pollTimer = null;
      document.removeEventListener('visibilitychange', catchUp);
      window.removeEventListener('focus', catchUp);
      window.removeEventListener('storage', onLocStorage);
    }
  };
}
// Stable references for useSyncExternalStore.
const noopSubscribe = (): (() => void) => () => {};
const getSnapshot = () => moduleCache?.data ?? EMPTY;
const getEmpty = () => EMPTY;
const getFetchedAt = () => moduleCache?.fetchedAt ?? null;
const getOwner = () => moduleCache?.charId ?? null;
const getNoOwner = () => null;
const getNoFetchedAt = () => null;

const xTabKey = (charId: number): string => `location:${charId}`;

// Adopt a location as current for `charId` (from our own fetch or another tab).
// `at` is when the location was actually READ — a peer's publish time when we
// adopt its value, not now. Stamping Date.now() there would report a value that
// is nearly a full interval old as brand new, both to the freshness indicator
// and to the mount-time staleness check.
function adopt(charId: number, data: CharacterLocation, at: number = Date.now()): void {
  if (currentActingId !== charId) return; // acting char changed meanwhile — ignore
  moduleCache = { charId, data, fetchedAt: at };
  notify();
}

function load(): Promise<CharacterLocation> {
  const charId = currentActingId;
  if (charId == null) return Promise.resolve(moduleCache?.data ?? EMPTY);
  if (inflight && inflightCharId === charId) return inflight;
  // If another tab acting as this same character fetched within the interval,
  // reuse it — no network call. Keyed by charId so a tab pinned to a different
  // pilot still fetches its own.
  // Only adopt a value a PEER published more recently than our own last read.
  // Without the comparison a lone tab reads back its own entry: it publishes at
  // fetch-completion (a fraction of a second INTO the interval), so at the next
  // tick that entry is a shade under POLL_MS old and still counts as fresh. The
  // tab then adopts its own value and skips the fetch, taking the real cadence
  // to 20s and doubling how long a jump goes unnoticed.
  const ownAt = moduleCache?.charId === charId ? moduleCache.fetchedAt : 0;
  const shared = readXTab(xTabKey(charId), POLL_MS);
  if (shared !== undefined && shared.at > ownAt) {
    const data = shared.v as CharacterLocation;
    adopt(charId, data, shared.at);
    return Promise.resolve(data);
  }
  inflightCharId = charId;
  // The timeout is what makes the de-dupe above safe. `fetch` never times out on
  // its own, so a socket that dies quietly -- a suspended laptop, dropped wifi, a
  // proxy holding the connection -- left this promise pending forever. Every
  // later tick, and every visibility/focus catch-up, then returned that same dead
  // promise instead of making a request, so the pilot's location silently stopped
  // updating until the page was reloaded. Worse, the eventual catch-up treated
  // the whole gap as ONE jump and drew a connection from wherever they were when
  // it stalled.
  inflight = api<RawLocationResponse>(`/api/character/${charId}/location`, { timeoutMs: POLL_TIMEOUT_MS })
    .then(r => {
      const data: CharacterLocation = { online: r.online, system: r.system, ship: r.ship ?? null, docked: r.docked ?? false };
      inflight = null;
      // A Local-log reading is newer than ESI for a few seconds after a jump:
      // ESI still answering with the system the pilot just left is stale, not
      // a jump back. Anything else from ESI (the new system, or somewhere
      // else entirely) is the truth and ends the log reading's say.
      if (logReading && logReading.charId === charId) {
        const stale = Date.now() - logReading.at < LOG_TRUST_MS
          && data.online && data.system?.eveSystemId === logReading.fromSystemId;
        if (stale) return moduleCache?.data ?? data;
        logReading = null;
      }
      // Feeds the shared signal every other poller backs off on.
      setPilotOnline(r.online);
      // The acting character may have changed while this was in flight — if so,
      // discard rather than caching/broadcasting a stale character's location.
      if (currentActingId !== charId) return data;
      writeXTab(xTabKey(charId), data); // let peer tabs skip their own fetch
      adopt(charId, data);
      // Successful round-trip — give the offline-write queue a chance to drain.
      flushQueue();
      return data;
    })
    .catch(() => {
      inflight = null;
      return moduleCache?.data ?? EMPTY;
    });
  return inflight;
}

// ── Desktop app: EVE's Local chat log ───────────────────────────────────────
// The desktop app reads the game's Local chat log, which records the new
// system the moment a pilot jumps, seconds before ESI reports it. That reading
// moves the pilot on the map at once, and ESI is asked straight away to
// confirm. It only ever changes what this browser shows and draws: the server
// keeps checking location with ESI for anything it decides (a contributor's
// adds included, so contributors wait for ESI as before). On the web none of
// this runs.
const LOG_TRUST_MS = 30_000;          // how long ESI's old answer counts as stale
const LOG_MAX_AGE_MS = 2 * 60_000;    // ignore log lines older than this
let logReading: { charId: number; fromSystemId: number | null; at: number } | null = null;
const systemByName = new Map<string, CharacterLocationSystem | null>();

export async function lookupSystem(name: string): Promise<CharacterLocationSystem | null> {
  const key = name.toLowerCase();
  if (systemByName.has(key)) return systemByName.get(key) ?? null;
  const sys = await api<CharacterLocationSystem>(`/api/systems/lookup?name=${encodeURIComponent(name)}`)
    .catch(() => null);
  systemByName.set(key, sys);
  return sys;
}

interface LocalChange { characterId: number | null; characterName: string | null; system: string; at: number }

async function onLocalChange(ev: LocalChange): Promise<void> {
  const charId = currentActingId;
  const eve = currentActingEve;
  if (charId == null || !eve || eve.contributor) return;
  const mine = ev.characterId != null ? ev.characterId === eve.id
    : ev.characterName != null && ev.characterName.toLowerCase() === eve.name.toLowerCase();
  if (!mine || Date.now() - ev.at > LOG_MAX_AGE_MS) return;
  const prev = moduleCache?.charId === charId ? moduleCache.data : null;
  if (!prev?.online) return;            // ESI hasn't placed them yet: let it
  const sys = await lookupSystem(ev.system);
  if (!sys || currentActingId !== charId) return;
  if (prev.system?.eveSystemId === sys.eveSystemId) return;
  // Waking up in a clone (pod death, clone jump) also changes Local. Those
  // are ESI's to call: the jump tracker needs its docked/ship detail to know
  // not to draw a link.
  if (cloneSystemIds(peekClones()).has(sys.eveSystemId)) { void load(); return; }
  logReading = { charId, fromSystemId: prev.system?.eveSystemId ?? null, at: Date.now() };
  adopt(charId, { ...prev, system: sys, docked: false });
  // Ask ESI now and again shortly, so the confirmation lands quickly.
  setTimeout(() => { void load(); }, 1_500);
  setTimeout(() => { void load(); }, 5_000);
}

/** The character this tab tracks (pinned, else the session's), by name. */
export function trackedCharacterName(): string | null {
  return currentActingEve?.name ?? null;
}

let desktopStarted = false;
function startDesktopLocal(): void {
  if (desktopStarted) return;
  desktopStarted = true;
  onDesktopEvent<LocalChange>('nexum://local', (ev) => { void onLocalChange(ev); });
}

/**
 * The live location of the character THIS TAB acts as (pinned character, else
 * the session-active one). A single shared poll; re-points and re-fetches
 * whenever the acting character changes.
 */
export function useCharacterLocation(): CharacterLocation {
  const { isShareMode } = useShareMode();
  const { user } = useAuth();
  const routeCharId = useMapStore((s) => s.routeOrigin?.charId ?? null);
  // Explicit acting id: a pin, else this tab's own character. Null only before
  // auth has loaded.
  const effective = routeCharId ?? user?.id ?? null;
  const enabled = !isShareMode;

  // Point the shared poll at this tab's acting character and (re)fetch whenever
  // it changes (pin toggled, or the session identity changed). Side-effect only
  // — the value comes from the store below. When the cache already holds a fresh
  // result for this character we skip the fetch; when it's a different character
  // the previous location lingers until the new one arrives (the store keeps
  // returning it), exactly as before.
  const actingChar = user?.characters.find((c) => c.id === effective);
  const actingEveId = actingChar?.characterId ?? (effective === user?.id ? user?.characterId : undefined);
  const actingName = actingChar?.characterName ?? (effective === user?.id ? user?.characterName : undefined);
  const contributor = user?.role === 'contributor';
  useEffect(() => {
    currentActingEve = actingEveId != null && actingName
      ? { id: actingEveId, name: actingName, contributor } : null;
  }, [actingEveId, actingName, contributor]);
  useEffect(() => { if (enabled) startDesktopLocal(); }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    currentActingId = effective;
    const fresh = !!moduleCache && moduleCache.charId === effective
      && Date.now() - moduleCache.fetchedAt < POLL_MS;
    if (!fresh) load();
  }, [effective, enabled]);

  return useSyncExternalStore(
    enabled ? subscribe : noopSubscribe,
    enabled ? getSnapshot : getEmpty,
    getEmpty,
  );
}

/**
 * When the location shown by {@link useCharacterLocation} was last read from
 * ESI, as an epoch ms timestamp (null before the first read). Drives the
 * toolbar's "checked X ago" indicator, which sits next to the system name and
 * must therefore age THIS poll — not the separate 30 s online-status check it
 * used to read, which made a location refreshed seconds ago look 20-30 s stale.
 */
export function useCharacterLocationCheckedAt(): number | null {
  const { isShareMode } = useShareMode();
  const enabled = !isShareMode;
  return useSyncExternalStore(
    enabled ? subscribe : noopSubscribe,
    enabled ? getFetchedAt : getNoFetchedAt,
    getNoFetchedAt,
  );
}

/**
 * Whose location {@link useCharacterLocation} is returning (users.id), or null
 * before the first read. Right after the tab switches character, the previous
 * character's location lingers until the new one arrives: anything that treats
 * a change of system as a jump must check this matches the character it
 * follows, or it links one character's system to the other's.
 */
export function useCharacterLocationOwner(): number | null {
  const { isShareMode } = useShareMode();
  const enabled = !isShareMode;
  return useSyncExternalStore(
    enabled ? subscribe : noopSubscribe,
    enabled ? getOwner : getNoOwner,
    getNoOwner,
  );
}
