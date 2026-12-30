// Settings > Map view: how the map looks and moves for you.
import { useTranslation } from 'react-i18next';
import { useMapStore } from '../../store/mapStore';
import { useUserSetting } from '../../hooks/useUserSetting';
import { useMinimapPosition, type MinimapPosition } from '../../hooks/useMinimapPosition';
import { useStaleThreshold } from '../../hooks/useStaleThreshold';
import { Select } from '../../components/ui/Select';
import { SHOW_GRID_KEY } from '../../utils/mapBackground';
import { PUSH_APART_KEY } from '../../utils/nodeCollisions';
import { ROUTE_LINKS_KEY } from '../../utils/linkRouting';
import { LINK_SIG_IDS_KEY, CONN_INFO_KEY, type ConnInfoMode } from '../../utils/linkSigIds';
import { OnOffRow, SettingToggle } from '../parts';
import { useHideTopologyTools } from '../access';

export function ShowGridSetting() {
  const { t } = useTranslation();
  const [showGrid, setShowGrid] = useUserSetting<boolean>(SHOW_GRID_KEY, true);
  return <OnOffRow label={t('mapSidebar.showGrid')} on={showGrid} onChange={setShowGrid} />;
}

/** Snap to grid, and the grid's style while it's on. */
export function SnapToGridSetting() {
  const { t } = useTranslation();
  const snapToGrid = useMapStore((s) => s.snapToGrid);
  const setSnapToGrid = useMapStore((s) => s.setSnapToGrid);
  const [snapGridStyle, setSnapGridStyle] = useUserSetting<'lines' | 'dots'>('nexum.snapGridStyle', 'lines');
  return (
    <>
      <OnOffRow label={t('mapSidebar.snapToGrid')} on={snapToGrid} onChange={setSnapToGrid} />
      {snapToGrid && (
        <div className="map-sidebar__row">
          <label className="map-sidebar__label" htmlFor="snap-grid-style">{t('mapSidebar.gridStyle')}</label>
          <Select id="snap-grid-style" value={snapGridStyle} onChange={(v) => setSnapGridStyle(v as 'lines' | 'dots')} options={[
            { value: 'lines', label: t('mapSidebar.gridStyleLines') },
            { value: 'dots', label: t('mapSidebar.gridStyleDots') },
          ]} />
        </div>
      )}
    </>
  );
}

export function PushApartSetting() {
  const { t } = useTranslation();
  const [pushApart, setPushApart] = useUserSetting<boolean>(PUSH_APART_KEY, false);
  return <OnOffRow label={t('mapSidebar.pushApart')} on={pushApart} onChange={setPushApart} />;
}

/** The minimap, and where it sits while it's on. */
export function MinimapSetting() {
  const { t } = useTranslation();
  const showMinimap = useMapStore((s) => s.showMinimap);
  const setShowMinimap = useMapStore((s) => s.setShowMinimap);
  const [minimapPosition, setMinimapPosition] = useMinimapPosition();
  return (
    <>
      <OnOffRow label={t('mapSidebar.minimap')} on={showMinimap} onChange={setShowMinimap} />
      {showMinimap && (
        <div className="map-sidebar__row">
          <label className="map-sidebar__label" htmlFor="minimap-position">{t('mapSidebar.position')}</label>
          <Select id="minimap-position" value={minimapPosition} onChange={(v) => setMinimapPosition(v as MinimapPosition)} options={[
            { value: 'bottom-right', label: t('mapSidebar.minimapPos.bottomRight') },
            { value: 'bottom-left', label: t('mapSidebar.minimapPos.bottomLeft') },
            { value: 'top-right', label: t('mapSidebar.minimapPos.topRight') },
            { value: 'top-left', label: t('mapSidebar.minimapPos.topLeft') },
          ]} />
        </div>
      )}
    </>
  );
}

export function CentreOnJumpSetting() {
  const { t } = useTranslation();
  return <SettingToggle settingKey="nexum.map.centerOnJump" label={t('mapSidebar.centerOnJump')} defaultOn={true} />;
}

export function FollowAnyJumpSetting() {
  const { t } = useTranslation();
  return <SettingToggle settingKey="nexum.map.followAnyJump" label={t('mapSidebar.followAnyJump')} hint={t('mapSidebar.followAnyJumpHint')} defaultOn={false} />;
}

export function CentreOnSelectSetting() {
  const { t } = useTranslation();
  return <SettingToggle settingKey="nexum.map.centerOnSelect" label={t('mapSidebar.centerOnSelect')} defaultOn={true} />;
}

export function InvertZoomSetting() {
  const { t } = useTranslation();
  return <SettingToggle settingKey="nexum.map.invertZoom" label={t('mapSidebar.invertZoom')} defaultOn={false} />;
}

export function RouteLinksSetting() {
  const { t } = useTranslation();
  return <SettingToggle settingKey={ROUTE_LINKS_KEY} label={t('mapSidebar.routeLinks')} defaultOn={false} />;
}

export function ConnectionStyleSetting() {
  const { t } = useTranslation();
  const edgeStyle = useMapStore((s) => s.edgeStyle);
  const setEdgeStyle = useMapStore((s) => s.setEdgeStyle);
  return (
    <>
      <div className="map-sidebar__label">{t('mapSidebar.connectionStyle')}</div>
      <div className="map-sidebar__btn-group">
        {([
          { value: 'bezier', label: t('mapSidebar.edgeStyle.bezier') },
          { value: 'straight', label: t('mapSidebar.edgeStyle.straight') },
          { value: 'smoothstep', label: t('mapSidebar.edgeStyle.smoothstep') },
        ] as const).map(({ value, label }) => (
          <button
            key={value}
            className={`map-sidebar__btn-group-item${edgeStyle === value ? ' map-sidebar__btn-group-item--active' : ''}`}
            onClick={() => setEdgeStyle(value)}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );
}

export function ConnectionThicknessSetting() {
  const { t } = useTranslation();
  const connectionThickness = useMapStore((s) => s.connectionThickness);
  const setConnectionThickness = useMapStore((s) => s.setConnectionThickness);
  return (
    <div className="map-sidebar__row">
      <label className="map-sidebar__label" htmlFor="connection-thickness">{t('mapSidebar.connectionThickness')}</label>
      <Select
        id="connection-thickness"
        value={connectionThickness}
        onChange={(v) => setConnectionThickness(v as 'thin' | 'standard' | 'thick' | 'extra')}
        options={[
          { value: 'thin', label: t('mapSidebar.thickness.thin') },
          { value: 'standard', label: t('mapSidebar.thickness.standard') },
          { value: 'thick', label: t('mapSidebar.thickness.thick') },
          { value: 'extra', label: t('mapSidebar.thickness.extra') },
        ]}
      />
    </div>
  );
}

export function ConnectionInfoSetting() {
  const { t } = useTranslation();
  const [connInfo, setConnInfo] = useUserSetting<ConnInfoMode>(CONN_INFO_KEY, 'full');
  return (
    <div className="map-sidebar__row">
      <label className="map-sidebar__label" htmlFor="connection-info">{t('mapSidebar.connInfo')}</label>
      <Select
        id="connection-info"
        value={connInfo}
        onChange={(v) => setConnInfo(v as ConnInfoMode)}
        options={[
          { value: 'full', label: t('mapSidebar.connInfoFull') },
          { value: 'folded', label: t('mapSidebar.connInfoFolded') },
        ]}
      />
    </div>
  );
}

export function LinkSigIdsSetting() {
  const { t } = useTranslation();
  return <SettingToggle settingKey={LINK_SIG_IDS_KEY} label={t('mapSidebar.linkSigIds')} />;
}

export function CompactSetting() {
  const { t } = useTranslation();
  const compactMode = useMapStore((s) => s.compactMode);
  const setCompactMode = useMapStore((s) => s.setCompactMode);
  return <OnOffRow label={t('mapSidebar.compact')} on={compactMode} onChange={setCompactMode} />;
}

export function UniformSizeSetting() {
  const { t } = useTranslation();
  const uniformSize = useMapStore((s) => s.uniformSize);
  const setUniformSize = useMapStore((s) => s.setUniformSize);
  return <OnOffRow label={t('mapSidebar.uniformSize')} on={uniformSize} onChange={setUniformSize} />;
}

export function ShowStaticsSetting() {
  const { t } = useTranslation();
  const showStatics = useMapStore((s) => s.showStatics);
  const setShowStatics = useMapStore((s) => s.setShowStatics);
  return <OnOffRow label={t('mapSidebar.showStaticWhs')} on={showStatics} onChange={setShowStatics} />;
}

export function ShowUndivedSetting() {
  const { t } = useTranslation();
  const [on, setOn] = useUserSetting<boolean>('nexum.map.showUndivedWh', true);
  return <OnOffRow label={t('mapSidebar.showUndivedWhs')} on={on} onChange={setOn} />;
}

export function RegionBordersSetting() {
  const { t } = useTranslation();
  const [on, setOn] = useUserSetting<boolean>('nexum.map.showRegionBorders', false);
  return <OnOffRow label={t('mapSidebar.showRegionBorders')} on={on} onChange={setOn} tooltip={t('mapSidebar.showRegionBordersTooltip')} />;
}

export function EasyConnectSetting() {
  const { t } = useTranslation();
  const easyConnect = useMapStore((s) => s.easyConnect);
  const setEasyConnect = useMapStore((s) => s.setEasyConnect);
  return <OnOffRow label={t('mapSidebar.easyConnect')} on={easyConnect} onChange={setEasyConnect} />;
}

/** Stale system fade: its intro and threshold. Not for read-only members of
 *  a corp map (the old section's rule). */
export function StaleFadeSetting() {
  const { t } = useTranslation();
  const [staleHours, setStaleHours] = useStaleThreshold();
  if (useHideTopologyTools()) return null;
  return (
    <>
      <div className="map-sidebar__hint">{t('mapSidebar.staleHint')}</div>
      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="stale-threshold">{t('mapSidebar.threshold')}</label>
        <Select
          id="stale-threshold"
          value={String(staleHours)}
          onChange={(v) => setStaleHours(parseInt(v, 10))}
          options={[
            { value: '1', label: t('units.hours', { count: 1 }) },
            { value: '4', label: t('units.hours', { count: 4 }) },
            { value: '12', label: t('units.hours', { count: 12 }) },
            { value: '24', label: t('units.hours', { count: 24 }) },
            { value: '48', label: t('units.hours', { count: 48 }) },
            { value: '168', label: t('units.weeks', { count: 1 }) },
            { value: '720', label: t('units.months', { count: 1 }) },
            { value: '0', label: t('mapSidebar.staleNever') },
          ]}
        />
      </div>
    </>
  );
}
