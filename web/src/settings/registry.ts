// Every setting, once (ui-streamline-design.md). The new layout's Settings and
// Map settings windows are drawn from this list; the classic sidebar and
// Settings dialog place the same pieces by hand. A piece decides for itself
// whether it shows (personal vs corp map, who may edit), so a list can just
// render them in order.
//
// scope 'me': your own, synced to your account. scope 'map': the open map's,
// for everyone on it; read-only (with why) for those who can't change it.
// more: tucked under "More settings" in its category.
import type { ComponentType } from 'react';
import type { ParseKeys } from 'i18next';
import * as V from './pieces/mapView';
import * as N from './pieces/newSystems';
import * as A from './pieces/appearance';
import * as P from './pieces/panels';
import * as L from './pieces/alerts';
import * as M from './pieces/map';
import * as T from './pieces/tools';
import { MergeSection } from './pieces/mapShared';
import { ThemePicker } from '../components/ui/ThemePicker';
import { AppearanceCode } from '../components/ui/AppearanceCode';
import { CustomIntelBlock } from '../components/ui/CustomIntelBlock';
import { FlagPresetsBlock } from '../components/ui/FlagPresetsBlock';
import { AnnouncerSection } from '../components/ui/AnnouncerSection';
import { SettingsTransfer } from '../components/ui/SettingsTransfer';

export type SettingScope = 'me' | 'map';

export type MeCategory =
  | 'mapView' | 'newSystems' | 'appearance' | 'systemPanel' | 'sigBookmarks'
  | 'alerts' | 'routes' | 'confirmations' | 'shortcuts' | 'yourSettings';
export type MapCategory = 'lookLayout' | 'mapBookmarks' | 'links' | 'policy' | 'sharing' | 'data';

export interface SettingEntry {
  id: string;
  scope: SettingScope;
  category: MeCategory | MapCategory;
  more?: boolean;
  /** Translation key of its name, for Cmd/Ctrl+K. None: not offered there. */
  label?: ParseKeys;
  /** Extra words the search finds it by (English; the shown text is searched too). */
  keywords?: string[];
  Component: ComponentType;
}

export const SETTINGS: SettingEntry[] = [
  // Map view
  { id: 'showGrid', scope: 'me', label: 'mapSidebar.showGrid', category: 'mapView', Component: V.ShowGridSetting },
  { id: 'snapToGrid', scope: 'me', label: 'mapSidebar.snapToGrid', category: 'mapView', Component: V.SnapToGridSetting },
  { id: 'minimap', scope: 'me', label: 'mapSidebar.minimap', category: 'mapView', Component: V.MinimapSetting },
  { id: 'centreOnJump', scope: 'me', label: 'mapSidebar.centerOnJump', category: 'mapView', keywords: ['center', 'follow'], Component: V.CentreOnJumpSetting },
  { id: 'followAnyJump', scope: 'me', label: 'mapSidebar.followAnyJump', category: 'mapView', Component: V.FollowAnyJumpSetting },
  { id: 'centreOnSelect', scope: 'me', label: 'mapSidebar.centerOnSelect', category: 'mapView', keywords: ['center'], Component: V.CentreOnSelectSetting },
  { id: 'connStyle', scope: 'me', label: 'mapSidebar.connectionStyle', category: 'mapView', keywords: ['link', 'line', 'curve'], Component: V.ConnectionStyleSetting },
  { id: 'connThickness', scope: 'me', label: 'mapSidebar.connectionThickness', category: 'mapView', keywords: ['link', 'line', 'width'], Component: V.ConnectionThicknessSetting },
  { id: 'connInfo', scope: 'me', label: 'mapSidebar.connInfo', category: 'mapView', keywords: ['link', 'label'], Component: V.ConnectionInfoSetting },
  { id: 'showStatics', scope: 'me', label: 'mapSidebar.showStaticWhs', category: 'mapView', Component: V.ShowStaticsSetting },
  { id: 'compact', scope: 'me', label: 'mapSidebar.compact', category: 'mapView', keywords: ['small', 'node'], Component: V.CompactSetting },
  { id: 'pushApart', scope: 'me', label: 'mapSidebar.pushApart', category: 'mapView', more: true, keywords: ['overlap'], Component: V.PushApartSetting },
  { id: 'invertZoom', scope: 'me', label: 'mapSidebar.invertZoom', category: 'mapView', more: true, keywords: ['scroll', 'wheel'], Component: V.InvertZoomSetting },
  { id: 'routeLinks', scope: 'me', label: 'mapSidebar.routeLinks', category: 'mapView', more: true, keywords: ['overlap', 'link', 'cross'], Component: V.RouteLinksSetting },
  { id: 'linkSigIds', scope: 'me', label: 'mapSidebar.linkSigIds', category: 'mapView', more: true, keywords: ['signature'], Component: V.LinkSigIdsSetting },
  { id: 'showUndived', scope: 'me', label: 'mapSidebar.showUndivedWhs', category: 'mapView', more: true, Component: V.ShowUndivedSetting },
  { id: 'regionBorders', scope: 'me', label: 'mapSidebar.showRegionBorders', category: 'mapView', more: true, Component: V.RegionBordersSetting },
  { id: 'uniformSize', scope: 'me', label: 'mapSidebar.uniformSize', category: 'mapView', more: true, Component: V.UniformSizeSetting },
  { id: 'easyConnect', scope: 'me', label: 'mapSidebar.easyConnect', category: 'mapView', more: true, keywords: ['drag', 'link'], Component: V.EasyConnectSetting },
  { id: 'staleFade', scope: 'me', label: 'mapSidebar.sections.staleFade', category: 'mapView', more: true, keywords: ['old', 'grey', 'gray'], Component: V.StaleFadeSetting },

  // New systems & tracking
  { id: 'placementNote', scope: 'me', category: 'newSystems', Component: N.PlacementOverriddenNote },
  { id: 'placementDirection', scope: 'me', label: 'mapSidebar.placement', category: 'newSystems', keywords: ['position', 'layout'], Component: N.PlacementDirectionSetting },
  { id: 'placementPattern', scope: 'me', label: 'mapSidebar.placementPattern', category: 'newSystems', keywords: ['flower', 'layout'], Component: N.PlacementPatternSetting },
  { id: 'placeByStars', scope: 'me', label: 'mapSidebar.placeByStars', category: 'newSystems', keywords: ['geo', 'bearing', 'star map'], Component: N.PlaceByStarsSetting },
  { id: 'skipKspace', scope: 'me', label: 'mapSidebar.skipKspace', category: 'newSystems', keywords: ['tracking', 'highsec', 'lowsec', 'nullsec'], Component: N.SkipKspaceSetting },
  { id: 'hidePresence', scope: 'me', label: 'mapSidebar.hidePresence', category: 'newSystems', keywords: ['invisible', 'location'], Component: N.HidePresenceSetting },
  { id: 'crossMapSync', scope: 'me', label: 'mapSidebar.crossMapSync', category: 'newSystems', more: true, Component: N.CrossMapSyncSetting },

  // Appearance
  { id: 'fontSize', scope: 'me', label: 'mapSidebar.fontSize', category: 'appearance', keywords: ['zoom', 'text', 'size'], Component: A.FontSizeSetting },
  { id: 'density', scope: 'me', label: 'mapSidebar.density', category: 'appearance', keywords: ['spacing'], Component: A.DensitySetting },
  { id: 'theme', scope: 'me', label: 'mapSidebar.theme', category: 'appearance', keywords: ['colour', 'color', 'skin'], Component: ThemePicker },
  { id: 'showMapThemes', scope: 'me', label: 'mapSidebar.mapTheme.toggle', category: 'appearance', keywords: ['colour', 'color'], Component: A.ShowMapThemesSetting },
  { id: 'seasonal', scope: 'me', label: 'mapSidebar.seasonal', category: 'appearance', keywords: ['christmas', 'halloween', 'snow'], Component: A.SeasonalSetting },
  { id: 'colourVision', scope: 'me', label: 'mapSidebar.colorVision', category: 'appearance', keywords: ['colour blind', 'color blind', 'accessibility'], Component: A.ColourVisionSetting },
  { id: 'homeMarker', scope: 'me', label: 'mapSidebar.homeColor', category: 'appearance', more: true, Component: A.HomeMarkerSetting },
  { id: 'hereMarker', scope: 'me', label: 'mapSidebar.hereColor', category: 'appearance', more: true, keywords: ['you are here'], Component: A.HereMarkerSetting },
  { id: 'mapColours', scope: 'me', label: 'mapSidebar.mapBgColor', category: 'appearance', more: true, keywords: ['background', 'grid'], Component: A.MapColoursSetting },
  { id: 'background', scope: 'me', label: 'mapSidebar.bgImage', category: 'appearance', more: true, keywords: ['picture', 'image', 'wallpaper'], Component: A.BackgroundSetting },
  { id: 'appearanceCode', scope: 'me', label: 'appearanceCode.title', category: 'appearance', more: true, keywords: ['share', 'copy', 'paste'], Component: AppearanceCode },

  // System panel
  { id: 'panelLayout', scope: 'me', label: 'mapSidebar.panelLayout', category: 'systemPanel', keywords: ['beside', 'below', 'dock'], Component: P.PanelLayoutSetting },
  { id: 'panelColumns', scope: 'me', label: 'mapSidebar.panelColumns', category: 'systemPanel', Component: P.PanelColumnsSetting },
  { id: 'mergeAnomalies', scope: 'me', label: 'mapSidebar.mergeAnomalies', category: 'systemPanel', keywords: ['signatures', 'anomalies', 'combine', 'one panel'], Component: P.MergeAnomaliesSetting },
  { id: 'customIntel', scope: 'me', label: 'customIntel.title', category: 'systemPanel', more: true, keywords: ['tags', 'intel'], Component: CustomIntelBlock },

  // Signatures & bookmarks (yours)
  { id: 'whBookmark', scope: 'me', label: 'mapSidebar.sigBookmark', category: 'sigBookmarks', keywords: ['format', 'name'], Component: P.WormholeBookmarkSetting },
  { id: 'k162Bookmark', scope: 'me', label: 'mapSidebar.k162Bookmark', category: 'sigBookmarks', Component: P.K162BookmarkSetting },
  { id: 'siteBookmark', scope: 'me', label: 'mapSidebar.siteBookmark', category: 'sigBookmarks', keywords: ['relic', 'data', 'gas'], Component: P.SiteBookmarkSetting },
  { id: 'copyOnJump', scope: 'me', label: 'mapSidebar.copyBookmarkOnJump', category: 'sigBookmarks', keywords: ['clipboard'], Component: P.CopyBookmarkOnJumpSetting },
  { id: 'flagPresets', scope: 'me', label: 'flagPresets.title', category: 'sigBookmarks', more: true, keywords: ['flags', 'link'], Component: FlagPresetsBlock },

  // Alerts & sounds
  { id: 'notifPermission', scope: 'me', label: 'mapSidebar.browserNotifications', category: 'alerts', keywords: ['browser', 'desktop'], Component: L.NotificationPermissionSetting },
  { id: 'notifGrid', scope: 'me', label: 'mapSidebar.sections.notifications', category: 'alerts', keywords: ['sound', 'k162', 'hostile', 'eol'], Component: L.NotificationGridSetting },
  { id: 'alertSounds', scope: 'me', label: 'mapSidebar.notifSounds', category: 'alerts', keywords: ['volume', 'mute'], Component: L.AlertSoundsSetting },
  { id: 'proximity', scope: 'me', label: 'mapSidebar.sections.proximityAlerts', category: 'alerts', keywords: ['hostile', 'jumps', 'distance'], Component: L.ProximityThresholdSetting },
  { id: 'announcer', scope: 'me', label: 'mapSidebar.sections.announcer', category: 'alerts', keywords: ['voice', 'speak', 'tts'], Component: AnnouncerSection },
  { id: 'exitsAlert', scope: 'me', label: 'mapSidebar.notifExitsMinSec', category: 'alerts', more: true, keywords: ['highsec'], Component: L.ExitsAlertSetting },
  { id: 'killsAlert', scope: 'me', label: 'mapSidebar.notifKillsWhich', category: 'alerts', more: true, Component: L.KillsAlertSetting },

  // Routes
  { id: 'routePreference', scope: 'me', label: 'mapSidebar.routePreference', category: 'routes', keywords: ['safer', 'shortest', 'secure'], Component: L.RoutePreferenceSetting },
  { id: 'routeIncludes', scope: 'me', label: 'mapSidebar.sections.route', category: 'routes', keywords: ['thera', 'turnur', 'ansiblex', 'eol'], Component: L.RouteIncludesSetting },
  { id: 'routeAvoid', scope: 'me', label: 'mapSidebar.routeAvoid', category: 'routes', more: true, Component: L.RouteAvoidSetting },
  { id: 'waypointSendTo', scope: 'me', label: 'mapSidebar.waypointSendTo', category: 'routes', more: true, keywords: ['destination', 'alts'], Component: L.WaypointSendToSetting },

  // Confirmations, shortcuts
  { id: 'confirmations', scope: 'me', label: 'mapSidebar.confirmations', category: 'confirmations', keywords: ["don't show again"], Component: P.ConfirmationsSetting },
  { id: 'shortcuts', scope: 'me', label: 'mapSidebar.sections.shortcuts', category: 'shortcuts', keywords: ['keyboard', 'keys'], Component: P.ShortcutsList },
  { id: 'settingsTransfer', scope: 'me', label: 'settingsTransfer.export', category: 'yourSettings', keywords: ['export', 'import', 'backup'], Component: SettingsTransfer },

  // This map (for everyone on it)
  { id: 'mapColours', scope: 'map', label: 'mapSidebar.mapTheme.label', category: 'lookLayout', keywords: ['theme'], Component: M.MapColoursPolicy },
  { id: 'mapLayout', scope: 'map', label: 'mapSidebar.mapLayout', category: 'lookLayout', keywords: ['placement'], Component: M.MapLayoutPolicy },
  { id: 'mapBookmarks', scope: 'map', label: 'mapSidebar.mapBookmark', category: 'mapBookmarks', keywords: ['format', 'chain', 'L+1'], Component: M.MapBookmarksPolicy },
  { id: 'sigAge', scope: 'map', label: 'mapSidebar.sigMaxAge.label', category: 'mapBookmarks', keywords: ['old', 'remove'], Component: M.SigAgePolicy },
  { id: 'gateExpiry', scope: 'map', label: 'mapSidebar.gateExpiry.label', category: 'links', keywords: ['stargate'], Component: M.GateExpiryPolicy },
  { id: 'collapsedHoles', scope: 'map', label: 'mapSidebar.lazyRemoveWh', category: 'links', keywords: ['expired', 'remove'], Component: M.CollapsedHolesPolicy },
  { id: 'skipKspacePolicy', scope: 'map', label: 'mapSidebar.corpSkipKspace', category: 'policy', Component: M.SkipKspacePolicy },
  { id: 'crossMapSyncPolicy', scope: 'map', label: 'mapSidebar.crossMapSyncOrg', category: 'policy', Component: M.CrossMapSyncPolicy },
  { id: 'liveBroadcast', scope: 'map', label: 'mapSidebar.sections.liveSharing', category: 'sharing', keywords: ['link', 'public', 'watch'], Component: M.SharePolicy },
  { id: 'shareGrants', scope: 'map', label: 'mapSidebar.sections.shareMap', category: 'sharing', keywords: ['pilot', 'corp', 'alliance'], Component: M.ShareGrantsPolicy },
  { id: 'importExport', scope: 'map', label: 'mapSidebar.sections.importExport', category: 'data', keywords: ['json', 'png', 'wanderer', 'pathfinder', 'tripwire'], Component: T.ImportExportTool },
  { id: 'merge', scope: 'map', label: 'mapSidebar.sections.mergeMaps', category: 'data', Component: MergeSection },
  { id: 'audit', scope: 'map', label: 'mapSidebar.sections.auditLog', category: 'data', keywords: ['history', 'log'], Component: M.AuditPolicy },
];

export const ME_CATEGORIES: MeCategory[] = [
  'mapView', 'newSystems', 'appearance', 'systemPanel', 'sigBookmarks', 'alerts', 'routes', 'confirmations', 'shortcuts',
  'yourSettings',
];
export const MAP_CATEGORIES: MapCategory[] = ['lookLayout', 'mapBookmarks', 'links', 'policy', 'sharing', 'data'];

export function settingsIn(scope: SettingScope, category: string): SettingEntry[] {
  return SETTINGS.filter((s) => s.scope === scope && s.category === category);
}
