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
  /** Extra words the search finds it by (English; the shown text is searched too). */
  keywords?: string[];
  Component: ComponentType;
}

export const SETTINGS: SettingEntry[] = [
  // Map view
  { id: 'showGrid', scope: 'me', category: 'mapView', Component: V.ShowGridSetting },
  { id: 'snapToGrid', scope: 'me', category: 'mapView', Component: V.SnapToGridSetting },
  { id: 'minimap', scope: 'me', category: 'mapView', Component: V.MinimapSetting },
  { id: 'centreOnJump', scope: 'me', category: 'mapView', keywords: ['center', 'follow'], Component: V.CentreOnJumpSetting },
  { id: 'followAnyJump', scope: 'me', category: 'mapView', Component: V.FollowAnyJumpSetting },
  { id: 'centreOnSelect', scope: 'me', category: 'mapView', keywords: ['center'], Component: V.CentreOnSelectSetting },
  { id: 'connStyle', scope: 'me', category: 'mapView', keywords: ['link', 'line', 'curve'], Component: V.ConnectionStyleSetting },
  { id: 'connThickness', scope: 'me', category: 'mapView', keywords: ['link', 'line', 'width'], Component: V.ConnectionThicknessSetting },
  { id: 'connInfo', scope: 'me', category: 'mapView', keywords: ['link', 'label'], Component: V.ConnectionInfoSetting },
  { id: 'showStatics', scope: 'me', category: 'mapView', Component: V.ShowStaticsSetting },
  { id: 'compact', scope: 'me', category: 'mapView', keywords: ['small', 'node'], Component: V.CompactSetting },
  { id: 'pushApart', scope: 'me', category: 'mapView', more: true, keywords: ['overlap'], Component: V.PushApartSetting },
  { id: 'invertZoom', scope: 'me', category: 'mapView', more: true, keywords: ['scroll', 'wheel'], Component: V.InvertZoomSetting },
  { id: 'routeLinks', scope: 'me', category: 'mapView', more: true, keywords: ['overlap', 'link', 'cross'], Component: V.RouteLinksSetting },
  { id: 'linkSigIds', scope: 'me', category: 'mapView', more: true, keywords: ['signature'], Component: V.LinkSigIdsSetting },
  { id: 'showUndived', scope: 'me', category: 'mapView', more: true, Component: V.ShowUndivedSetting },
  { id: 'regionBorders', scope: 'me', category: 'mapView', more: true, Component: V.RegionBordersSetting },
  { id: 'uniformSize', scope: 'me', category: 'mapView', more: true, Component: V.UniformSizeSetting },
  { id: 'easyConnect', scope: 'me', category: 'mapView', more: true, keywords: ['drag', 'link'], Component: V.EasyConnectSetting },
  { id: 'staleFade', scope: 'me', category: 'mapView', more: true, keywords: ['old', 'grey', 'gray'], Component: V.StaleFadeSetting },

  // New systems & tracking
  { id: 'placementNote', scope: 'me', category: 'newSystems', Component: N.PlacementOverriddenNote },
  { id: 'placementDirection', scope: 'me', category: 'newSystems', keywords: ['position', 'layout'], Component: N.PlacementDirectionSetting },
  { id: 'placementPattern', scope: 'me', category: 'newSystems', keywords: ['flower', 'layout'], Component: N.PlacementPatternSetting },
  { id: 'placeByStars', scope: 'me', category: 'newSystems', keywords: ['geo', 'bearing', 'star map'], Component: N.PlaceByStarsSetting },
  { id: 'skipKspace', scope: 'me', category: 'newSystems', keywords: ['tracking', 'highsec', 'lowsec', 'nullsec'], Component: N.SkipKspaceSetting },
  { id: 'hidePresence', scope: 'me', category: 'newSystems', keywords: ['invisible', 'location'], Component: N.HidePresenceSetting },
  { id: 'crossMapSync', scope: 'me', category: 'newSystems', more: true, Component: N.CrossMapSyncSetting },

  // Appearance
  { id: 'fontSize', scope: 'me', category: 'appearance', keywords: ['zoom', 'text', 'size'], Component: A.FontSizeSetting },
  { id: 'density', scope: 'me', category: 'appearance', keywords: ['spacing'], Component: A.DensitySetting },
  { id: 'theme', scope: 'me', category: 'appearance', keywords: ['colour', 'color', 'skin'], Component: ThemePicker },
  { id: 'showMapThemes', scope: 'me', category: 'appearance', keywords: ['colour', 'color'], Component: A.ShowMapThemesSetting },
  { id: 'seasonal', scope: 'me', category: 'appearance', keywords: ['christmas', 'halloween', 'snow'], Component: A.SeasonalSetting },
  { id: 'colourVision', scope: 'me', category: 'appearance', keywords: ['colour blind', 'color blind', 'accessibility'], Component: A.ColourVisionSetting },
  { id: 'homeMarker', scope: 'me', category: 'appearance', more: true, Component: A.HomeMarkerSetting },
  { id: 'hereMarker', scope: 'me', category: 'appearance', more: true, keywords: ['you are here'], Component: A.HereMarkerSetting },
  { id: 'mapColours', scope: 'me', category: 'appearance', more: true, keywords: ['background', 'grid'], Component: A.MapColoursSetting },
  { id: 'background', scope: 'me', category: 'appearance', more: true, keywords: ['picture', 'image', 'wallpaper'], Component: A.BackgroundSetting },
  { id: 'appearanceCode', scope: 'me', category: 'appearance', more: true, keywords: ['share', 'copy', 'paste'], Component: AppearanceCode },

  // System panel
  { id: 'panelLayout', scope: 'me', category: 'systemPanel', keywords: ['beside', 'below', 'dock'], Component: P.PanelLayoutSetting },
  { id: 'panelColumns', scope: 'me', category: 'systemPanel', Component: P.PanelColumnsSetting },
  { id: 'customIntel', scope: 'me', category: 'systemPanel', more: true, keywords: ['tags', 'intel'], Component: CustomIntelBlock },

  // Signatures & bookmarks (yours)
  { id: 'whBookmark', scope: 'me', category: 'sigBookmarks', keywords: ['format', 'name'], Component: P.WormholeBookmarkSetting },
  { id: 'k162Bookmark', scope: 'me', category: 'sigBookmarks', Component: P.K162BookmarkSetting },
  { id: 'siteBookmark', scope: 'me', category: 'sigBookmarks', keywords: ['relic', 'data', 'gas'], Component: P.SiteBookmarkSetting },
  { id: 'copyOnJump', scope: 'me', category: 'sigBookmarks', keywords: ['clipboard'], Component: P.CopyBookmarkOnJumpSetting },
  { id: 'flagPresets', scope: 'me', category: 'sigBookmarks', more: true, keywords: ['flags', 'link'], Component: FlagPresetsBlock },

  // Alerts & sounds
  { id: 'notifPermission', scope: 'me', category: 'alerts', keywords: ['browser', 'desktop'], Component: L.NotificationPermissionSetting },
  { id: 'notifGrid', scope: 'me', category: 'alerts', keywords: ['sound', 'k162', 'hostile', 'eol'], Component: L.NotificationGridSetting },
  { id: 'alertSounds', scope: 'me', category: 'alerts', keywords: ['volume', 'mute'], Component: L.AlertSoundsSetting },
  { id: 'proximity', scope: 'me', category: 'alerts', keywords: ['hostile', 'jumps', 'distance'], Component: L.ProximityThresholdSetting },
  { id: 'announcer', scope: 'me', category: 'alerts', keywords: ['voice', 'speak', 'tts'], Component: AnnouncerSection },
  { id: 'exitsAlert', scope: 'me', category: 'alerts', more: true, keywords: ['highsec'], Component: L.ExitsAlertSetting },
  { id: 'killsAlert', scope: 'me', category: 'alerts', more: true, Component: L.KillsAlertSetting },

  // Routes
  { id: 'routePreference', scope: 'me', category: 'routes', keywords: ['safer', 'shortest', 'secure'], Component: L.RoutePreferenceSetting },
  { id: 'routeIncludes', scope: 'me', category: 'routes', keywords: ['thera', 'turnur', 'ansiblex', 'eol'], Component: L.RouteIncludesSetting },
  { id: 'routeAvoid', scope: 'me', category: 'routes', more: true, Component: L.RouteAvoidSetting },
  { id: 'waypointSendTo', scope: 'me', category: 'routes', more: true, keywords: ['destination', 'alts'], Component: L.WaypointSendToSetting },

  // Confirmations, shortcuts
  { id: 'confirmations', scope: 'me', category: 'confirmations', keywords: ["don't show again"], Component: P.ConfirmationsSetting },
  { id: 'shortcuts', scope: 'me', category: 'shortcuts', keywords: ['keyboard', 'keys'], Component: P.ShortcutsList },
  { id: 'settingsTransfer', scope: 'me', category: 'yourSettings', keywords: ['export', 'import', 'backup'], Component: SettingsTransfer },

  // This map (for everyone on it)
  { id: 'mapColours', scope: 'map', category: 'lookLayout', keywords: ['theme'], Component: M.MapColoursPolicy },
  { id: 'mapLayout', scope: 'map', category: 'lookLayout', keywords: ['placement'], Component: M.MapLayoutPolicy },
  { id: 'mapBookmarks', scope: 'map', category: 'mapBookmarks', keywords: ['format', 'chain', 'L+1'], Component: M.MapBookmarksPolicy },
  { id: 'sigAge', scope: 'map', category: 'mapBookmarks', keywords: ['old', 'remove'], Component: M.SigAgePolicy },
  { id: 'gateExpiry', scope: 'map', category: 'links', keywords: ['stargate'], Component: M.GateExpiryPolicy },
  { id: 'collapsedHoles', scope: 'map', category: 'links', keywords: ['expired', 'remove'], Component: M.CollapsedHolesPolicy },
  { id: 'skipKspacePolicy', scope: 'map', category: 'policy', Component: M.SkipKspacePolicy },
  { id: 'crossMapSyncPolicy', scope: 'map', category: 'policy', Component: M.CrossMapSyncPolicy },
  { id: 'liveBroadcast', scope: 'map', category: 'sharing', keywords: ['link', 'public', 'watch'], Component: M.SharePolicy },
  { id: 'shareGrants', scope: 'map', category: 'sharing', keywords: ['pilot', 'corp', 'alliance'], Component: M.ShareGrantsPolicy },
  { id: 'importExport', scope: 'map', category: 'data', keywords: ['json', 'png', 'wanderer', 'pathfinder', 'tripwire'], Component: T.ImportExportTool },
  { id: 'merge', scope: 'map', category: 'data', Component: MergeSection },
  { id: 'audit', scope: 'map', category: 'data', keywords: ['history', 'log'], Component: M.AuditPolicy },
];

export const ME_CATEGORIES: MeCategory[] = [
  'mapView', 'newSystems', 'appearance', 'systemPanel', 'sigBookmarks', 'alerts', 'routes', 'confirmations', 'shortcuts',
  'yourSettings',
];
export const MAP_CATEGORIES: MapCategory[] = ['lookLayout', 'mapBookmarks', 'links', 'policy', 'sharing', 'data'];

export function settingsIn(scope: SettingScope, category: string): SettingEntry[] {
  return SETTINGS.filter((s) => s.scope === scope && s.category === category);
}
