import { useEffect, useMemo, useRef } from 'react';
import { useAnnouncer, primeAudioOnGesture, modelVoice, LINUX_MODEL_KEY } from '../audio/announcer';
import { useUserSetting, readUserSetting } from './useUserSetting';
import { voiceMuted } from '../utils/notificationPrefs';
import { useCharacterLocation } from './useCharacterLocation';
import { useAccountLocations } from './useAccountLocations';
import { useAuth } from '../context/AuthContext';
import { useIncursions } from './useIncursions';
import { useProximityThreshold } from './useProximityAlerts';
import { useRoute } from './useRoute';
import { useKillLog } from '../store/killStore';
import { useRemoteActivity } from '../store/remoteActivityStore';
import { apiUrl } from '../api/client';
import { isDesktop } from '../desktop/bridge';

// Settings keys (English-only — see AnnouncerSection). The master switch is OFF
// by default: the announcer is opt-in (it talks, and its first use downloads the
// voice model), offered once by AnnouncerOptInModal. The per-event toggles
// default ON, so turning the master on gets every event, each one opt-out.
export const ANN = {
  enabled:    'nexum.announcer.enabled',
  asked:      'nexum.announcer.asked',
  voice:      'nexum.announcer.voice',
  connect:    'nexum.announcer.ev.connect',
  incursions: 'nexum.announcer.ev.incursions',
  lawless:    'nexum.announcer.ev.lawless',
  kills:      'nexum.announcer.ev.kills',
  newChain:   'nexum.announcer.ev.newChain',
  // Desktop app only: a new intel report within the pilot's intel range.
  intel:      'nexum.announcer.ev.intel',
  /** Intel naming a watched pilot, read out however far away it is. */
  watchedAnyRange: 'nexum.announcer.ev.watchedAnyRange',
} as const;

/**
 * Whether the announcer is on. Always, in the desktop app: there every alert
 * speaks in its voice (intel included), so there's no switch and no prompt. In
 * a browser it's opt-in, because its first use downloads the voice model.
 * Either way the voice can be muted (VOICE_ON_KEY) without turning it off.
 */
export function announcerOn(enabledSetting: boolean): boolean {
  return isDesktop() || enabledSetting;
}

/** Whether the announcer is on (sync read at speak time). */
export function announcerEnabled(): boolean {
  return announcerOn(readUserSetting<boolean>(ANN.enabled, false));
}

interface NearbyLawless { eveSystemId: number; name: string; security: number; jumps: number }

// Incursions already announced, by system. An incursion sits in place for
// days: a pilot living near one was told "Incursion 2 jumps out" every time
// they came home. The voice now says it once per incursion (the proximity
// beep still plays on each entry); it can speak again once that incursion
// has ended and another spawns there. Kept across restarts.
const SPOKEN_INCURSIONS_KEY = 'nexum.announcer.spokenIncursions';

function loadSpokenIncursions(): Set<number> {
  try {
    const raw = localStorage.getItem(SPOKEN_INCURSIONS_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((n): n is number => Number.isInteger(n)) : []);
  } catch { return new Set(); }
}

function saveSpokenIncursions(ids: Set<number>): void {
  try { localStorage.setItem(SPOKEN_INCURSIONS_KEY, JSON.stringify([...ids])); } catch { /* ignore */ }
}

function jumpWord(n: number): string {
  return n === 1 ? '1 jump' : `${n} jumps`;
}

/**
 * The voice announcer's event engine. Mounted once (App). Watches five sources
 * and speaks when the situation CHANGES — never a recap at load: kills are seeded
 * by id and alt online-state by roster, so only genuinely new events fire; the
 * incursion/lawless proximity announcements are nearest-only, fire-once-on-entry
 * (at most one utterance at startup, like the proximity beep). Everything is
 * gated on the master enable + the per-event toggle. The model itself loads
 * lazily inside speak() on the first qualifying event.
 */
export function useAnnouncerEvents(active = true): void {
  const speak = useAnnouncer((s) => s.speak);
  const [enabledSetting] = useUserSetting<boolean>(ANN.enabled, false);
  // A pop-out window (utils/popout.ts) never speaks: the main window does.
  const enabled = announcerOn(enabledSetting) && active;
  const [voice]      = useUserSetting<string>(ANN.voice, 'af_nicole');
  const [evConnect]  = useUserSetting<boolean>(ANN.connect, true);
  const [evIncur]    = useUserSetting<boolean>(ANN.incursions, true);
  const [evLawless]  = useUserSetting<boolean>(ANN.lawless, true);
  const [evKills]    = useUserSetting<boolean>(ANN.kills, true);
  const [evChain]    = useUserSetting<boolean>(ANN.newChain, true);
  const [threshold]  = useProximityThreshold();

  const location   = useCharacterLocation();
  const alts       = useAccountLocations();
  const { user }   = useAuth();
  const incursions = useIncursions();
  const killLog    = useKillLog();
  const chainAdds  = useRemoteActivity((s) => s.chainAdds);

  const currentSys = location.system?.eveSystemId ?? null;
  const inHighsec  = location.system?.systemClass === 'HS';

  // Keep the announcer's active voice in sync with the saved setting so
  // announcements use the picked voice even before the user opens the panel.
  const setAnnVoice = useAnnouncer((s) => s.setVoice);
  useEffect(() => { if (voice) setAnnVoice(voice); }, [voice, setAnnVoice]);

  // Prime the audio context + unlock autoplay on the first user gesture so the
  // first event can be heard. Cheap and idempotent.
  useEffect(() => { if (enabled) primeAudioOnGesture(); }, [enabled]);

  // Linux: only once the pilot has picked the nexum voice (see modelVoice).
  const [linuxModel] = useUserSetting<boolean>(LINUX_MODEL_KEY, false);
  // The desktop app fetches the voice straight away, in the background, so
  // the first intel report is already spoken in it rather than waiting for a
  // download. (Until then intel falls back to the computer's own voice.)
  useEffect(() => {
    if (enabled && isDesktop() && !voiceMuted() && modelVoice()) void useAnnouncer.getState().load().catch(() => {});
  }, [enabled, linuxModel]);

  // A speak wrapper that no-ops unless the announcer is enabled AND audible.
  // The volume check is deliberately here rather than inside speak(): an
  // automatic announcement nobody can hear isn't worth downloading the model
  // and running inference for, while the Preview button stays working for
  // someone deliberately testing it with the slider down.
  const say = useMemo(
    () => (text: string) => { if (enabled && !voiceMuted()) void speak(text); },
    [enabled, speak],
  );

  // ---- Incursions: nearest reachable one, fire-once-on-entry -----------------
  const incursionIds = useMemo(() => incursions.map((i) => i.systemId), [incursions]);
  const incRoutes = useRoute(currentSys, incursionIds, 'active');
  const nearestIncursion = useMemo(() => {
    let best: { systemId: number; jumps: number; name: string } | null = null;
    for (const [idStr, entry] of Object.entries(incRoutes)) {
      if (!incursionIds.includes(Number(idStr))) continue;
      if (!best || entry.jumps < best.jumps) {
        const last = entry.path[entry.path.length - 1];
        best = { systemId: Number(idStr), jumps: entry.jumps, name: last?.name ?? '' };
      }
    }
    return best;
  }, [incRoutes, incursionIds]);
  const spokenIncursions = useRef<Set<number> | null>(null);
  // Forget incursions that have ended. Only on a real list: it is empty until
  // the first fetch, and forgetting everything then would repeat them all.
  useEffect(() => {
    if (!incursionIds.length) return;
    const spoken = (spokenIncursions.current ??= loadSpokenIncursions());
    const live = new Set(incursionIds);
    let changed = false;
    for (const id of spoken) if (!live.has(id)) { spoken.delete(id); changed = true; }
    if (changed) saveSpokenIncursions(spoken);
  }, [incursionIds]);
  const incInZone = useRef(false);
  useEffect(() => {
    const inZone = !!nearestIncursion && nearestIncursion.jumps <= threshold;
    if (inZone && !incInZone.current && nearestIncursion) {
      const spoken = (spokenIncursions.current ??= loadSpokenIncursions());
      if (enabled && evIncur && !spoken.has(nearestIncursion.systemId)) {
        const { jumps, name } = nearestIncursion;
        say(jumps === 0 ? `Incursion in your system, ${name}.` : `Incursion ${jumpWord(jumps)} out, ${name}.`);
        spoken.add(nearestIncursion.systemId);
        saveSpokenIncursions(spoken);
      }
      incInZone.current = true;
    } else if (!inZone && (nearestIncursion || incursionIds.length === 0)) {
      // Out of range for certain — not just no location / a failed route
      // lookup, which would otherwise re-announce the same incursion.
      incInZone.current = false;
    }
  }, [nearestIncursion, incursionIds.length, threshold, enabled, evIncur, say]);

  // ---- Lawless: nearest lowsec/nullsec via server BFS, fire-once-on-entry ----
  // Only when the pilot is in highsec (in LS/NS you're already in lawless). The
  // endpoint routes over stargates from the current k-space system.
  const nearestLawlessRef = useRef<NearbyLawless | null>(null);
  const lawlessInZone = useRef(false);
  // The system the pilot was in before this one. Coming out of lowsec into
  // highsec makes the system you just left the nearest lawless one, and being
  // told "Lowsec one jump out" about it is telling you where you have just
  // been. Read synchronously below, before the await, because the tracker
  // effect further down updates it while the request is in flight.
  const cameFromRef = useRef<number | null>(null);
  useEffect(() => {
    if (!enabled || !evLawless || currentSys === null || !inHighsec) {
      lawlessInZone.current = false;
      nearestLawlessRef.current = null;
      return;
    }
    const cameFrom = cameFromRef.current;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(apiUrl(`/api/systems/${currentSys}/nearby-lawless?jumps=${threshold}`), {
          credentials: 'include',
        });
        if (!res.ok || cancelled) return;
        const rows = (await res.json()) as NearbyLawless[];
        if (cancelled) return;
        const nearest = rows[0] ?? null;   // endpoint orders by jumps
        nearestLawlessRef.current = nearest;
        if (nearest && !lawlessInZone.current) {
          // Still count as "in the zone" when it's the system we just left, so
          // this doesn't re-fire the moment something else recalculates — it
          // announces again only after leaving lawless range entirely, exactly
          // as an announced one would.
          if (nearest.eveSystemId !== cameFrom) {
            const kind = nearest.security > 0 ? 'Lowsec' : 'Nullsec';
            say(`${kind} ${jumpWord(nearest.jumps)} out, ${nearest.name}.`);
          }
          lawlessInZone.current = true;
        } else if (!nearest) {
          lawlessInZone.current = false;
        }
      } catch { /* network hiccup — try again on next move */ }
    })();
    return () => { cancelled = true; };
  }, [currentSys, threshold, enabled, evLawless, inHighsec, say]);

  // Declared AFTER the effect above so that, on the render where the pilot
  // moves, that effect still sees the previous system here.
  useEffect(() => { cameFromRef.current = currentSys; }, [currentSys]);

  // ---- Kills: each new kill within threshold, seeded by id (no backlog) ------
  const killSysIds = useMemo(
    () => [...new Set(killLog.map((k) => k.eveSystemId))],
    [killLog],
  );
  const killRoutes = useRoute(currentSys, killSysIds, 'all');  // 'all' → chain kills route via wormholes
  const seenKills = useRef<Set<number> | null>(null);
  useEffect(() => {
    // Seed with whatever's already on screen so enabling doesn't replay history.
    if (seenKills.current === null) {
      seenKills.current = new Set(killLog.map((k) => k.killmailId));
      return;
    }
    if (!enabled || !evKills) return;
    for (const k of killLog) {
      if (seenKills.current.has(k.killmailId)) continue;
      seenKills.current.add(k.killmailId);
      // Only kills from the live feed are news. History loaded in bulk (on
      // page load and every map switch) lands here too, after the seed above.
      if (!k.live) continue;
      const entry = killRoutes[String(k.eveSystemId)];
      if (!entry || entry.jumps > threshold) continue;
      const who = k.victimName ?? k.shipTypeName;
      say(entry.jumps === 0
        ? `Kill in your system, ${who} in ${k.systemName}.`
        : `Kill ${jumpWord(entry.jumps)} out, ${who} in ${k.systemName}.`);
    }
  }, [killLog, killRoutes, threshold, enabled, evKills, say]);

  // ---- Active (main) character connect / disconnect -------------------------
  // useAccountLocations covers only the OTHER characters (alts); the character
  // this tab is tracking lives in useCharacterLocation, so watch its online flag
  // here — otherwise logging in on your main is never announced.
  const activeName = user?.characterName ?? null;
  const prevActiveOnline = useRef<boolean | null>(null);
  useEffect(() => {
    const online = location.online;
    const was = prevActiveOnline.current;
    prevActiveOnline.current = online;
    if (was === null || was === online) return;   // seed on first run / no change
    if (!enabled || !evConnect || !activeName) return;
    say(online ? `${activeName} connected.` : `${activeName} disconnected.`);
  }, [location.online, activeName, enabled, evConnect, say]);

  // ---- Alt connect / disconnect across all your other characters ------------
  const prevOnline = useRef<Map<number, boolean> | null>(null);
  useEffect(() => {
    const cur = new Map<number, boolean>();
    for (const c of alts.byChar.values()) cur.set(c.charId, c.online);
    const prev = prevOnline.current;
    prevOnline.current = cur;
    if (prev === null) return;               // seed roster silently on first run
    if (!enabled || !evConnect) return;
    for (const c of alts.byChar.values()) {
      const was = prev.get(c.charId);
      if (was === undefined) continue;       // a newly-added character — seed, don't announce
      if (was === c.online) continue;
      say(c.online ? `${c.characterName} connected.` : `${c.characterName} disconnected.`);
    }
  }, [alts, enabled, evConnect, say]);

  // ---- New wormhole chain added by someone else (debounced) -----------------
  // chainAdds only counts REMOTE route.add events — a saved wormhole chain in
  // the Chains panel, NOT a plain map connection (see remoteActivityStore).
  // Coalesce a burst of saves into one announcement.
  const prevChainAdds = useRef<number | null>(null);
  const chainTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (prevChainAdds.current === null) { prevChainAdds.current = chainAdds; return; }
    if (chainAdds <= prevChainAdds.current) { prevChainAdds.current = chainAdds; return; }
    prevChainAdds.current = chainAdds;
    if (!enabled || !evChain) return;
    if (chainTimer.current) clearTimeout(chainTimer.current);
    chainTimer.current = setTimeout(() => {
      chainTimer.current = null;
      say('New chain added to the map.');
    }, 5000);
  }, [chainAdds, enabled, evChain, say]);
  useEffect(() => () => { if (chainTimer.current) clearTimeout(chainTimer.current); }, []);
}
