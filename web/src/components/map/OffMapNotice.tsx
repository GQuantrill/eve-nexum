import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { useOffMapReason } from '../../hooks/useOffMapReason';
import { applyJump } from '../../hooks/useLocationTracking';
import { useMapStore } from '../../store/mapStore';
import { MapPinIcon, XIcon } from '../../icons';

// Shown on the map when the system you're in isn't on it: says why (the map
// skips K-space, tracking is off, read-only, locked) and, where you may, adds
// it. Without this the "you are here" box and the signature panel just
// vanished and nexum looked broken.
//
// When another map you can see already has the system, it names it and offers
// "Switch Maps" (to the first, by name, when there are several).
interface OtherMap { id: string; name: string }

export function OffMapNotice() {
  const { t } = useTranslation();
  const off = useOffMapReason();
  const mapId = useMapStore((s) => s.map.id);
  // Closed stays closed on this map for this reason (until reload), so a pilot
  // flying twenty gates of nullsec isn't asked again at every one. Another map,
  // or a different reason, shows it again.
  const [closed, setClosed] = useState<string[]>([]);
  const key = off ? `${mapId}:${off.reason}` : '';
  const eveId = off?.system.eveSystemId ?? null;

  // Your other maps that have this system, looked up once per system and map.
  const [others, setOthers] = useState<{ for: string; maps: OtherMap[] }>({ for: '', maps: [] });
  const lookup = eveId && mapId ? `${mapId}:${eveId}` : '';
  useEffect(() => {
    if (!lookup || !eveId) return;
    let cancelled = false;
    api<{ maps: OtherMap[] }>(`/api/maps/with-system/${eveId}`)
      .then((r) => {
        if (cancelled) return;
        const maps = Array.isArray(r.maps) ? r.maps.filter((m) => m.id !== mapId) : [];
        setOthers({ for: lookup, maps });
      })
      .catch(() => { if (!cancelled) setOthers({ for: lookup, maps: [] }); });
    return () => { cancelled = true; };
  }, [lookup, eveId, mapId]);

  if (!off || closed.includes(key)) return null;
  const otherMaps = others.for === lookup ? others.maps.slice(0, 3) : [];

  const switchTo = async (id: string) => {
    const store = useMapStore.getState();
    try { await store.switchMap(id); } catch { return; }
    const sys = useMapStore.getState().map.systems.find((s) => s.eveSystemId === off.system.eveSystemId);
    if (!sys || useMapStore.getState().activeMapId !== id) return;
    const { setCurrentSystem, selectSystem } = useMapStore.getState();
    setCurrentSystem(sys.id);
    selectSystem(sys.id, { fromJump: true });
  };

  const add = () => {
    const s = off.system;
    const id = applyJump({
      eveSystemId: s.eveSystemId, name: s.name, systemClass: s.systemClass, effect: s.effect,
      statics: s.statics, regionName: s.regionName ?? null, npcType: s.npcType ?? null,
    }, null, true);
    if (!id) return;
    const { setCurrentSystem, selectSystem } = useMapStore.getState();
    setCurrentSystem(id);
    selectSystem(id, { fromJump: true });
  };

  return (
    <div className="off-map" role="status">
      <MapPinIcon size={13} weight="fill" className="off-map__icon" />
      <div className="off-map__text">
        <strong>{t('offMap.title', { system: off.system.name })}</strong>
        <span>{t(`offMap.${off.reason}`)}</span>
        {otherMaps.length > 0 && (
          <span>{t('offMap.onOther', { maps: otherMaps.map((m) => m.name).join(', ') })}</span>
        )}
      </div>
      {otherMaps.length > 0 && (
        <button
          type="button"
          className="off-map__switch"
          data-tooltip={t('offMap.switchTo', { map: otherMaps[0].name })}
          onClick={() => { void switchTo(otherMaps[0].id); }}
        >
          {t('offMap.switch')}
        </button>
      )}
      {off.canAdd && (
        <button type="button" className="off-map__add" onClick={add}>{t('offMap.add')}</button>
      )}
      <button
        type="button"
        className="off-map__close"
        aria-label={t('offMap.hide')}
        data-tooltip={t('offMap.hide')}
        onClick={() => setClosed((c) => [...c, key])}
      >
        <XIcon size={12} />
      </button>
    </div>
  );
}
