import { createContext, Fragment, lazy, Suspense, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { startTour } from '../../utils/tour';
import { useMapSidebarWidth } from '../../hooks/useMapSidebarWidth';
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useMapStore } from "../../store/mapStore";
import { applySettingsFilter } from "../../utils/settingsFilter";
import { mergeOrder } from "../../utils/sectionOrder";
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent, type Modifier } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, arrayMove, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useUserSetting } from "../../hooks/useUserSetting";
import { CaretLeftIcon, CaretRightIcon, DiscordLogoIcon, GearIcon, NewspaperIcon, SlidersHorizontalIcon } from "../../icons";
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
import { useDragWindow } from '../../settings/useDragWindow';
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
  PanelLayoutSetting, PanelColumnsSetting, MergeAnomaliesSetting, WormholeBookmarkSetting, K162BookmarkSetting, CopyBookmarkOnJumpSetting,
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
  id,
  title,
  isOpen: isOpenAsSet,
  onToggle,
  children,
  titleOnly = false,
}: {
  /** Its place in the pilot's own order (SortableSections). */
  id: string;
  title: string;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
  titleOnly?: boolean;
}) {
  const { t } = useTranslation();
  const searching = useContext(SidebarSearchContext).trim() !== "";
  const isOpen = searching ? !titleOnly : isOpenAsSet;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      className={`map-sidebar__section${isOpen ? "" : " map-sidebar__section--collapsed"}`}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : undefined, zIndex: isDragging ? 10 : undefined, position: isDragging ? "relative" : undefined }}
      data-filter-group
    >
      <div className="map-sidebar__section-head">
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
        <button type="button" className="map-sidebar__drag" {...listeners} {...attributes}
          title={t("closest.dragToReorder")} aria-label={t("closest.dragToReorder")}>
          ⠿
        </button>
      </div>
      {/* Folded while dragged, so a tall open section moves as one row. */}
      {isOpen && !isDragging && <div className="map-sidebar__section-body" data-filter-body>{children}</div>}
    </div>
  );
}

// Sections move up and down only (as in the left sidebar).
const restrictToVerticalAxis: Modifier = ({ transform }) => ({ ...transform, x: 0 });

/** The sidebar's sections in the pilot's own order, dragged by their handle.
 *  One order per layout, saved to the account. */
function SortableSections({ storageKey, items }: { storageKey: string; items: { id: string; node: ReactNode }[] }) {
  const [saved, setSaved] = useUserSetting<string[]>(storageKey, []);
  const order = mergeOrder(saved, items.map((i) => i.id));
  const byId = new Map(items.map((i) => [i.id, i.node]));
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = order.indexOf(String(active.id));
    const to = order.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    setSaved(arrayMove(order, from, to));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToVerticalAxis]} onDragEnd={onDragEnd}>
      <SortableContext items={order} strategy={verticalListSortingStrategy}>
        {order.map((id) => <Fragment key={id}>{byId.get(id)}</Fragment>)}
      </SortableContext>
    </DndContext>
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

interface SectionItem { id: string; node: ReactNode }
const isItem = (x: SectionItem | false): x is SectionItem => x !== false;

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
  // One section of the sidebar, with its place in the pilot's order.
  const sec = (id: Exclude<SectionId, null>, title: string, body: ReactNode, titleOnly = false): SectionItem => ({
    id,
    node: <CollapsibleSection id={id} title={title} {...sectionProps(id)} titleOnly={titleOnly}>{body}</CollapsibleSection>,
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
  const { canShare, hideTopologyTools, canEditMapSettings } = useMapAccess();
  // The chain lists (SidebarLists), in both layouts.
  const listSections = [
    sec("todo", t("sideLists.sections.todo"), <ChainTodoList />, true),
    sec("dying", t("sideLists.sections.dying"), <DyingNextList />, true),
    canShare && sec("recent", t("sideLists.sections.recent"), <RecentChangesList />, true),
    sec("onMap", t("sideLists.sections.onMap"), <OnMapList />, true),
    sec("notes", t("sideLists.sections.notes"), <NotesList />, true),
    sec("legend", t("mapKey.title"), <LegendList />, true),
  ];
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
  // The classic settings window floats and drags like the new one.
  const classicDrag = useDragWindow("nexum.ui.settingsWindowPos");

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
        {/* One short row: who we are, the version, patch notes and Discord.
            The tools below are what the sidebar is for. */}
        <div className="map-sidebar__brand">
          <img src="/screen.png" alt="" className="map-sidebar__brand-logo" />
          <div className="map-sidebar__brand-text">
            <div className="map-sidebar__brand-name">
              Eve Nexum <span className="map-sidebar__brand-version" title={t("mapSidebar.version")}>v{__APP_VERSION__}</span>
            </div>
            <div className="map-sidebar__brand-by">
              {t("mapSidebar.poweredBy")}{" "}
              <a href="https://evewho.com/character/1841929906" target="_blank" rel="noopener noreferrer">Addelee</a>
            </div>
          </div>
          <button type="button" className="map-sidebar__brand-btn" onClick={() => setPatchNotesOpen(true)}
            title={t("mapSidebar.showPatchNotes")} aria-label={t("mapSidebar.showPatchNotes")}>
            <NewspaperIcon size={16} />
          </button>
          <a className="map-sidebar__brand-btn map-sidebar__brand-btn--discord" href={DISCORD_INVITE_URL}
            target="_blank" rel="noopener noreferrer"
            title={t("actions.joinDiscord")} aria-label={t("actions.joinDiscord")}>
            <DiscordLogoIcon size={16} weight="fill" />
          </a>
        </div>

        {uiLayout === "new" && (
          // Settings live in their own windows (settings/SettingsWindows).
          <div className="map-sidebar__settings-links">
            <button type="button" className="map-sidebar__settings-btn" onClick={() => openSettingsAt(null)}>
              <GearIcon size={14} weight="regular" />
              {t("mapSidebar.settings")}
            </button>
            <button type="button" className="map-sidebar__settings-btn" onClick={() => setMapConfigOpen(true)}>
              <SlidersHorizontalIcon size={14} weight="regular" />
              {t("settingsUi.mapSettings")}
            </button>
          </div>
        )}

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
            <SortableSections storageKey="nexum.mapSidebar.order.clean" items={[
              sec("contentFilter", t("mapSidebar.sections.contentFilter"), <ContentFilterBlock />),
              !hideTopologyTools && sec("tidy", t("settingsUi.tidy"), <TidyTools />),
              sec("jumpRange", t("mapSidebar.sections.jumpRange"), <JumpRangePane />, true),
              sec("activity", t("mapSidebar.sections.activity"), <ActivityTool />, true),
              sec("fleet", t("mapSidebar.sections.fleet"), <FleetTool />, true),
              ...listSections,
            ].filter(isItem)} />
          </>
        ) : (
          <>
        {/* Classic layout: every piece in the place it has always been. The
            pieces themselves (settings/pieces) decide who sees them. */}
        <SortableSections storageKey="nexum.mapSidebar.order.classic" items={[
          sec("mapControls", t("mapSidebar.sections.mapControls"), <>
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
          </>),
          sec("systemOptions", t("mapSidebar.sections.systemOptions"), <>
            <PanelLayoutSetting />
            <PanelColumnsSetting />
            <MergeAnomaliesSetting />
            <CompactSetting />
            <UniformSizeSetting />
            <ShowStaticsSetting />
            <ShowUndivedSetting />
            <RegionBordersSetting />
            <EasyConnectSetting />
            <CustomIntelBlock />
          </>),
          sec("contentFilter", t("mapSidebar.sections.contentFilter"), <ContentFilterBlock />),
          sec("connections", t("mapSidebar.sections.connections"), <>
            <ConnectionStyleSetting />
            <ConnectionThicknessSetting />
            <ConnectionInfoSetting />
            <LinkSigIdsSetting />
            <TidyTools />
            <CollapsedHolesPolicy />
            <FlagPresetsBlock />
          </>),
          // Shared bookmark formats for this map: only for who can edit them.
          canEditMapSettings && sec("bookmarks", t("mapSidebar.sections.bookmarks"), <MapBookmarksPolicy />),
          sec("tracking", t("mapSidebar.sections.tracking"), <>
            <SkipKspacePolicy />
            <SkipKspaceSetting />
            <HidePresenceSetting />
          </>),
          sec("route", t("mapSidebar.sections.route"), <>
            <RoutePreferenceSetting />
            <RouteIncludesSetting />
            <RouteAvoidSetting />
            <WaypointSendToSetting />
          </>, true),
          sec("jumpRange", t("mapSidebar.sections.jumpRange"), <JumpRangePane />, true),
          sec("proximityAlerts", t("mapSidebar.sections.proximityAlerts"), <ProximityThresholdSetting />),
          sec("notifications", t("mapSidebar.sections.notifications"), <>
            <NotificationPermissionSetting />
            <NotificationGridSetting />
            <ExitsAlertSetting />
            <KillsAlertSetting />
            <AlertSoundsSetting />
          </>),
          sec("announcer", t("mapSidebar.sections.announcer"), <AnnouncerSection />),
          sec("activity", t("mapSidebar.sections.activity"), <ActivityTool />, true),
          sec("fleet", t("mapSidebar.sections.fleet"), <FleetTool />, true),
          ...listSections,
          !hideTopologyTools && sec("staleFade", t("mapSidebar.sections.staleFade"), <StaleFadeSetting />),
          // Maps: not for read-only members of a corp map. Your own settings: for everyone.
          sec("export", t("mapSidebar.sections.importExport"), <>
            <ImportExportTool />
            <SettingsTransfer />
          </>),
          sec("mergeMaps", t("mapSidebar.sections.mergeMaps"), <MergeSection />),
          canShare && sec("share", t("mapSidebar.sections.liveSharing"), <ShareSection />),
          canShare && sec("shareGrants", t("mapSidebar.sections.shareMap"), <MapSharesSection />),
          canShare && !!auditMapId && sec("auditLog", t("mapSidebar.sections.auditLog"), <>
            <div className="map-sidebar__hint">{t("audit.sidebarHint")}</div>
            <button type="button" className="map-sidebar__action" onClick={() => setAuditOpen(true)}>
              {t("audit.open")}
            </button>
          </>),
        ].filter(isItem)} />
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
        <div className="settings-modal__overlay settings-modal__overlay--float">
          <div className="settings-modal" role="dialog" style={classicDrag.style}>
            <div className="settings-modal__head settings-modal__head--drag" onPointerDown={classicDrag.onHeadPointerDown}>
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
