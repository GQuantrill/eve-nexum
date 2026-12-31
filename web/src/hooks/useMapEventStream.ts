import { useEffect, useRef } from 'react';
import { followPilotJump } from '../utils/followJumps';
import { useMapNotesStore } from '../store/mapNotesStore';
import { useMapStore, type RemoteEvent } from '../store/mapStore';
import { usePresenceStore, type PresenceViewer } from '../store/presenceStore';
import { useKillStore, type KillRow } from '../store/killStore';
import { refreshCurrentKills } from './useCurrentHourKills';
import { useJumpLogStore, type JumpRow } from '../store/jumpLogStore';
import { useRemoteActivity } from '../store/remoteActivityStore';
import { apiUrl } from '../api/client';
import { CLIENT_ID } from '../api/clientId';
import { alertKill, alertConnectionEol } from '../utils/mapAlerts';
import { onSettingsChanged, onPrefsChanged, resyncSettings } from '../utils/settingsSync';
import { useAuth } from '../context/AuthContext';
import { noteRemoteMove } from '../utils/redrawMap';
import { checkForUpdateAfterReconnect } from '../utils/updateCheck';

// Subscribes to the active map's live-edit SSE stream and applies incoming
// edits from other clients to the store. One stream at a time — it follows
// activeMapId. EventSource reconnects automatically; on a *re*connect we
// re-fetch the map to catch anything missed while disconnected. See
// realtime_sync_feature.md.
export function useMapEventStream(): void {
  const activeMapId = useMapStore((s) => s.activeMapId);
  const openedOnce = useRef(false);
  // Read through a ref so a new refresh identity doesn't reopen the stream.
  const { refresh } = useAuth();
  const refreshAuth = useRef(refresh);
  useEffect(() => { refreshAuth.current = refresh; }, [refresh]);

  useEffect(() => {
    if (!activeMapId) return;
    openedOnce.current = false;
    usePresenceStore.getState().reset(); // clear last map's roster; snapshot repopulates
    useKillStore.getState().reset();     // clear last map's kill flags
    useJumpLogStore.getState().reset();  // clear last map's connection jump logs
    useRemoteActivity.getState().reset(); // clear last map's remote-edit counters

    const es = new EventSource(apiUrl(`/api/maps/${activeMapId}/events`), { withCredentials: true });

    es.addEventListener('open', () => {
      // First 'open' is the initial connect — the map was just loaded, so no
      // resync needed. Any later 'open' is a reconnect → resync.
      if (openedOnce.current) {
        // After a server restart every viewer reconnects at once: spread the
        // reloads over up to 3s instead of all fetching the whole map together.
        const id = useMapStore.getState().activeMapId;
        if (id) {
          setTimeout(() => {
            const st = useMapStore.getState();
            if (st.activeMapId === id) void st.switchMap(id);
          }, Math.random() * 3_000);
        }
        checkForUpdateAfterReconnect();
      }
      openedOnce.current = true;
    });

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data) as { type: string; actor?: string | null } & Record<string, unknown>;
        const presence = usePresenceStore.getState();
        // Presence events are ephemeral UI state — route to the presence store,
        // not mapStore. (snapshot/leave carry no actor; only update is echoed.)
        switch (data.type) {
          case 'presence.snapshot':
            presence.snapshot((data.viewers as PresenceViewer[] | undefined) ?? []);
            return;
          case 'presence.update':
            if (data.actor !== CLIENT_ID) {
              const v = data as unknown as PresenceViewer;
              const was = presence.viewers[v.characterId]?.eveSystemId;
              presence.upsert(v);
              // Known before and somewhere else now: a jump (not a pilot
              // just opening the map).
              if (was !== undefined) followPilotJump(was, v.eveSystemId);
            }
            return;
          case 'presence.leave':
            presence.remove(data.characterId as number);
            return;
          case 'kill.recent': {
            // Ephemeral, non-map state — route the whole decorated KillRow to the
            // kill store (flags the node + feeds the log), not mapStore.
            const kill: KillRow = {
              killmailId:          data.killmailId as number,
              atMs:                data.atMs as number,
              eveSystemId:         data.eveSystemId as number,
              systemName:          data.systemName as string,
              regionName:          (data.regionName as string | null) ?? null,
              shipTypeId:          data.shipTypeId as number,
              shipTypeName:        data.shipTypeName as string,
              totalValue:          data.totalValue as number,
              victimCharacterId:   (data.victimCharacterId as number | null) ?? null,
              victimName:          (data.victimName as string | null) ?? null,
              victimCorporationId: (data.victimCorporationId as number | null) ?? null,
              victimCorpName:      (data.victimCorpName as string | null) ?? null,
              npc:                 !!data.npc,
              special:             Array.isArray(data.special) ? (data.special as string[]) : [],
              finalBlow:           (data.finalBlow as KillRow['finalBlow']) ?? null,
            };
            useKillStore.getState().recordKill(kill);
            // Live kills only: the REST backfill seeds the log without coming
            // through here, so history never raises a notification.
            alertKill(kill);
            // Also nudge the kills heatmap to refetch (debounced), so it reflects
            // this kill within ~a second instead of on the 5-min poll.
            refreshCurrentKills();
            return;
          }
          case 'jump.logged':
            // Ephemeral connection intel — append to the jump-log store. Handled
            // before the echo check so the pilot who logged it also sees their own
            // crossing (no optimistic add on the poster). Never touches mass.
            useJumpLogStore.getState().recordJump(data.jump as JumpRow);
            return;
          case 'jump.updated':
            useJumpLogStore.getState().updateJump(data.jump as JumpRow);
            return;
          case 'jump.cleared':
            useJumpLogStore.getState().clearConnection(data.connectionId as string);
            return;
          // Settings changed on another tab, device or linked character. Not
          // map events: addressed to this character, riding this stream.
          case 'settings.changed':
            if (data.actor !== CLIENT_ID) onSettingsChanged((data.entries as Record<string, unknown>) ?? {});
            return;
          case 'prefs.changed':
            if (data.actor !== CLIENT_ID) onPrefsChanged((data.prefs as Record<string, unknown>) ?? {});
            return;
          case 'settings.resync':
            // Sharing was just turned on, so this tab's settings may all have
            // changed, the tab that turned it on included.
            void resyncSettings().then(() => refreshAuth.current()).catch(() => {});
            return;
        }

        if (data.actor === CLIENT_ID) return; // our own echo — already applied
        // Map notes and drawings have their own store (store/mapNotesStore.ts).
        if (data.type === 'note.upsert' || data.type === 'note.remove') {
          useMapNotesStore.getState().applyRemote(data as Parameters<ReturnType<typeof useMapNotesStore.getState>['applyRemote']>[0]);
          return;
        }
        // Someone else just marked a hole end of life. Notification only — the
        // state change itself arrives as the usual connection.update.
        if (data.type === 'connection.eol') {
          alertConnectionEol(data.id as string, data.timeStatus as string);
          return;
        }
        // Another viewer saved a wormhole chain — count it for the voice
        // announcer's "new chain" event (only remote adds reach here, never our
        // own saves, and NOT plain map connections — only saved chains).
        if (data.type === 'route.add') useRemoteActivity.getState().noteChainAdd();
        if (data.type === 'system.update' && (data.updates as { position?: unknown } | undefined)?.position) noteRemoteMove();
        useMapStore.getState().applyRemote(data as unknown as RemoteEvent);
      } catch { /* ignore malformed frame */ }
    };

    return () => es.close();
  }, [activeMapId]);
}
