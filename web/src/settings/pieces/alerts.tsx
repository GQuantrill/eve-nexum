// Settings > Alerts & sounds, and Settings > Routes.
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../store/mapStore';
import { useUserSetting } from '../../hooks/useUserSetting';
import { useProximityThreshold } from '../../hooks/useProximityAlerts';
import { useNotificationPermission, notifyPermissionChanged } from '../../hooks/useNotificationPermission';
import { useAccountLocations } from '../../hooks/useAccountLocations';
import { ROUTE_DANGER_WEIGHT_KEY, DANGER_WEIGHT_DEFAULT, cleanDangerWeight } from '../../hooks/useRoute';
import { Select } from '../../components/ui/Select';
import { RouteAvoidList } from '../../components/ui/RouteAvoidList';
import { isDesktop } from '../../desktop/bridge';
import { INTEL_SOUNDS, DEFAULT_INTEL_SOUND, playIntelSound } from '../../desktop/intelSounds';
import { WAYPOINT_SEND_TO_KEY, type WaypointSendTo } from '../../api/waypoint';
import {
  NOTIFY, previewAlertVolume, INTEL_SOUND_NAME_KEY, SOUNDS_ON_KEY, ALERT_VOLUME_KEY, ALERT_VOLUME_DEFAULT,
  EXITS_MIN_SECURITY_KEY, EXITS_MIN_SECURITY_DEFAULT, EXITS_MIN_SECURITY_OFF, KILLS_FILTER_KEY, KILLS_FILTER_DEFAULT,
  type KillsFilter,
} from '../../utils/notificationPrefs';
import { NotifRow, SettingToggle } from '../parts';

/** How close a threat must be to alert you: intro, threshold, and what it drives. */
export function ProximityThresholdSetting() {
  const { t } = useTranslation();
  const [threshold, setThreshold] = useProximityThreshold();
  return (
    <>
      <div className="map-sidebar__hint">{t('mapSidebar.proximityHint')}</div>
      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="proximity-threshold">{t('mapSidebar.threshold')}</label>
        <Select
          id="proximity-threshold"
          value={String(threshold)}
          onChange={(v) => setThreshold(parseInt(v, 10))}
          options={[
            { value: '0', label: t('mapSidebar.proximityInSystem') },
            ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({ value: String(n), label: t('mapSidebar.proximityLe', { count: n }) })),
          ]}
        />
      </div>
      <div className="map-sidebar__hint">{t('mapSidebar.proximityNotifyHint')}</div>
    </>
  );
}

/** The intro, and the browser's permission to show notifications. */
export function NotificationPermissionSetting() {
  const { t } = useTranslation();
  const notifPermission = useNotificationPermission();
  function requestNotifPermission() {
    if (typeof Notification === 'undefined') return;
    Notification.requestPermission().finally(() => notifyPermissionChanged());
  }
  return (
    <>
      <div className="map-sidebar__hint">{t('mapSidebar.notifHint')}</div>
      <div className="map-sidebar__row">
        <label className="map-sidebar__label">{t('mapSidebar.browserNotifications')}</label>
        {notifPermission === 'granted' ? (
          <span className="map-sidebar__status map-sidebar__status--ok">{t('mapSidebar.notifEnabled')}</span>
        ) : notifPermission === 'denied' ? (
          <span className="map-sidebar__status map-sidebar__status--err" data-tooltip={t('mapSidebar.notifBlockedTooltip')}>
            {t('mapSidebar.notifBlocked')}
          </span>
        ) : (
          <button type="button" className="toolbar__toggle" onClick={requestNotifPermission}>
            {t('mapSidebar.notifEnable')}
          </button>
        )}
      </div>
      {notifPermission === 'denied' && (
        <div className="map-sidebar__hint">{t('mapSidebar.notifBlockedHint')}</div>
      )}
    </>
  );
}

/** Which events alert you, on the desktop and with a sound; and intel's sound
 *  (desktop app). */
export function NotificationGridSetting() {
  const { t } = useTranslation();
  const [intelSoundName, setIntelSoundName] = useUserSetting<string>(INTEL_SOUND_NAME_KEY, DEFAULT_INTEL_SOUND);
  return (
    <>
      <div className="notif-grid">
        <div className="notif-grid__head">
          <span />
          <span>{t('mapSidebar.notifColDesktop')}</span>
          <span>{t('mapSidebar.notifColSound')}</span>
        </div>
        <NotifRow label={t('mapSidebar.notifK162')} desktopKey={NOTIFY.k162Desktop} soundKey={NOTIFY.k162Sound} />
        <NotifRow label={t('mapSidebar.notifProximity')} desktopKey={NOTIFY.proximityDesktop} soundKey={NOTIFY.proximitySound} />
        <NotifRow label={t('mapSidebar.notifWatchlist')} desktopKey={NOTIFY.watchlistDesktop} soundKey={NOTIFY.watchlistSound} />
        <NotifRow label={t('mapSidebar.notifExits')} desktopKey={NOTIFY.exitsDesktop} soundKey={NOTIFY.exitsSound} />
        <NotifRow label={t('mapSidebar.notifKills')} desktopKey={NOTIFY.killsDesktop} soundKey={NOTIFY.killsSound} />
        <NotifRow label={t('mapSidebar.notifEol')} desktopKey={NOTIFY.eolDesktop} soundKey={NOTIFY.eolSound} />
        {/* Intel channels are read by the desktop app only. */}
        {isDesktop() && (
          <NotifRow label={t('mapSidebar.notifIntel')} desktopKey={NOTIFY.intelDesktop} soundKey={NOTIFY.intelSound} />
        )}
      </div>
      {isDesktop() && (
        <label className="map-sidebar__field">
          <span>{t('mapSidebar.notifIntelSound')}</span>
          <span className="map-sidebar__row" style={{ gap: 6 }}>
            <Select
              value={INTEL_SOUNDS.includes(intelSoundName as never) ? intelSoundName : DEFAULT_INTEL_SOUND}
              onChange={(v) => { setIntelSoundName(v); playIntelSound(v); }}
              options={INTEL_SOUNDS.map((id) => ({ value: id, label: t(`mapSidebar.intelSounds.${id}`) }))}
            />
            <button type="button" className="toolbar__toggle" onClick={() => playIntelSound(intelSoundName)}>
              {t('mapSidebar.notifIntelPreview')}
            </button>
          </span>
        </label>
      )}
    </>
  );
}

/** Which exits count for the exits alert. */
export function ExitsAlertSetting() {
  const { t } = useTranslation();
  const [exitsMinSec, setExitsMinSec] = useUserSetting<number>(EXITS_MIN_SECURITY_KEY, EXITS_MIN_SECURITY_DEFAULT);
  return (
    <>
      <label className="map-sidebar__field">
        <span>{t('mapSidebar.notifExitsMinSec')}</span>
        <Select
          value={String(exitsMinSec)}
          onChange={(v) => setExitsMinSec(Number(v))}
          options={[
            { value: String(EXITS_MIN_SECURITY_OFF), label: t('mapSidebar.notifExitsOff') },
            { value: '0.45', label: t('mapSidebar.notifExitsHiSec') },
            { value: '0.05', label: t('mapSidebar.notifExitsLowSec') },
            { value: '-1',   label: t('mapSidebar.notifExitsAny') },
          ]}
        />
      </label>
      <div className="map-sidebar__hint">{t('mapSidebar.notifExitsHint')}</div>
    </>
  );
}

/** Which kills count for the kills alert. */
export function KillsAlertSetting() {
  const { t } = useTranslation();
  const [killsFilter, setKillsFilter] = useUserSetting<KillsFilter>(KILLS_FILTER_KEY, KILLS_FILTER_DEFAULT);
  return (
    <>
      <label className="map-sidebar__field">
        <span>{t('mapSidebar.notifKillsWhich')}</span>
        <Select
          value={killsFilter}
          onChange={(v) => setKillsFilter(v as KillsFilter)}
          options={[
            { value: 'special', label: t('mapSidebar.notifKillsSpecial') },
            { value: 'billion', label: t('mapSidebar.notifKillsBillion') },
            { value: 'all',     label: t('mapSidebar.notifKillsAll') },
          ]}
        />
      </label>
      <div className="map-sidebar__hint">{t('mapSidebar.notifKillsHint')}</div>
    </>
  );
}

// Every alert sound on or off, and their volume. The voice has its own pair in
// the Announcer section. The chimes come from code rather than a file, so this
// scales their gain (and macOS has no per-app volume to fall back on).
// Releasing the slider plays a sample, since a number alone says nothing
// about how loud it is.
export function AlertSoundsSetting() {
  const { t } = useTranslation();
  const [alertVolume, setAlertVolume] = useUserSetting<number>(ALERT_VOLUME_KEY, ALERT_VOLUME_DEFAULT);
  const [soundsOn, setSoundsOn] = useUserSetting<boolean>(SOUNDS_ON_KEY, true);
  return (
    <>
      <label className="map-sidebar__row map-sidebar__toggle-row">
        <span className="map-sidebar__label">{t('mapSidebar.notifSounds')}</span>
        <input type="checkbox" className="map-sidebar__toggle-input" checked={soundsOn !== false} onChange={(e) => setSoundsOn(e.target.checked)} />
      </label>
      <label className="map-sidebar__field">
        <span>{t('mapSidebar.notifVolume', { pct: alertVolume })}</span>
        <input
          type="range" min={0} max={100} step={5}
          value={alertVolume}
          disabled={soundsOn === false}
          onChange={(e) => setAlertVolume(Number(e.target.value))}
          onMouseUp={() => previewAlertVolume()}
          onKeyUp={() => previewAlertVolume()}
          aria-label={t('mapSidebar.notifVolume', { pct: alertVolume })}
        />
      </label>
    </>
  );
}

/** Route preference (and its strictness when avoiding danger). */
export function RoutePreferenceSetting() {
  const { t } = useTranslation();
  const routeMode = useMapStore((s) => s.routeMode);
  const setRouteMode = useMapStore((s) => s.setRouteMode);
  const [dangerWeight, setDangerWeight] = useUserSetting<number>(ROUTE_DANGER_WEIGHT_KEY, DANGER_WEIGHT_DEFAULT);
  return (
    <>
      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="route-mode">{t('mapSidebar.routePreference')}</label>
        <Select
          id="route-mode"
          value={routeMode}
          onChange={(v) => setRouteMode(v as 'shortest' | 'secure' | 'safer')}
          options={[
            { value: 'shortest', label: t('mapSidebar.routeShortest') },
            { value: 'secure', label: t('mapSidebar.routeSecure') },
            { value: 'safer', label: t('mapSidebar.routeSafer') },
          ]}
        />
      </div>
      {routeMode === 'safer' && (
        <div className="map-sidebar__row" data-tooltip={t('routePlanner.strictnessHint', { count: cleanDangerWeight(dangerWeight) })}>
          <label className="map-sidebar__label" htmlFor="route-danger">{t('routePlanner.strictness')}</label>
          <div className="map-sidebar__danger">
            <input id="route-danger" type="range" min={1} max={10} step={1} value={cleanDangerWeight(dangerWeight)} onChange={(e) => setDangerWeight(Number(e.target.value))} />
            <span className="map-sidebar__danger-value">{cleanDangerWeight(dangerWeight)}</span>
          </div>
        </div>
      )}
      <p className="map-sidebar__hint">
        {t('mapSidebar.routeHint')}
        {routeMode === 'safer' && <> {t('mapSidebar.routeSaferHint')}</>}
      </p>
    </>
  );
}

/** What routes may use: Thera, Turnur, the chain, Ansiblexes; avoid EOL. */
export function RouteIncludesSetting() {
  const { t } = useTranslation();
  return (
    <>
      <SettingToggle settingKey="nexum.route.includeThera" label={t('mapSidebar.routeIncludeThera')} defaultOn={false} />
      <SettingToggle settingKey="nexum.route.includeTurnur" label={t('mapSidebar.routeIncludeTurnur')} defaultOn={false} />
      <SettingToggle settingKey="nexum.route.includeWormholes" label={t('mapSidebar.routeIncludeWormholes')} defaultOn={false} />
      <SettingToggle settingKey="nexum.route.includeAnsiblex" label={t('mapSidebar.routeIncludeAnsiblex')} defaultOn={false} />
      <SettingToggle settingKey="nexum.route.avoidEol" label={t('mapSidebar.routeAvoidEol')} defaultOn={false} />
      <p className="map-sidebar__hint">{t('mapSidebar.routeShortcutNote')}</p>
    </>
  );
}

export function RouteAvoidSetting() {
  return <RouteAvoidList />;
}

/** Where a destination goes: this character or every online one. Only with
 *  more than one character on the account. */
export function WaypointSendToSetting() {
  const { t } = useTranslation();
  const hasAlts = useAccountLocations().byChar.size > 0;
  const [waypointSendTo, setWaypointSendTo] = useUserSetting<WaypointSendTo>(WAYPOINT_SEND_TO_KEY, 'me');
  if (!hasAlts) return null;
  return (
    <>
      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="waypoint-send-to">{t('mapSidebar.waypointSendTo')}</label>
        <Select
          id="waypoint-send-to"
          value={waypointSendTo}
          onChange={(v) => setWaypointSendTo(v as WaypointSendTo)}
          options={[
            { value: 'me', label: t('mapSidebar.waypointSendToMe') },
            { value: 'allOnline', label: t('mapSidebar.waypointSendToAllOnline') },
          ]}
        />
      </div>
      <p className="map-sidebar__hint">{t('mapSidebar.waypointSendToHint')}</p>
    </>
  );
}
