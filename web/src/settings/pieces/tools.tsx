// The sidebar's tools: tidy the layout, import and export, the activity
// graph, fleet on the map. Things you do, not settings.
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { toBlob } from "html-to-image";
import { useMapStore } from "../../store/mapStore";
import { useUserSetting } from "../../hooks/useUserSetting";
import { api, ApiError } from "../../api/client";
import { toast } from "../../utils/toastStore";
import { saveFile, toastSaved } from "../../utils/saveFile";
import { countPersonalMaps } from "../../utils/personalMaps";
import { resolveColorHex } from "../../utils/cssVar";
import { safeColor } from "../../utils/mapMarkers";
import { MAP_BG_COLOR_KEY, MAP_BG_COLOR_DEFAULT, MAP_BG_THEME } from "../../utils/mapBackground";
import type { WormholeMap } from "../../types";
import { TripwireImportModal } from "../../components/ui/TripwireImportModal";
import { ImportSystemsModal } from "../../components/ui/ImportSystemsModal";
import { SettingToggle } from "../parts";
import { useMapAccess } from "../access";

/** A button label that starts with a symbol ("⟳ Optimize Connections"): the
 *  symbol in its own fixed-width column, so a stack of buttons lines up. */
function ActionLabel({ text }: { text: string }) {
  const m = /^(\S{1,2})\s+(.+)$/u.exec(text);
  if (!m || /[\p{L}\p{N}]/u.test(m[1])) return <>{text}</>;
  return (
    <>
      <span className="map-sidebar__action-icon" aria-hidden="true">{m[1]}</span>
      <span>{m[2]}</span>
    </>
  );
}

/** Optimize links, spread nodes, reclassify gates, tidy, untangle; and the
 *  removal of collapsed holes rides with them in the classic sidebar. */
export function TidyTools() {
  const { t } = useTranslation();
  const optimizeConnections = useMapStore((s) => s.optimizeConnections);
  const requestAutoLayout = useMapStore((s) => s.requestAutoLayout);
  const connectionCount = useMapStore((s) => s.map.connections.length);
  const systemCount = useMapStore((s) => s.map.systems.length);
  const { hideTopologyTools } = useMapAccess();

  // One-shot repair: retype wormhole connections that are really stargates (both
  // ends gate-adjacent per the SDE) to gates. The server applies + broadcasts the
  // retypes, so open clients update live.
  const [reclassifying, setReclassifying] = useState(false);
  const reclassifyGates = async () => {
    const mapId = useMapStore.getState().activeMapId;
    if (!mapId) return;
    setReclassifying(true);
    try {
      const r = await api<{ reclassified: number }>(
        `/api/maps/${mapId}/reclassify-gates`, { method: "POST" });
      toast.success(t("mapSidebar.reclassifyGatesDone", { n: r.reclassified }));
    } catch {
      toast.error(t("mapSidebar.reclassifyGatesFailed"));
    } finally {
      // Hold the overlay a beat past the response so it covers the live
      // re-render as the broadcast updates stream in and apply.
      setTimeout(() => setReclassifying(false), 450);
    }
  };

  // "Tidy layout" — snap resolved K-space systems back to their true New Eden
  // positions (SDE pos2d). The server repositions + broadcasts, so open clients
  // move live; wormhole/unresolved/locked nodes are left untouched.
  const [tidyingLayout, setTidyingLayout] = useState(false);
  const tidyLayout = async () => {
    const mapId = useMapStore.getState().activeMapId;
    if (!mapId) return;
    setTidyingLayout(true);
    try {
      const r = await api<{ repositioned: number }>(
        `/api/maps/${mapId}/geographic-layout`, { method: "POST" });
      toast.success(t("mapSidebar.tidyLayoutDone", { n: r.repositioned }));
    } catch (err) {
      const max = err instanceof ApiError && err.code === "too_large"
        ? (err.body as { max?: unknown }).max : undefined;
      toast.error(typeof max === "number"
        ? t("mapSidebar.tidyLayoutTooLarge", { max })
        : err instanceof ApiError && err.code === "layout_busy"
          ? t("mapSidebar.layoutBusy")
          : t("mapSidebar.tidyLayoutFailed"));
    } finally {
      setTimeout(() => setTidyingLayout(false), 450);
    }
  };

  // "Untangle" — force-directed layout. Ignores geography and instead pulls
  // connected systems together / pushes everything apart, so long crossing
  // wormhole lines collapse. The server repositions + broadcasts live.
  const [untangling, setUntangling] = useState(false);
  const untangleLayout = async () => {
    const mapId = useMapStore.getState().activeMapId;
    if (!mapId) return;
    setUntangling(true);
    try {
      const r = await api<{ repositioned: number }>(
        `/api/maps/${mapId}/untangle-layout`, { method: "POST" });
      toast.success(t("mapSidebar.untangleLayoutDone", { n: r.repositioned }));
    } catch (err) {
      // Too big a map: the server says how big it allows.
      const max = err instanceof ApiError && err.code === "too_large"
        ? (err.body as { max?: unknown }).max : undefined;
      toast.error(typeof max === "number"
        ? t("mapSidebar.untangleLayoutTooLarge", { max })
        : err instanceof ApiError && err.code === "layout_busy"
          ? t("mapSidebar.layoutBusy")
          : t("mapSidebar.untangleLayoutFailed"));
    } finally {
      setTimeout(() => setUntangling(false), 450);
    }
  };

  if (hideTopologyTools) return null;
  return (
    <>
      {(reclassifying || tidyingLayout || untangling) && createPortal(
        <div className="layout-busy" role="status" aria-live="polite">
          <div className="layout-busy__spinner" />
          <div className="layout-busy__label">
            {reclassifying
              ? t("mapSidebar.reclassifyGatesBusy")
              : tidyingLayout
                ? t("mapSidebar.tidyLayoutBusy")
                : t("mapSidebar.untangleLayoutBusy")}
          </div>
        </div>,
        document.body,
      )}
      <button className="map-sidebar__action" onClick={optimizeConnections} disabled={connectionCount === 0}>
        <ActionLabel text={t("mapSidebar.optimizeConnections")} />
      </button>
      <button className="map-sidebar__action" onClick={requestAutoLayout} disabled={systemCount < 2} data-tooltip={t("mapSidebar.spreadNodesTooltip")}>
        <ActionLabel text={t("mapSidebar.spreadNodes")} />
      </button>
      <button className="map-sidebar__action" onClick={reclassifyGates} disabled={connectionCount === 0 || reclassifying} data-tooltip={t("mapSidebar.reclassifyGatesTooltip")}>
        <ActionLabel text={reclassifying ? t("mapSidebar.reclassifyGatesBusy") : t("mapSidebar.reclassifyGates")} />
      </button>
      <button className="map-sidebar__action" onClick={tidyLayout} disabled={systemCount < 2 || tidyingLayout} data-tooltip={t("mapSidebar.tidyLayoutTooltip")}>
        <ActionLabel text={tidyingLayout ? t("mapSidebar.tidyLayoutBusy") : t("mapSidebar.tidyLayout")} />
      </button>
      <button className="map-sidebar__action" onClick={untangleLayout} disabled={systemCount < 2 || untangling} data-tooltip={t("mapSidebar.untangleLayoutTooltip")}>
        <ActionLabel text={untangling ? t("mapSidebar.untangleLayoutBusy") : t("mapSidebar.untangleLayout")} />
      </button>
    </>
  );
}

/** Import a map (JSON, Wanderer, Pathfinder, Tripwire) as a new personal map,
 *  import systems into this one, export it as JSON or PNG. Not for read-only
 *  members of a corp map. */
export function ImportExportTool() {
  const { t } = useTranslation();
  const importInputRef = useRef<HTMLInputElement>(null);
  const wandererInputRef = useRef<HTMLInputElement>(null);
  const pathfinderInputRef = useRef<HTMLInputElement>(null);
  const maps = useMapStore((s) => s.maps);
  const maxMaps = useMapStore((s) => s.maxMaps);
  const systemCount = useMapStore((s) => s.map.systems.length);
  const auditMapId = useMapStore((s) => s.map.id);
  const [mapBgColor] = useUserSetting<string>(MAP_BG_COLOR_KEY, MAP_BG_COLOR_DEFAULT);
  const { hideTopologyTools } = useMapAccess();

  async function handleExportPng() {
    const viewport = document.querySelector<HTMLElement>(
      ".react-flow__viewport",
    );
    const flow = document.querySelector<HTMLElement>(".react-flow");
    const target = viewport ?? flow;
    if (!target) {
      toast.error(t("mapSidebar.canvasNotFound"));
      return;
    }
    try {
      const blob = await toBlob(target, {
        backgroundColor: resolveColorHex(safeColor(mapBgColor, MAP_BG_THEME), '#0b0e16'),
        pixelRatio: 2,
        filter: (node) => {
          // Skip ReactFlow's own controls / minimap / attribution from the export
          if (!(node instanceof HTMLElement)) return true;
          return (
            !node.classList?.contains?.("react-flow__minimap") &&
            !node.classList?.contains?.("react-flow__controls") &&
            !node.classList?.contains?.("react-flow__attribution") &&
            !node.classList?.contains?.("react-flow__panel")
          );
        },
      });
      if (!blob) throw new Error("empty image");
      const { map } = useMapStore.getState();
      const safeName = (map.name || "map").replace(/[^a-z0-9]/gi, "_");
      const name = `nexum_${safeName}_${new Date().toISOString().split("T")[0]}.png`;
      toastSaved(name, await saveFile(name, blob));
    } catch (err) {
      toast.error(
        t("mapSidebar.exportFailed", { error: err instanceof Error ? err.message : String(err) }),
      );
    }
  }

  // Import creates a PERSONAL map, so the cap is the personal-map limit — count
  // only maps the user owns (not corp/alliance maps or ones merely shared with
  // them). Matches the server's quota (owner_id, corp/alliance NULL). Counting
  // every visible map wrongly disabled Import for corp/alliance members/admins.
  const atMapLimit = countPersonalMaps(maps) >= maxMaps;


  // A full backup from the server: systems, connections with their clocks and
  // flags, signatures, anomalies and structures. (The old export was the
  // browser's copy of the map, which left the scan data behind and carried the
  // share-link token.)
  async function handleExport() {
    const { map } = useMapStore.getState();
    try {
      const backup = await api<unknown>(`/api/maps/${map.id}/export`);
      const blob = new Blob([JSON.stringify(backup)], { type: "application/json" });
      const name = `${map.name.replace(/[^a-z0-9]/gi, "_")}.json`;
      toastSaved(name, await saveFile(name, blob));
    } catch (err) {
      toast.error(t("mapSidebar.exportFailed", { error: err instanceof Error ? err.message : String(err) }));
    }
  }

  async function handleImport(file: File) {
    let parsed: Partial<WormholeMap> & Record<string, unknown>;
    try {
      parsed = JSON.parse(await file.text()) as Partial<WormholeMap> & Record<string, unknown>;
    } catch {
      toast.error(t("mapSidebar.invalidJson"));
      return;
    }
    if (!parsed || !Array.isArray(parsed.systems) || !Array.isArray(parsed.connections)) {
      toast.error(t("mapSidebar.notNexumMap"));
      return;
    }
    try {
      // Only the map's contents. An older export is the raw map state, which
      // also carries its scope (isCorpMap...) and share token -- none of that
      // should ride along into a new personal map. Settings sit on the map
      // itself in those files.
      const settings = parsed.settings ?? {
        lazyRemoveWormholes: parsed.lazyRemoveWormholes,
        collapseGraceHours:  parsed.collapseGraceHours,
        bookmarkFormat:      parsed.bookmarkFormat,
        siteBookmarkFormat:  parsed.siteBookmarkFormat,
      };
      const { id } = await api<{ id: string }>("/api/maps/import", {
        method: "POST",
        body: JSON.stringify({
          name: parsed.name,
          settings,
          systems: parsed.systems,
          connections: parsed.connections,
          signatures: parsed.signatures,
          anomalies: parsed.anomalies,
          structures: parsed.structures,
        }),
      });
      await useMapStore.getState().loadMaps();
      await useMapStore.getState().switchMap(id);
      // Tidy connection handles to the imported layout + fit it in view, deferred
      // so the canvas has mounted the new nodes first (matches the region seed).
      setTimeout(() => {
        useMapStore.getState().optimizeConnections();
        useMapStore.getState().requestFitView();
      }, 500);
    } catch (err) {
      toast.error(
        t("mapSidebar.importFailed", { error: err instanceof Error ? err.message : String(err) }),
      );
    }
  }

  // Import a Tripwire chain from the JSON its own client fetches. Unlike the
  // Wanderer export this carries signatures and each hole's mass/life, so a
  // chain arrives with its scan data rather than just its shape.
  const [tripwireOpen, setTripwireOpen] = useState(false);
  // Import systems into THIS map (also on the map's right-click menu).
  const [importSystemsOpen, setImportSystemsOpen] = useState(false);
  async function handleImportTripwire(raw: string) {
    let parsed: { signatures?: unknown; wormholes?: unknown; notes?: unknown; origin?: unknown };
    try {
      parsed = JSON.parse(raw) as { signatures?: unknown; wormholes?: unknown; notes?: unknown; origin?: unknown };
    } catch {
      toast.error(t("mapSidebar.invalidJson"));
      return;
    }
    if (!parsed.signatures) {
      toast.error(t("tripwire.notTripwireData"));
      return;
    }
    try {
      const { id, imported } = await api<{ id: string; imported: { systems: number; connections: number; signatures: number; notes: number; skipped: number } }>(
        "/api/maps/import/tripwire",
        { method: "POST", body: JSON.stringify({
          signatures: parsed.signatures,
          wormholes:  parsed.wormholes ?? {},
          // Both absent from a paste made before the snippet collected notes.
          notes:      parsed.notes ?? {},
          origin:     parsed.origin ?? null,
        }) },
      );
      await useMapStore.getState().loadMaps();
      await useMapStore.getState().switchMap(id);
      setTripwireOpen(false);
      // Same deferral as the Wanderer import: the canvas needs the new nodes
      // mounted before handles can be routed to them.
      setTimeout(() => {
        useMapStore.getState().optimizeConnections();
        useMapStore.getState().requestFitView();
      }, 500);
      toast.success(t(imported.notes > 0 ? "tripwire.importedWithNotes" : "tripwire.imported", {
        systems: imported.systems, connections: imported.connections,
        signatures: imported.signatures, notes: imported.notes,
      }));
    } catch (err) {
      toast.error(t("mapSidebar.importFailed", { error: err instanceof Error ? err.message : String(err) }));
    }
  }

  // Import a map exported from Wanderer. Its shape differs from a Nexum export
  // (systems carry only an EVE id + layout; connections use source/target + numeric
  // codes), so it goes to a dedicated endpoint that enriches from the SDE and
  // classifies gate vs wormhole. Creates a new personal map.
  async function handleImportWanderer(file: File) {
    // Both Wanderer export shapes: the original (systems + connections only)
    // and its map transfer export, which adds a version, the map's name and
    // signatures. The server reads either.
    let parsed: { version?: unknown; map?: { name?: unknown }; systems?: unknown; connections?: unknown; signatures?: unknown };
    try {
      parsed = JSON.parse(await file.text()) as typeof parsed;
    } catch {
      toast.error(t("mapSidebar.invalidJson"));
      return;
    }
    if (!Array.isArray(parsed.systems)) {
      toast.error(t("mapSidebar.notWandererMap"));
      return;
    }
    const mapName = typeof parsed.map?.name === "string" ? parsed.map.name.trim() : "";
    const name = mapName || file.name.replace(/\.json$/i, "") || "Imported from Wanderer";
    try {
      const { id, imported } = await api<{ id: string; imported: { systems: number; connections: number; signatures?: number; skipped: number } }>(
        "/api/maps/import/wanderer",
        {
          method: "POST",
          body: JSON.stringify({
            name, version: parsed.version, systems: parsed.systems,
            connections: parsed.connections ?? [], signatures: parsed.signatures ?? [],
          }),
        },
      );
      await useMapStore.getState().loadMaps();
      await useMapStore.getState().switchMap(id);
      // Re-route connection handles to the imported layout + fit it in view,
      // deferred so the canvas has mounted the new nodes first (matches the
      // region seed). Wanderer connections arrive without handles, so this
      // tidies every edge onto the nearest sides.
      setTimeout(() => {
        useMapStore.getState().optimizeConnections();
        useMapStore.getState().requestFitView();
      }, 500);
      toast.success(
        t(imported.signatures ? "mapSidebar.wandererImportedSigs" : "mapSidebar.wandererImported", {
          systems: imported.systems, connections: imported.connections,
          signatures: imported.signatures, skipped: imported.skipped,
        }),
      );
    } catch (err) {
      toast.error(
        t("mapSidebar.importFailed", { error: err instanceof Error ? err.message : String(err) }),
      );
    }
  }

  // Import a map exported from Pathfinder (Map settings -> Export). Unlike
  // Tripwire it writes a real .json file, so this is a plain file pick. Its
  // systems carry two ids — the EVE one and Pathfinder's own, which the
  // connections reference — and the server keeps those apart. Creates a new
  // personal map.
  async function handleImportPathfinder(file: File) {
    let parsed: { config?: { name?: unknown }; data?: { systems?: unknown; connections?: unknown } };
    try {
      parsed = JSON.parse(await file.text()) as typeof parsed;
    } catch {
      toast.error(t("mapSidebar.invalidJson"));
      return;
    }
    if (!Array.isArray(parsed.data?.systems)) {
      toast.error(t("mapSidebar.notPathfinderMap"));
      return;
    }
    // The map's own name is in the file; the filename is whatever they saved
    // it as, so it only stands in when the export has no name of its own.
    const name = (typeof parsed.config?.name === "string" && parsed.config.name.trim())
      ? parsed.config.name
      : file.name.replace(/\.json$/i, "") || "Imported from Pathfinder";
    try {
      const { id, imported } = await api<{ id: string; imported: { systems: number; connections: number; intel: number; skipped: number } }>(
        "/api/maps/import/pathfinder",
        { method: "POST", body: JSON.stringify({ name, data: parsed.data }) },
      );
      await useMapStore.getState().loadMaps();
      await useMapStore.getState().switchMap(id);
      // Same deferral as the other imports: the canvas needs the new nodes
      // mounted before handles can be routed to them.
      setTimeout(() => {
        useMapStore.getState().optimizeConnections();
        useMapStore.getState().requestFitView();
      }, 500);
      toast.success(t("mapSidebar.pathfinderImported", {
        systems: imported.systems, connections: imported.connections, skipped: imported.skipped,
      }));
    } catch (err) {
      toast.error(t("mapSidebar.importFailed", { error: err instanceof Error ? err.message : String(err) }));
    }
  }

  if (hideTopologyTools) return null;
  return (
    <>
      <div className="map-sidebar__section">
        <div
          className={`map-sidebar__import-wrap${atMapLimit ? " map-sidebar__import-wrap--disabled" : ""}`}
          data-tooltip={atMapLimit ? t("mapSidebar.importAtLimit", { max: maxMaps }) : undefined}
        >
          <button className="map-sidebar__action" onClick={() => importInputRef.current?.click()} disabled={atMapLimit}>
            <ActionLabel text={t("mapSidebar.importJson")} />
          </button>
        </div>
        <div
          className={`map-sidebar__import-wrap${atMapLimit ? " map-sidebar__import-wrap--disabled" : ""}`}
          data-tooltip={atMapLimit ? t("mapSidebar.importAtLimit", { max: maxMaps }) : undefined}
        >
          <button className="map-sidebar__action" onClick={() => wandererInputRef.current?.click()} disabled={atMapLimit} title={t("mapSidebar.importWandererTitle")}>
            <ActionLabel text={t("mapSidebar.importWanderer")} />
          </button>
          <button className="map-sidebar__action" onClick={() => pathfinderInputRef.current?.click()} disabled={atMapLimit} title={t("mapSidebar.importPathfinderTitle")}>
            <ActionLabel text={t("mapSidebar.importPathfinder")} />
          </button>
          <button className="map-sidebar__action" onClick={() => setTripwireOpen(true)} disabled={atMapLimit} title={t("tripwire.buttonTitle")}>
            <ActionLabel text={t("tripwire.button")} />
          </button>
        </div>

        {/* Adds to the open map, so not held back by the map limit. */}
        <button type="button" className="map-sidebar__action" onClick={() => setImportSystemsOpen(true)} title={t("mapSidebar.importSystemsTitle")}>
          <ActionLabel text={t("mapSidebar.importSystems")} />
        </button>

        <button className="map-sidebar__action" onClick={handleExport}>
          <ActionLabel text={t("mapSidebar.exportJson")} />
        </button>
        <button type="button" className="map-sidebar__action" onClick={handleExportPng} disabled={systemCount === 0}>
          <ActionLabel text={t("mapSidebar.exportPng")} />
        </button>
      </div>
      {createPortal(
        <>
          <input ref={importInputRef} type="file" accept=".json,application/json" style={{ display: "none" }}
            onChange={(e) => { const file = e.target.files?.[0]; if (file) void handleImport(file); e.target.value = ""; }} />
          <input ref={wandererInputRef} type="file" accept=".json,application/json" style={{ display: "none" }}
            onChange={(e) => { const file = e.target.files?.[0]; if (file) void handleImportWanderer(file); e.target.value = ""; }} />
          <input ref={pathfinderInputRef} type="file" accept=".json,application/json" style={{ display: "none" }}
            onChange={(e) => { const file = e.target.files?.[0]; if (file) void handleImportPathfinder(file); e.target.value = ""; }} />
          {importSystemsOpen && auditMapId && (
            <ImportSystemsModal mapId={auditMapId} anchor={null} onClose={() => setImportSystemsOpen(false)} />
          )}
          {tripwireOpen && (
            <TripwireImportModal onImport={handleImportTripwire} onClose={() => setTripwireOpen(false)} />
          )}
        </>,
        document.body,
      )}
    </>
  );
}

export function ActivityTool() {
  const { t } = useTranslation();
  return (
    <>
      <div className="map-sidebar__hint">{t("mapSidebar.activityHint")}</div>
      <SettingToggle settingKey="nexum.activity.combined" label={t("mapSidebar.activityCombined")} defaultOn={false} />
      <div className="map-sidebar__hint">{t("mapSidebar.activityCombinedHint")}</div>
      <SettingToggle settingKey="nexum.activity.showJumps" label={t("mapSidebar.activityJumps")} />
      <SettingToggle settingKey="nexum.activity.showShipKills" label={t("mapSidebar.activityShipKills")} />
      <SettingToggle settingKey="nexum.activity.showPodKills" label={t("mapSidebar.activityPodKills")} />
      <SettingToggle settingKey="nexum.activity.showNpcKills" label={t("mapSidebar.activityNpcKills")} />
      <SettingToggle settingKey="nexum.activity.showNpcDelta" label={t("mapSidebar.activityNpcDelta")} />
    </>
  );
}

export function FleetTool() {
  const { t } = useTranslation();
  return (
    <>
      <div className="map-sidebar__hint">{t("mapSidebar.fleetHint")}</div>
      <SettingToggle settingKey="nexum.fleet.showMembers" label={t("mapSidebar.showFleetMembers")} />
      <SettingToggle settingKey="nexum.account.showOnMap" label={t("mapSidebar.showAccountChars")} />
    </>
  );
}
