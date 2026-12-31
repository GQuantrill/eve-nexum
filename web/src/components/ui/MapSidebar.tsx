import { createContext, lazy, Suspense, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { startTour } from '../../utils/tour';
import { useMapSidebarWidth } from '../../hooks/useMapSidebarWidth';
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useMapStore } from "../../store/mapStore";
import { applySettingsFilter } from "../../utils/settingsFilter";
import { useUserSetting } from "../../hooks/useUserSetting";
import { CaretLeftIcon, CaretRightIcon, DiscordLogoIcon, GearIcon } from "../../icons";
import { DISCORD_INVITE_URL } from "../../data/links";
import { JumpRangePane } from "./JumpRangePane";
import { AnnouncerSection } from "./AnnouncerSection";
import { MapSharesSection } from "./MapSharesSection";
import { MapAuditModal } from "./MapAuditModal";
import { ChainTodoList, DyingNextList, RecentChangesList, OnMapList, LegendList, NotesList } from "./SidebarLists";
import { CustomIntelBlock } from "./CustomIntelBlock";
import { FlagPresetsBlock } from "./FlagPresetsBlock";
// Loaded when opened: it pulls in the markdown renderer.
const PatchNotesModal = lazy(() => import("./PatchNotesModal").then((m) => ({ default: m.PatchNotesModal })));
import { ContentFilterBlock } from "./ContentFilterBlock";
import { useEscapeClose } from '../../hooks/useEscapeClose';
import { ThemePicker } from './ThemePicker';
import { AppearanceCode } from './AppearanceCode';
import { SettingsTransfer } from './SettingsTransfer';
import { useMapAccess } from '../../settings/access';
import { useUiLayout } from '../../settings/layout';
import { SettingsWindow, MapSettingsWindow, LayoutSwitch } from '../../settings/SettingsWindows';
import {
  ShowGridSetting, SnapToGridSetting, PushApartSetting, MinimapSetting, CentreOnJumpSetting, FollowAnyJumpSetting,
  CentreOnSelectSetting, InvertZoomSetting, RouteLinksSetting, ConnectionStyleSetting, ConnectionThicknessSetting,
  ConnectionInfoSetting, LinkSigIdsSetting, CompactSetting, UniformSizeSetting, ShowStaticsSetting, ShowUndivedSetting,
  RegionBordersSetting, EasyConnectSetting, StaleFadeSetting,
} from '../../settings/pieces/mapView';
import {
  PlacementOverriddenNote, PlacementDirectionSetting, PlacementPatternSetting, PlaceByStarsSetting,
  SkipKspaceSetting, HidePresenceSetting, CrossMapSyncSetting,
} from '../../settings/pieces/newSystems';
import {
  FontSizeSetting, DensitySetting, ShowMapThemesSetting, SeasonalSetting, ColourVisionSetting, HomeMarkerSetting,
  HereMarkerSetting, MapColoursSetting, BackgroundSetting,
} from '../../settings/pieces/appearance';
import {
  PanelLayoutSetting, PanelColumnsSetting, WormholeBookmarkSetting, K162BookmarkSetting, CopyBookmarkOnJumpSetting,
  SiteBookmarkSetting, ConfirmationsSetting, ShortcutsList,
} from '../../settings/pieces/panels';
import {
  ProximityThresholdSetting, NotificationPermissionSetting, NotificationGridSetting, ExitsAlertSetting,
  KillsAlertSetting, AlertSoundsSetting, RoutePreferenceSetting, RouteIncludesSetting, RouteAvoidSetting,
  WaypointSendToSetting,
} from '../../settings/pieces/alerts';
import {
  MapColoursPolicy, GateExpiryPolicy, SigAgePolicy, MapLayoutPolicy, CrossMapSyncPolicy, SkipKspacePolicy,
  CollapsedHolesPolicy, MapBookmarksPolicy,
} from '../../settings/pieces/map';
import { ShareSection, MergeSection } from '../../settings/pieces/mapShared';
import { TidyTools, ImportExportTool, ActivityTool, FleetTool } from '../../settings/pieces/tools';

// Accordion-style section. State is *not* owned here — MapSidebar tracks
// a single "which section is open" key, and each section receives its
// isOpen + onToggle from above. Clicking a closed section opens it (and
// implicitly closes the previously open one); clicking the open section
// closes it back to nothing-open.
// The sidebar's search (utils/settingsFilter.ts): while there is a query every
// section opens, so what matches can show, except titleOnly ones (live lists,
// not settings), which are found by their title alone and stay shut.
const SidebarSearchContext = createContext("");

function CollapsibleSection({
  title,
  isOpen: isOpenAsSet,
  onToggle,
  children,
  titleOnly = false,
}: {
  title: string;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
  titleOnly?: boolean;
}) {
  const searching = useContext(SidebarSearchContext).trim() !== "";
  const isOpen = searching ? !titleOnly : isOpenAsSet;
  return (
    <div
      className={`map-sidebar__section${isOpen ? "" : " map-sidebar__section--collapsed"}`}
      data-filter-group
    >
      <button
        type="button"
        className="map-sidebar__section-header"
        onClick={onToggle}
        aria-expanded={isOpen}
      >
        <span className="map-sidebar__section-title" data-filter-title>{title}</span>
        <span
          className={`map-sidebar__caret${isOpen ? " map-sidebar__caret--open" : ""}`}
        >
          ▾
        </span>
      </button>
      {isOpen && <div className="map-sidebar__section-body" data-filter-body>{children}</div>}
    </div>
  );
}

// Accordion identity for each section. Stored as the value of the single
// shared "which section is open" setting; null means everything collapsed.
type SectionId =
  | "mapOptions"
  | "wormholeBookmarks"
  | "bookmarks"
  | "mapControls"
  | "systemOptions"
  | "contentFilter"
  | "connections"
  | "tracking"
  | "route"
  | "jumpRange"
  | "proximityAlerts"
  | "notifications"
  | "announcer"
  | "activity"
  | "fleet"
  | "share"
  | "shareGrants"
  | "auditLog"
  | "mergeMaps"
  | "staleFade"
  | "export"
  | "shortcuts"
  | "tidy"
  | "todo"
  | "dying"
  | "recent"
  | "onMap"
  | "legend"
  | "notes"
  | null;

// The shared bookmark section: only rendered for users who can edit it (so
// non-editors don't get an empty collapsible).
function MapBookmarkSection({ sectionProps }: { sectionProps: { isOpen: boolean; onToggle: () => void } }) {
  const { t } = useTranslation();
  if (!useMapAccess().canEditMapSettings) return null;
  return (
    <CollapsibleSection title={t("mapSidebar.sections.bookmarks")} {...sectionProps}>
      <MapBookmarksPolicy />
    </CollapsibleSection>
  );
}

export function MapSidebar() {
  const { t } = useTranslation();
  // Single source of truth for which section is expanded. Defaults to
  // Map Options so first-load users see something useful immediately.
  const [openSection, setOpenSection] = useUserSetting<SectionId>(
    "nexum.mapSidebar.openSection",
    "mapControls",
  );
  const sectionProps = (id: SectionId) => ({
    isOpen: openSection === id,
    onToggle: () => setOpenSection((cur) => (cur === id ? null : id)),
  });
  // Preferences live in a Settings dialog (gear button) rather than crowding
  // the sidebar; the sidebar keeps only the live mapping tools.
  // Open state lives in the store: the button that opens this now sits in the
  // toolbar, with the rest of the pilot's controls.
  const settingsOpen = useMapStore((s) => s.mapSettingsOpen);
  const setSettingsOpen = useMapStore((s) => s.setMapSettingsOpen);
  const mapConfigOpen = useMapStore((s) => s.mapConfigOpen);
  const setMapConfigOpen = useMapStore((s) => s.setMapConfigOpen);
  const openSettingsAt = useMapStore((s) => s.openSettingsAt);
  const [uiLayout] = useUiLayout();
  const [settingsTab, setSettingsTab] = useState<"display" | "appearance" | "signatures" | "confirmations" | "shortcuts">("display");
  // Search in Settings (utils/settingsFilter.ts): while there is a query every
  // tab shows at once, and what doesn't match is hidden. Runs after every
  // render so a row that appears later (a sub-option switched on) is filtered too.
  const [settingsQuery, setSettingsQuery] = useState("");
  const settingsBodyRef = useRef<HTMLDivElement>(null);
  const settingsSearching = settingsQuery.trim() !== "";
  useLayoutEffect(() => {
    const body = settingsBodyRef.current;
    if (!body) return;
    // Nothing left: the "no match" line shows (CSS, data-filter-empty).
    if (applySettingsFilter(body, settingsQuery) === 0) body.setAttribute("data-filter-empty", "");
    else body.removeAttribute("data-filter-empty");
  });
  const closeSettings = () => { setSettingsQuery(""); setSettingsOpen(false); };
  // The same search over the sidebar's own sections.
  const [sidebarQuery, setSidebarQuery] = useState("");
  const sidebarRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = sidebarRef.current;
    if (!root) return;
    // Nothing typed and nothing hidden: leave the sidebar be.
    if (!sidebarQuery.trim() && !root.querySelector("[data-filter-hidden]")) { root.removeAttribute("data-filter-empty"); return; }
    if (applySettingsFilter(root, sidebarQuery) === 0) root.setAttribute("data-filter-empty", "");
    else root.removeAttribute("data-filter-empty");
  });
  const [patchNotesOpen, setPatchNotesOpen] = useState(false);
  // Drag the left edge to widen it (useMapSidebarWidth): per device.
  const [sidebarWidth, startSidebarResize, resetSidebarWidth] = useMapSidebarWidth();
  const { canShare, hideTopologyTools } = useMapAccess();
  // The audit log answers to the same people as sharing (requireMapAdmin on
  // the server): the owner, or the corp/alliance admins of an org map.
  const auditMapId = useMapStore((s) => s.map.id);
  const auditMapName = useMapStore((s) => s.map.name);
  const [auditOpen, setAuditOpen] = useState(false);
  const mapOptionsOpen = useMapStore((s) => s.mapOptionsOpen);
  const setMapOptionsOpen = useMapStore((s) => s.setMapOptionsOpen);
  // Settings registers last, so with both open Escape closes the dialog first.
  useEscapeClose(() => setMapOptionsOpen(false), mapOptionsOpen);
  useEscapeClose(closeSettings, settingsOpen && uiLayout === "classic");

  return (
    <div className={`map-sidebar${mapOptionsOpen ? " map-sidebar--open" : ""}`} style={{ width: sidebarWidth }}>
      {mapOptionsOpen && (
        <div className="sidebar__resize-handle sidebar__resize-handle--right" role="separator" aria-orientation="vertical"
          onPointerDown={startSidebarResize} onDoubleClick={resetSidebarWidth} />
      )}
      <button
        className="map-sidebar__tab"
        onClick={() => setMapOptionsOpen(!mapOptionsOpen)}
        title={mapOptionsOpen ? t("mapSidebar.closeOptions") : t("mapSidebar.openOptions")}
      >
        {mapOptionsOpen ? (
          <CaretRightIcon size={14} weight="bold" />
        ) : (
          <CaretLeftIcon size={14} weight="bold" />
        )}
      </button>

      <SidebarSearchContext.Provider value={sidebarQuery}>
      <div className="map-sidebar__content">
        <div className="map-sidebar__brand">
          <div className="map-sidebar__brand-top">
            <img src="/screen.png" alt="" className="map-sidebar__brand-logo" />
            <div className="map-sidebar__brand-text">
              <div className="map-sidebar__brand-name">Eve Nexum</div>
              <div className="map-sidebar__brand-by">
                {t("mapSidebar.poweredBy")}{" "}
                <a href="https://evewho.com/character/1841929906" target="_blank" rel="noopener noreferrer">Addelee</a>
              </div>
            </div>
          </div>
          <div className="map-sidebar__brand-version">
            <span>{t("mapSidebar.version")}: {__APP_VERSION__}</span>
            <button type="button" className="map-sidebar__patchnotes-btn" onClick={() => setPatchNotesOpen(true)}>
              {t("mapSidebar.showPatchNotes")}
            </button>
          </div>
        </div>

        <a
          className="map-sidebar__settings-btn map-sidebar__discord-btn"
          href={DISCORD_INVITE_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          <DiscordLogoIcon size={14} weight="fill" color="#5865F2" />
          {t("actions.joinDiscord")}
        </a>

        <div className="map-sidebar__search">
          <input type="search" className="map-sidebar__select map-sidebar__select--full" value={sidebarQuery}
            onChange={(e) => setSidebarQuery(e.target.value)} placeholder={t("mapSidebar.sidebarSearch")}
            aria-label={t("mapSidebar.sidebarSearch")} spellCheck={false}
            onKeyDown={(e) => { if (e.key === "Escape" && sidebarQuery) { e.stopPropagation(); setSidebarQuery(""); } }} />
        </div>
        <div className="map-sidebar__sections" ref={sidebarRef}>
        <p className="map-sidebar__help map-sidebar__nomatch">{t("mapSidebar.settingsNoMatch")}</p>

        {uiLayout === "new" ? (
          <>
            {/* New layout: the sidebar keeps the map tools; settings live in
                the Settings and Map settings windows (settings/SettingsWindows). */}
            <div className="map-sidebar__settings-links">
              <button type="button" className="map-sidebar__settings-btn" onClick={() => openSettingsAt(null)}>
                <GearIcon size={14} weight="regular" />
                {t("mapSidebar.settings")}
              </button>
              <button type="button" className="map-sidebar__settings-btn" onClick={() => setMapConfigOpen(true)}>
                <GearIcon size={14} weight="regular" />
                {t("settingsUi.mapSettings")}
              </button>
            </div>

            <CollapsibleSection title={t("mapSidebar.sections.contentFilter")} {...sectionProps("contentFilter")}>
              <ContentFilterBlock />
            </CollapsibleSection>

            {!hideTopologyTools && (
              <CollapsibleSection title={t("settingsUi.tidy")} {...sectionProps("tidy")}>
                <TidyTools />
              </CollapsibleSection>
            )}

            <CollapsibleSection title={t("mapSidebar.sections.jumpRange")} {...sectionProps("jumpRange")} titleOnly>
              <JumpRangePane />
            </CollapsibleSection>

            <CollapsibleSection title={t("mapSidebar.sections.activity")} {...sectionProps("activity")} titleOnly>
              <ActivityTool />
            </CollapsibleSection>

            <CollapsibleSection title={t("mapSidebar.sections.fleet")} {...sectionProps("fleet")} titleOnly>
              <FleetTool />
            </CollapsibleSection>
            <CollapsibleSection title={t("sideLists.sections.todo")} {...sectionProps("todo")} titleOnly>
              <ChainTodoList />
            </CollapsibleSection>
            <CollapsibleSection title={t("sideLists.sections.dying")} {...sectionProps("dying")} titleOnly>
              <DyingNextList />
            </CollapsibleSection>
            {canShare && (
              <CollapsibleSection title={t("sideLists.sections.recent")} {...sectionProps("recent")} titleOnly>
                <RecentChangesList />
              </CollapsibleSection>
            )}
            <CollapsibleSection title={t("sideLists.sections.onMap")} {...sectionProps("onMap")} titleOnly>
              <OnMapList />
            </CollapsibleSection>
            <CollapsibleSection title={t("sideLists.sections.notes")} {...sectionProps("notes")} titleOnly>
              <NotesList />
            </CollapsibleSection>
            <CollapsibleSection title={t("mapKey.title")} {...sectionProps("legend")} titleOnly>
              <LegendList />
            </CollapsibleSection>
          </>
        ) : (
          <>
        {/* Classic layout: every piece in the place it has always been. The
            pieces themselves (settings/pieces) decide who sees them. */}
        <CollapsibleSection title={t("mapSidebar.sections.mapControls")} {...sectionProps("mapControls")}>
          <MapColoursPolicy />
          <GateExpiryPolicy />
          <SigAgePolicy />
          <MapLayoutPolicy />
          <CentreOnJumpSetting />
          <FollowAnyJumpSetting />
          <CentreOnSelectSetting />
          <InvertZoomSetting />
          <RouteLinksSetting />
          <CrossMapSyncPolicy />
          <CrossMapSyncSetting />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.systemOptions")} {...sectionProps("systemOptions")}>
          <PanelLayoutSetting />
          <PanelColumnsSetting />
          <CompactSetting />
          <UniformSizeSetting />
          <ShowStaticsSetting />
          <ShowUndivedSetting />
          <RegionBordersSetting />
          <EasyConnectSetting />
          <CustomIntelBlock />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.contentFilter")} {...sectionProps("contentFilter")}>
          <ContentFilterBlock />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.connections")} {...sectionProps("connections")}>
          <ConnectionStyleSetting />
          <ConnectionThicknessSetting />
          <ConnectionInfoSetting />
          <LinkSigIdsSetting />
          <TidyTools />
          <CollapsedHolesPolicy />
          <FlagPresetsBlock />
        </CollapsibleSection>

        {/* Shared bookmark formats (wormhole + relic/data/gas) for this map.
            Its own section since it's no longer wormhole-only; renders nothing
            for users who can't manage the shared policy. */}
        <MapBookmarkSection sectionProps={sectionProps("bookmarks")} />

        <CollapsibleSection title={t("mapSidebar.sections.tracking")} {...sectionProps("tracking")}>
          <SkipKspacePolicy />
          <SkipKspaceSetting />
          <HidePresenceSetting />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.route")} {...sectionProps("route")} titleOnly>
          <RoutePreferenceSetting />
          <RouteIncludesSetting />
          <RouteAvoidSetting />
          <WaypointSendToSetting />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.jumpRange")} {...sectionProps("jumpRange")} titleOnly>
          <JumpRangePane />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.proximityAlerts")} {...sectionProps("proximityAlerts")}>
          <ProximityThresholdSetting />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.notifications")} {...sectionProps("notifications")}>
          <NotificationPermissionSetting />
          <NotificationGridSetting />
          <ExitsAlertSetting />
          <KillsAlertSetting />
          <AlertSoundsSetting />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.announcer")} {...sectionProps("announcer")}>
          <AnnouncerSection />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.activity")} {...sectionProps("activity")} titleOnly>
          <ActivityTool />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.fleet")} {...sectionProps("fleet")} titleOnly>
          <FleetTool />
        </CollapsibleSection>
        <CollapsibleSection title={t("sideLists.sections.todo")} {...sectionProps("todo")} titleOnly>
          <ChainTodoList />
        </CollapsibleSection>
        <CollapsibleSection title={t("sideLists.sections.dying")} {...sectionProps("dying")} titleOnly>
          <DyingNextList />
        </CollapsibleSection>
        {canShare && (
          <CollapsibleSection title={t("sideLists.sections.recent")} {...sectionProps("recent")} titleOnly>
            <RecentChangesList />
          </CollapsibleSection>
        )}
        <CollapsibleSection title={t("sideLists.sections.onMap")} {...sectionProps("onMap")} titleOnly>
          <OnMapList />
        </CollapsibleSection>
        <CollapsibleSection title={t("sideLists.sections.notes")} {...sectionProps("notes")} titleOnly>
          <NotesList />
        </CollapsibleSection>
        <CollapsibleSection title={t("mapKey.title")} {...sectionProps("legend")} titleOnly>
          <LegendList />
        </CollapsibleSection>

        {!hideTopologyTools && (
          <CollapsibleSection title={t("mapSidebar.sections.staleFade")} {...sectionProps("staleFade")}>
            <StaleFadeSetting />
          </CollapsibleSection>
        )}

        <CollapsibleSection title={t("mapSidebar.sections.importExport")} {...sectionProps("export")}>
          {/* Maps: not for read-only members of a corp map. Your own settings:
              for everyone. */}
          <ImportExportTool />
          <SettingsTransfer />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.mergeMaps")} {...sectionProps("mergeMaps")}>
          <MergeSection />
        </CollapsibleSection>

        {canShare && (
          <CollapsibleSection title={t("mapSidebar.sections.liveSharing")} {...sectionProps("share")}>
            <ShareSection />
          </CollapsibleSection>
        )}

        {canShare && (
          <CollapsibleSection title={t("mapSidebar.sections.shareMap")} {...sectionProps("shareGrants")}>
            <MapSharesSection />
          </CollapsibleSection>
        )}

        {canShare && auditMapId && (
          <CollapsibleSection title={t("mapSidebar.sections.auditLog")} {...sectionProps("auditLog")}>
            <div className="map-sidebar__hint">{t("audit.sidebarHint")}</div>
            <button type="button" className="map-sidebar__action" onClick={() => setAuditOpen(true)}>
              {t("audit.open")}
            </button>
          </CollapsibleSection>
        )}
          </>
        )}
        </div>

      </div>
      </SidebarSearchContext.Provider>

      {patchNotesOpen && <Suspense fallback={null}><PatchNotesModal onClose={() => setPatchNotesOpen(false)} /></Suspense>}

      {auditOpen && auditMapId && createPortal(
        <MapAuditModal mapId={auditMapId} mapName={auditMapName} onClose={() => setAuditOpen(false)} />,
        document.body,
      )}

      {settingsOpen && uiLayout === "new" && <SettingsWindow />}
      {mapConfigOpen && <MapSettingsWindow />}

      {settingsOpen && uiLayout === "classic" && createPortal(
        <div className="settings-modal__overlay" onClick={closeSettings}>
          <div className="settings-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="settings-modal__head">
              <h2 className="settings-modal__title">{t("mapSidebar.settings")}</h2>
              <span className="settings-modal__head-actions">
                <button type="button" className="btn btn--ghost" onClick={startTour}>{t("tour.take")}</button>
                <button type="button" className="icon-btn" onClick={closeSettings} title={t("actions.close")}>✕</button>
              </span>
            </div>

            <div className="settings-window__top"><LayoutSwitch /></div>

            <div className="settings-modal__search">
              <input type="search" className="map-sidebar__select map-sidebar__select--full" value={settingsQuery}
                onChange={(e) => setSettingsQuery(e.target.value)} placeholder={t("mapSidebar.settingsSearch")}
                aria-label={t("mapSidebar.settingsSearch")} spellCheck={false} />
            </div>

            {!settingsSearching && <div className="settings-modal__tabs">
              <button type="button" className={`settings-modal__tab${settingsTab === "display" ? " settings-modal__tab--active" : ""}`} onClick={() => setSettingsTab("display")}>
                {t("mapSidebar.sections.mapOptions")}
              </button>
              <button type="button" className={`settings-modal__tab${settingsTab === "appearance" ? " settings-modal__tab--active" : ""}`} onClick={() => setSettingsTab("appearance")}>
                {t("mapSidebar.sections.appearance")}
              </button>
              <button type="button" className={`settings-modal__tab${settingsTab === "signatures" ? " settings-modal__tab--active" : ""}`} onClick={() => setSettingsTab("signatures")}>
                {t("mapSidebar.sections.wormholeBookmarks")}
              </button>
              <button type="button" className={`settings-modal__tab${settingsTab === "confirmations" ? " settings-modal__tab--active" : ""}`} onClick={() => setSettingsTab("confirmations")}>
                {t("mapSidebar.confirmations")}
              </button>
              <button type="button" className={`settings-modal__tab${settingsTab === "shortcuts" ? " settings-modal__tab--active" : ""}`} onClick={() => setSettingsTab("shortcuts")}>
                {t("mapSidebar.sections.shortcuts")}
              </button>
            </div>}

            <div className="settings-modal__body" ref={settingsBodyRef}>
              <p className="map-sidebar__help settings-modal__nomatch">{t("mapSidebar.settingsNoMatch")}</p>
              {(settingsSearching || settingsTab === "display") && (
                <div className="settings-modal__group" data-filter-group>
                  {settingsSearching && <h3 className="settings-modal__group-title" data-filter-title>{t("mapSidebar.sections.mapOptions")}</h3>}
                  <ShowGridSetting />
                  <SnapToGridSetting />
                  <PushApartSetting />
                  <MinimapSetting />
                  <PlacementOverriddenNote />
                  <PlacementDirectionSetting />
                  <PlacementPatternSetting />
                  <PlaceByStarsSetting />
                </div>
              )}

              {(settingsSearching || settingsTab === "appearance") && (
                <div className="settings-modal__group" data-filter-group>
                  {settingsSearching && <h3 className="settings-modal__group-title" data-filter-title>{t("mapSidebar.sections.appearance")}</h3>}
                  <FontSizeSetting />
                  <DensitySetting />
                  <ThemePicker />
                  <ShowMapThemesSetting />
                  <SeasonalSetting />
                  <ColourVisionSetting />
                  <HomeMarkerSetting />
                  <HereMarkerSetting />
                  <MapColoursSetting />
                  <BackgroundSetting />
                  <AppearanceCode />
                </div>
              )}

              {(settingsSearching || settingsTab === "signatures") && (
                <div className="settings-modal__group" data-filter-group>
                  {settingsSearching && <h3 className="settings-modal__group-title" data-filter-title>{t("mapSidebar.sections.wormholeBookmarks")}</h3>}
                  <WormholeBookmarkSetting />
                  <K162BookmarkSetting />
                  <CopyBookmarkOnJumpSetting />
                  <SiteBookmarkSetting />
                </div>
              )}

              {/* Every "Don't show this again" in one place, to turn back on. */}
              {(settingsSearching || settingsTab === "confirmations") && (
                <div className="settings-modal__group" data-filter-group>
                  {settingsSearching && <h3 className="settings-modal__group-title" data-filter-title>{t("mapSidebar.confirmations")}</h3>}
                  <ConfirmationsSetting />
                </div>
              )}

              {(settingsSearching || settingsTab === "shortcuts") && (
                <div className="settings-modal__group" data-filter-group>
                  {settingsSearching && <h3 className="settings-modal__group-title" data-filter-title>{t("mapSidebar.sections.shortcuts")}</h3>}
                  <ShortcutsList />
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
