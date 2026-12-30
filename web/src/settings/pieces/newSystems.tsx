// Settings > New systems & tracking: where new systems go, and what your
// flying adds to the map and shows to others.
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../store/mapStore';
import { useUserSetting } from '../../hooks/useUserSetting';
import { Select } from '../../components/ui/Select';
import {
  normalizePlacement, normalizePlacementPattern, PLACEMENT_PATTERN_KEY, PLACE_BY_STARS_KEY,
} from '../../hooks/useLocationTracking';
import { OnOffRow, SettingToggle } from '../parts';

/** A note when the open map sets its own layout, which wins over yours. */
export function PlacementOverriddenNote() {
  const { t } = useTranslation();
  const mapLayoutPattern = useMapStore((s) => s.map.placementPattern || null);
  const mapLayoutDirection = useMapStore((s) => s.map.placementDirection ?? 'east');
  if (!mapLayoutPattern) return null;
  return (
    <div className="map-sidebar__hint">
      {t('mapSidebar.placementOverridden', {
        layout: `${t(`mapSidebar.placementPatternOptions.${mapLayoutPattern}`)}, ${t(`mapSidebar.placementOptions.${mapLayoutDirection}`)}`,
      })}
    </div>
  );
}

export function PlacementDirectionSetting() {
  const { t } = useTranslation();
  const [placement, setPlacement] = useUserSetting<string>('nexum.map.placement', 'east');
  return (
    <div className="map-sidebar__row">
      <label className="map-sidebar__label" htmlFor="placement-dir">{t('mapSidebar.placement')}</label>
      <Select id="placement-dir" value={normalizePlacement(placement)} onChange={(v) => setPlacement(v)} options={[
        { value: 'east', label: t('mapSidebar.placementOptions.east') },
        { value: 'south', label: t('mapSidebar.placementOptions.south') },
        { value: 'west', label: t('mapSidebar.placementOptions.west') },
        { value: 'north', label: t('mapSidebar.placementOptions.north') },
      ]} />
    </div>
  );
}

export function PlacementPatternSetting() {
  const { t } = useTranslation();
  const [placementPattern, setPlacementPattern] = useUserSetting<string>(PLACEMENT_PATTERN_KEY, 'clockwise');
  return (
    <>
      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="placement-pattern">{t('mapSidebar.placementPattern')}</label>
        <Select id="placement-pattern" value={normalizePlacementPattern(placementPattern)} onChange={(v) => setPlacementPattern(v)} options={[
          { value: 'clockwise', label: t('mapSidebar.placementPatternOptions.clockwise') },
          { value: 'flower', label: t('mapSidebar.placementPatternOptions.flower') },
        ]} />
      </div>
      {normalizePlacementPattern(placementPattern) === 'flower' && (
        <div className="map-sidebar__hint">{t('mapSidebar.placementPatternFlowerHint')}</div>
      )}
    </>
  );
}

export function PlaceByStarsSetting() {
  const { t } = useTranslation();
  const [placeByStars, setPlaceByStars] = useUserSetting<boolean>(PLACE_BY_STARS_KEY, true);
  return (
    <>
      <OnOffRow label={t('mapSidebar.placeByStars')} on={placeByStars !== false} onChange={setPlaceByStars} />
      <div className="map-sidebar__hint">{t('mapSidebar.placeByStarsHint')}</div>
    </>
  );
}

/** Your own "don't track K-space". On a corp or alliance map the map's
 *  policy (MapPolicy skipKspace) applies instead, so this shows only on
 *  personal maps. */
export function SkipKspaceSetting() {
  const { t } = useTranslation();
  const isOrgMap = useMapStore((s) => !!s.map.isCorpMap || !!s.map.isAllianceMap);
  if (isOrgMap) return null;
  return (
    <>
      <SettingToggle settingKey="nexum.tracking.skipKspace" label={t('mapSidebar.skipKspace')} defaultOn={false} />
      <div className="map-sidebar__hint">{t('mapSidebar.skipKspaceHint')}</div>
    </>
  );
}

// Separate from "track jumps": that one decides whether the map GROWS as you
// fly, this one decides whether other people looking at the map can see where
// you are. Someone who turns tracking off to stop cluttering a map hasn't
// asked to disappear from their corp, so the two stay independent. Your own
// you-are-here dot is unaffected.
export function HidePresenceSetting() {
  const { t } = useTranslation();
  return (
    <>
      <SettingToggle settingKey="nexum.presence.hidden" label={t('mapSidebar.hidePresence')} defaultOn={false} />
      <div className="map-sidebar__hint">{t('mapSidebar.hidePresenceHint')}</div>
    </>
  );
}

/** Sync system data across your own maps. On a corp or alliance map the
 *  map's policy (MapPolicy crossMapSync) applies instead. */
export function CrossMapSyncSetting() {
  const { t } = useTranslation();
  const isOrgMap = useMapStore((s) => !!s.map.isCorpMap || !!s.map.isAllianceMap);
  if (isOrgMap) return null;
  return (
    <>
      <SettingToggle settingKey="nexum.crossMapSync" label={t('mapSidebar.crossMapSync')} defaultOn={false} />
      <p className="map-sidebar__help">{t('mapSidebar.crossMapSyncHelp')}</p>
    </>
  );
}
