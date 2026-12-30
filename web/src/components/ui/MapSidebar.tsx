import { createContext, lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { startTour } from '../../utils/tour';
import { createPortal } from "react-dom";
import { Trans, useTranslation } from "react-i18next";
import { TripwireImportModal } from "./TripwireImportModal";
import { ImportSystemsModal } from "./ImportSystemsModal";
import type { TFunction } from "i18next";
import {
  useNotificationPermission,
  notifyPermissionChanged,
} from "../../hooks/useNotificationPermission";
import { expiresIn } from "../../i18n/format";
import { useMapStore } from "../../store/mapStore";
import { useAuth, isAdminRole, isAllianceAdminRole, type Role } from "../../context/AuthContext";
import { api, ApiError } from "../../api/client";
import { ConfirmModal } from "./ConfirmModal";
import { applySettingsFilter } from "../../utils/settingsFilter";
import { clearChainNumbers, restoreChainNumbers, clearedChainCounts, CHAIN_CLEARED_EVENT, type ClearedCounts } from "../../utils/chainClear";
import { toast } from '../../utils/toastStore';
import { Select } from "./Select";
import { MapLayoutSettings } from "./MapLayoutFields";
import { ROUTE_DANGER_WEIGHT_KEY, DANGER_WEIGHT_DEFAULT, cleanDangerWeight } from "../../hooks/useRoute";
import { useProximityThreshold } from "../../hooks/useProximityAlerts";
import { useStaleThreshold } from "../../hooks/useStaleThreshold";
import {
  useMinimapPosition,
  type MinimapPosition,
} from "../../hooks/useMinimapPosition";
import type { Density } from '../../utils/density';
import { useUserSetting } from "../../hooks/useUserSetting";
import { normalizePlacement, normalizePlacementPattern, PLACEMENT_PATTERN_KEY, PLACE_BY_STARS_KEY } from "../../hooks/useLocationTracking";
import { NOTIFY, notifyDefault, previewAlertVolume, INTEL_SOUND_NAME_KEY, SOUNDS_ON_KEY, ALERT_VOLUME_KEY, ALERT_VOLUME_DEFAULT, EXITS_MIN_SECURITY_KEY, EXITS_MIN_SECURITY_DEFAULT, EXITS_MIN_SECURITY_OFF, KILLS_FILTER_KEY, KILLS_FILTER_DEFAULT, type KillsFilter } from "../../utils/notificationPrefs";
import { useResettableState } from "../../hooks/useResettableState";
import { DEFAULT_BOOKMARK_FORMAT, BOOKMARK_TOKENS, DEFAULT_SITE_BOOKMARK_FORMAT, SITE_BOOKMARK_TOKENS, K162_BOOKMARK_FORMAT_KEY } from "../../utils/signatureBookmark";
import { COPY_BOOKMARK_ON_JUMP } from "../../hooks/whJumpConfirm";
import { toBlob } from "html-to-image";
import { saveFile, toastSaved } from "../../utils/saveFile";
import { CaretLeftIcon, CaretRightIcon, DiscordLogoIcon } from "../../icons";
import { DISCORD_INVITE_URL } from "../../data/links";
import { JumpRangePane } from "./JumpRangePane";
import { AnnouncerSection } from "./AnnouncerSection";
import { isDesktop } from "../../desktop/bridge";
import { INTEL_SOUNDS, DEFAULT_INTEL_SOUND, playIntelSound } from "../../desktop/intelSounds";
import { MapSharesSection } from "./MapSharesSection";
import { MapAuditModal } from "./MapAuditModal";
import { WAYPOINT_SEND_TO_KEY, type WaypointSendTo } from "../../api/waypoint";
import { useAccountLocations } from "../../hooks/useAccountLocations";
import { MergeMapModal } from "./MergeMapModal";
import { CustomIntelBlock } from "./CustomIntelBlock";
import { FlagPresetsBlock } from "./FlagPresetsBlock";
// Loaded when opened: it pulls in the markdown renderer.
const PatchNotesModal = lazy(() => import("./PatchNotesModal").then((m) => ({ default: m.PatchNotesModal })));
import { ContentFilterBlock } from "./ContentFilterBlock";
import { useIsMapOwner } from "../../hooks/useIsMapOwner";
import type { WormholeMap } from "../../types";
import { countPersonalMaps } from '../../utils/personalMaps';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import { LINK_SIG_IDS_KEY, CONN_INFO_KEY, type ConnInfoMode } from '../../utils/linkSigIds';
import { PUSH_APART_KEY } from '../../utils/nodeCollisions';
import { ROUTE_LINKS_KEY } from '../../utils/linkRouting';
import { SEASONAL_KEY, seasonAt, useSeasonalOn } from '../../utils/seasonal';
import { RouteAvoidList } from './RouteAvoidList';
import { CONFIRM_KEY_DELETE_KEY, CONFIRM_SIG_MISMATCH_KEY, SKIP_CONFIRM_KEY } from '../../utils/confirmPref';
import {
  MAP_BG_COLOR_KEY, MAP_BG_COLOR_DEFAULT, MAP_BG_THEME, GRID_COLOR_KEY, GRID_COLOR_AUTO, SHOW_GRID_KEY,
  BG_FITS, useMapBgImage, setBgImage, clearBgImage, setBgFit, setBgDim, BgImageError, type BgFit,
  useOrgBackgrounds, shownBackground, BG_CHOICE_KEY, BG_CHOICE_DEFAULT,
} from '../../utils/mapBackground';
import { resolveColorHex } from '../../utils/cssVar';
import { ThemePicker } from './ThemePicker';
import { MapThemeField } from './MapThemeField';
import { GateExpiryField } from './GateExpiryField';
import { SigAgeField } from './SigAgeField';
import { MAP_THEMES_KEY } from '../../utils/themes';
import { AppearanceCode } from './AppearanceCode';
import { SettingsTransfer } from './SettingsTransfer';
import { HOME_COLOR_KEY, HOME_COLOR_DEFAULT, HERE_COLOR_KEY, HERE_COLOR_DEFAULT, HERE_PULSE_KEY, HERE_PULSE_DEFAULT, HERE_PULSES, normalisePulse, safeColor, HOME_SHAPE_KEY, HOME_SHAPE_DEFAULT, HOME_SHAPES, normaliseHomeShape } from '../../utils/mapMarkers';

// Single labelled checkbox row backed by useUserSetting so the on/off
// state syncs cross-device via users.ui_settings. Used by the Activity
// and Fleet sections — anywhere a section needs a row of plain on/off
// flags, this is the building block.
function SettingToggle({
  settingKey,
  label,
  defaultOn = true,
  invert = false,
  hint,
}: {
  settingKey: string;
  label: string;
  /** Shown on hover. */
  hint?: string;
  defaultOn?: boolean;
  /** The setting stores the opposite of the box (a "skip" flag shown as
   *  "ask"). defaultOn is then the box's default, not the setting's. */
  invert?: boolean;
}) {
  const [stored, setStored] = useUserSetting<boolean>(settingKey, invert ? !defaultOn : defaultOn);
  // Older values of a skip flag were the string "true".
  const value = (stored as unknown) === 'true' ? true : (stored as unknown) === 'false' ? false : !!stored;
  const enabled = invert ? !value : value;
  return (
    <label className="map-sidebar__row map-sidebar__toggle-row" title={hint}>
      <span className="map-sidebar__label">{label}</span>
      <input
        type="checkbox"
        className="map-sidebar__toggle-input"
        checked={enabled}
        onChange={(e) => setStored(invert ? !e.target.checked : e.target.checked)}
      />
    </label>
  );
}

// The seasonal theme's switch. Not a SettingToggle: where it starts depends on
// the pilot's colour theme (utils/seasonal.ts), so it follows that until set.
function SeasonalToggle({ label }: { label: string }) {
  const on = useSeasonalOn();
  const [, setOn] = useUserSetting<boolean | null>(SEASONAL_KEY, null);
  return (
    <label className="map-sidebar__row map-sidebar__toggle-row">
      <span className="map-sidebar__label">{label}</span>
      <input
        type="checkbox"
        className="map-sidebar__toggle-input"
        checked={on}
        onChange={(e) => setOn(e.target.checked)}
      />
    </label>
  );
}

// One event row in the Notifications grid: an event label with independent
// desktop + sound checkboxes, each backed by its own ui_settings key.
function NotifRow({ label, desktopKey, soundKey }: {
  label: string;
  desktopKey: string;
  soundKey: string;
}) {
  // Defaults come from NOTIFY_DEFAULTS, the same table the alerts read at fire
  // time. They used to be per-row props, which let a box render ticked for an
  // alert that was actually off.
  const [desktop, setDesktop] = useUserSetting<boolean>(desktopKey, notifyDefault(desktopKey));
  const [sound, setSound]     = useUserSetting<boolean>(soundKey, notifyDefault(soundKey));
  return (
    <div className="notif-grid__row">
      <span className="notif-grid__label">{label}</span>
      <input
        type="checkbox"
        className="map-sidebar__toggle-input"
        checked={desktop}
        onChange={(e) => setDesktop(e.target.checked)}
        aria-label={`${label} — desktop`}
      />
      <input
        type="checkbox"
        className="map-sidebar__toggle-input"
        checked={sound}
        onChange={(e) => setSound(e.target.checked)}
        aria-label={`${label} — sound`}
      />
    </div>
  );
}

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
  | null;

// Share permissions mirror the server's requireShareAdmin: alliance maps are
// alliance-admin-only, corp maps admin-only, personal maps owner-only. A
// personal map can now reach the user via a map_shares grant (sharedWithMe =
// true), in which case they're a recipient — not the owner — and must not see
// the share controls. Governs BOTH the public share-link and the per-entity
// share-grant sections, exactly as requireShareAdmin gates both server-side.
function canShareThisMap(
  user: { role?: Role } | null | undefined,
  isCorpMap: boolean,
  isAllianceMap: boolean,
  isMapOwner: boolean,
): boolean {
  if (!user) return false;
  const role = user.role ?? 'readonly';
  if (isAllianceMap) return isAllianceAdminRole(role);
  if (isCorpMap) return isAdminRole(role);
  return isMapOwner;
}

// Expiry windows offered to the share-link generator. Mirror the server's
// SHARE_EXPIRY_HOURS_ALLOWED — anything not on this list is rejected.
const SHARE_EXPIRY_OPTIONS: Array<{ hours: number; label: (t: TFunction) => string }> = [
  { hours: 1, label: (t) => t("units.hours", { count: 1 }) },
  { hours: 12, label: (t) => t("units.hours", { count: 12 }) },
  { hours: 24, label: (t) => t("units.days", { count: 1 }) },
  { hours: 72, label: (t) => t("units.days", { count: 3 }) },
  { hours: 168, label: (t) => t("units.weeks", { count: 1 }) },
];
const SHARE_EXPIRY_DEFAULT = 24;

function ShareSection() {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Toggle state. When there's no active link these are the seed values
  // sent to /share on create. When a link IS active they mirror the
  // map's persisted flags and flipping them sends a PATCH that updates
  // the live link without rotating the token. Defaults are FALSE so a
  // freshly-created link starts intel-free; the owner opts in per row.
  const activeFlags = !!map.shareToken;
  const effectiveSigs = activeFlags ? map.shareIncludeSigs === true : false;
  const effectiveBridges = activeFlags
    ? map.shareIncludeBridges === true
    : false;
  const effectiveNotes = activeFlags ? map.shareIncludeNotes === true : false;
  const effectiveStructures = activeFlags
    ? map.shareIncludeStructures === true
    : false;
  // These mirror the map's persisted share flags but are user-toggleable, so
  // they reset to the effective value whenever the map's flags change (link
  // created/changed) — via render-phase adjustment, not a syncing effect.
  const [includeSigs, setIncludeSigs] = useResettableState(effectiveSigs);
  const [includeBridges, setIncludeBridges] = useResettableState(effectiveBridges);
  const [includeNotes, setIncludeNotes] = useResettableState(effectiveNotes);
  const [includeStructures, setIncludeStructures] = useResettableState(effectiveStructures);
  // Expiry is generation-time only — it doesn't sync from the map state
  // because once a link exists its expiry is just shown as a countdown.
  const [expiryHours, setExpiryHours] = useState<number>(SHARE_EXPIRY_DEFAULT);

  // 1-minute heartbeat so the countdown label stays roughly accurate
  // without taxing the render loop. Hovering granularity isn't useful
  // for a 48-hour countdown anyway.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const expiresAt = map.shareExpiresAt
    ? new Date(map.shareExpiresAt).getTime()
    : 0;
  const isActive = !!map.shareToken && expiresAt > now;
  const url = isActive
    ? `${window.location.origin}/#/share/${map.shareToken}`
    : "";

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{
        token: string;
        url: string;
        expiresAt: string;
        includeSigs: boolean;
        includeBridges: boolean;
        includeNotes: boolean;
        includeStructures: boolean;
      }>(`/api/maps/${map.id}/share`, {
        method: "POST",
        body: JSON.stringify({
          includeSigs,
          includeBridges,
          includeNotes,
          includeStructures,
          expiryHours,
        }),
      });
      useMapStore.setState((s) => ({
        map: {
          ...s.map,
          shareToken: r.token,
          shareExpiresAt: r.expiresAt,
          shareIncludeSigs: r.includeSigs,
          shareIncludeBridges: r.includeBridges,
          shareIncludeNotes: r.includeNotes,
          shareIncludeStructures: r.includeStructures,
        },
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("mapSidebar.createShareFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/maps/${map.id}/share`, { method: "DELETE" });
      useMapStore.setState((s) => ({
        map: { ...s.map, shareToken: null, shareExpiresAt: null },
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("mapSidebar.revokeShareFailed"));
    } finally {
      setBusy(false);
    }
  }

  function copyUrl() {
    if (!url) return;
    navigator.clipboard.writeText(url).then(
      () => toast.success(t("mapSidebar.linkCopied")),
      () => toast.error(t("mapSidebar.copyFailed")),
    );
  }

  function formatRemaining(): string {
    return expiresIn(t, expiresAt - now);
  }

  // Update toggle state locally and, if a link is live, push a PATCH so
  // the same token starts returning the new payload shape next request.
  type TogglePatch = {
    includeSigs?: boolean;
    includeBridges?: boolean;
    includeNotes?: boolean;
    includeStructures?: boolean;
  };
  async function applyToggle(patch: TogglePatch) {
    if (patch.includeSigs !== undefined) setIncludeSigs(patch.includeSigs);
    if (patch.includeBridges !== undefined)
      setIncludeBridges(patch.includeBridges);
    if (patch.includeNotes !== undefined) setIncludeNotes(patch.includeNotes);
    if (patch.includeStructures !== undefined)
      setIncludeStructures(patch.includeStructures);
    if (!isActive) return;
    setError(null);
    try {
      await api(`/api/maps/${map.id}/share`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      useMapStore.setState((s) => ({
        map: {
          ...s.map,
          shareIncludeSigs: patch.includeSigs ?? s.map.shareIncludeSigs,
          shareIncludeBridges:
            patch.includeBridges ?? s.map.shareIncludeBridges,
          shareIncludeNotes: patch.includeNotes ?? s.map.shareIncludeNotes,
          shareIncludeStructures:
            patch.includeStructures ?? s.map.shareIncludeStructures,
        },
      }));
    } catch (e) {
      setError(
        e instanceof Error ? e.message : t("mapSidebar.updateShareFailed"),
      );
    }
  }

  return (
    <>
      <div className="map-sidebar__hint">
        {isActive
          ? t("mapSidebar.shareActiveHint")
          : t("mapSidebar.shareInactiveHint")}
      </div>

      {!isActive && (
        <div className="map-sidebar__row">
          <label className="map-sidebar__label" htmlFor="share-expiry">
            {t("mapSidebar.linkExpiresAfter")}
          </label>
          <Select
            id="share-expiry"
            value={String(expiryHours)}
            onChange={(v) => setExpiryHours(parseInt(v, 10))}
            options={SHARE_EXPIRY_OPTIONS.map((o) => ({
              value: String(o.hours),
              label: o.label(t),
            }))}
          />
        </div>
      )}

      <label className="map-sidebar__row map-sidebar__toggle-row">
        <span className="map-sidebar__label">{t("mapSidebar.includeSignatures")}</span>
        <input
          type="checkbox"
          className="map-sidebar__toggle-input"
          checked={includeSigs}
          onChange={(e) => applyToggle({ includeSigs: e.target.checked })}
        />
      </label>
      <label className="map-sidebar__row map-sidebar__toggle-row">
        <span className="map-sidebar__label">{t("mapSidebar.showJumpBridges")}</span>
        <input
          type="checkbox"
          className="map-sidebar__toggle-input"
          checked={includeBridges}
          onChange={(e) => applyToggle({ includeBridges: e.target.checked })}
        />
      </label>
      <label className="map-sidebar__row map-sidebar__toggle-row">
        <span className="map-sidebar__label">{t("mapSidebar.includeStructures")}</span>
        <input
          type="checkbox"
          className="map-sidebar__toggle-input"
          checked={includeStructures}
          onChange={(e) => applyToggle({ includeStructures: e.target.checked })}
        />
      </label>
      <label className="map-sidebar__row map-sidebar__toggle-row">
        <span className="map-sidebar__label">{t("mapSidebar.includeNotes")}</span>
        <input
          type="checkbox"
          className="map-sidebar__toggle-input"
          checked={includeNotes}
          onChange={(e) => applyToggle({ includeNotes: e.target.checked })}
        />
      </label>

      {isActive ? (
        <>
          <div className="map-sidebar__share-url" title={url}>
            {url}
          </div>
          <div className="map-sidebar__share-meta">{formatRemaining()}</div>
          <button
            className="map-sidebar__action"
            onClick={copyUrl}
            disabled={busy}
          >
            {t("mapSidebar.copyLink")}
          </button>
          <button
            className="map-sidebar__action"
            onClick={revoke}
            disabled={busy}
          >
            {busy ? t("mapSidebar.working") : t("mapSidebar.revoke")}
          </button>
        </>
      ) : (
        <button
          className="map-sidebar__action"
          onClick={generate}
          disabled={busy}
        >
          {busy ? t("mapSidebar.working") : t("mapSidebar.createShareLink")}
        </button>
      )}

      {error && (
        <div className="map-sidebar__hint map-sidebar__hint--error">
          {error}
        </div>
      )}
    </>
  );
}

// Merge entry point. Opens the merge modal, and — for full/admin members
// looking at a corp map — exposes the "allow as merge source" opt-in that
// lets that corp map be used as a merge source by the corp.
// Per-map opt-in for the server-side lazy WH-removal sweep. Mirrors the merge
// flags' optimistic-PATCH-with-revert pattern. Any editor can toggle it.
// Grace-period presets (hours) offered for how long an expired hole lingers
// before it's collapsed. 0.5 (30 min) is the default.
const COLLAPSE_GRACE_OPTIONS: Array<{ h: number; label: (t: TFunction) => string }> = [
  { h: 0,    label: (t) => t("mapSidebar.collapseGraceImmediate") },
  { h: 0.25, label: (t) => t("units.minutes", { count: 15 }) },
  { h: 0.5,  label: (t) => t("units.minutes", { count: 30 }) },
  { h: 1,    label: (t) => t("units.hours", { count: 1 }) },
  { h: 2,    label: (t) => t("units.hours", { count: 2 }) },
  { h: 4,    label: (t) => t("units.hours", { count: 4 }) },
];

function LazyWhSweepToggle() {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const enabled = !!map.lazyRemoveWormholes;
  const grace = map.collapseGraceHours ?? 0.5;
  const [saving, setSaving] = useState(false);

  function setInStore(patch: { lazyRemoveWormholes?: boolean; collapseGraceHours?: number }) {
    useMapStore.setState((s) => ({
      map: { ...s.map, ...patch },
      maps: s.maps.map((m) => (m.id === map.id ? { ...m, ...patch } : m)),
    }));
  }

  async function persist(
    patch: { lazyRemoveWormholes?: boolean; collapseGraceHours?: number },
    revert: { lazyRemoveWormholes?: boolean; collapseGraceHours?: number },
  ) {
    setSaving(true);
    setInStore(patch);
    try {
      await api(`/api/maps/${map.id}`, { method: "PATCH", body: JSON.stringify(patch) });
    } catch (e) {
      setInStore(revert);
      toast.error(e instanceof Error ? e.message : t("mapSidebar.updateSettingFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <label className="map-sidebar__row map-sidebar__toggle-row">
        <span className="map-sidebar__label">{t("mapSidebar.lazyRemoveWh")}</span>
        <input
          type="checkbox"
          className="map-sidebar__toggle-input"
          checked={enabled}
          disabled={saving}
          onChange={(e) => persist({ lazyRemoveWormholes: e.target.checked }, { lazyRemoveWormholes: enabled })}
        />
      </label>
      <div className="map-sidebar__hint">{t("mapSidebar.lazyRemoveWhHint")}</div>
      {/* Always shown for discoverability; only editable once auto-removal is on,
          since the grace period has no effect otherwise. */}
      <div className="map-sidebar__row">
        <label className="map-sidebar__label" htmlFor="collapse-grace">{t("mapSidebar.collapseGrace")}</label>
        <Select
          id="collapse-grace"
          value={String(grace)}
          disabled={!enabled || saving}
          onChange={(v) => persist({ collapseGraceHours: parseFloat(v) }, { collapseGraceHours: grace })}
          options={COLLAPSE_GRACE_OPTIONS.map((o) => ({
            value: String(o.h),
            label: o.label(t),
          }))}
        />
      </div>
      <div className="map-sidebar__hint">{t("mapSidebar.collapseGraceHint")}</div>
    </>
  );
}

// A corp/alliance map-level policy switch, e.g. "Don't track K-space" (no one on
// the map records K-space jumps, overriding each member's personal
// nexum.tracking.skipKspace) or cross-map sync. Only owner/admins may change
// one (alliance maps need the alliance admin role, corp maps an admin) --
// everyone else sees the current state read-only. Same optimistic
// PATCH-with-revert pattern as the lazy-sweep toggle.
function MapPolicyToggle({ field, label, hint }: {
  field: "skipKspace" | "crossMapSync";
  label: string;
  hint: string;
}) {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const { user } = useAuth();
  const enabled = !!map[field];
  const [saving, setSaving] = useState(false);

  const role = user?.role ?? "readonly";
  const canEdit = map.isAllianceMap ? isAllianceAdminRole(role) : isAdminRole(role);

  function setInStore(on: boolean) {
    useMapStore.setState((s) => ({
      map: { ...s.map, [field]: on },
      maps: s.maps.map((m) => (m.id === map.id ? { ...m, [field]: on } : m)),
    }));
  }

  async function persist(next: boolean) {
    setSaving(true);
    setInStore(next);
    try {
      await api(`/api/maps/${map.id}`, { method: "PATCH", body: JSON.stringify({ [field]: next }) });
    } catch (e) {
      setInStore(!next);
      toast.error(e instanceof Error ? e.message : t("mapSidebar.updateSettingFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <label className="map-sidebar__row map-sidebar__toggle-row">
        <span className="map-sidebar__label">{label}</span>
        <input
          type="checkbox"
          className="map-sidebar__toggle-input"
          checked={enabled}
          disabled={saving || !canEdit}
          onChange={(e) => persist(e.target.checked)}
        />
      </label>
      <div className="map-sidebar__hint">{hint}</div>
    </>
  );
}

// Per-map bookmark-name format. When set it overrides every user's own global
// format for holes on this map, so a group's bookmarks stay consistent. Blank
// clears the override (fall back to each user's global). Owner/admin-only (see
// the gate below); live-synced to other viewers via map.meta.
//
// In the sidebar this is just a trigger — the actual editor + token reference
// opens in its own modal (below), since the sidebar is too tight for both.
// True when the current user may manage this map's shared bookmark formats: the
// owner, or (on a shared corp/alliance map) a 'full'-control user or an admin —
// alliance-admin for alliance maps, admin for corp maps. 'full' and up can edit;
// shared personal maps stay owner-only. Mirrors the server gate on PATCH /maps.
function canEditMapBookmark(
  map: { isCorpMap?: boolean; isAllianceMap?: boolean },
  role: Role,
  isMapOwner: boolean,
): boolean {
  if (isMapOwner) return true;
  if (map.isAllianceMap) return role === "full" || isAllianceAdminRole(role);
  if (map.isCorpMap) return role === "full" || isAdminRole(role);
  return false;
}

// The shared bookmark section: only rendered for users who can edit it (so
// non-editors don't get an empty collapsible). Wraps the format trigger + modal.
function MapBookmarkSection({ sectionProps }: { sectionProps: { isOpen: boolean; onToggle: () => void } }) {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const { user } = useAuth();
  const isMapOwner = useIsMapOwner();
  if (!canEditMapBookmark(map, user?.role ?? "readonly", isMapOwner)) return null;
  return (
    <CollapsibleSection title={t("mapSidebar.sections.bookmarks")} {...sectionProps}>
      <MapBookmarkFormat />
      <MapChainNumbering />
    </CollapsibleSection>
  );
}

// Chain numbers ("L+1", utils/chainNumber.ts): a map setting, since the
// numbers go into bookmarks the whole corp shares. Same people as the formats.
function MapChainNumbering() {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const on = !!map.chainNumbering;
  const [saving, setSaving] = useState(false);

  function setInStore(v: boolean) {
    useMapStore.setState((s) => ({
      map: { ...s.map, chainNumbering: v },
      maps: s.maps.map((m) => (m.id === map.id ? { ...m, chainNumbering: v } : m)),
    }));
  }

  async function toggle(next: boolean) {
    setSaving(true);
    setInStore(next);
    try {
      await api(`/api/maps/${map.id}`, { method: "PATCH", body: JSON.stringify({ chainNumbering: next }) });
    } catch (e) {
      setInStore(!next);
      toast.error(e instanceof Error ? e.message : t("mapSidebar.updateSettingFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <label className="map-sidebar__row map-sidebar__toggle-row">
        <span className="map-sidebar__label">{t("chainNumber.toggle")}</span>
        <input type="checkbox" className="map-sidebar__toggle-input" checked={on} disabled={saving}
          onChange={(e) => void toggle(e.target.checked)} />
      </label>
      <div className="map-sidebar__hint">{t("chainNumber.hint")}</div>
      <ChainClearButtons mapId={map.id} />
    </>
  );
}

// Clear the chain numbers off the map, or put cleared ones back
// (utils/chainClear.ts). Turning numbering off keeps them, since they are in
// the pilots' bookmarks too. A selection clears from the map's right-click.
function ChainClearButtons({ mapId }: { mapId: string }) {
  const { t } = useTranslation();
  const anyNumbered = useMapStore((s) => s.map.systems.some((x) => !!x.chainLabel));
  const [counts, setCounts] = useState<ClearedCounts>({ last: 0, all: 0 });
  const [confirmAll, setConfirmAll] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    if (mapId) clearedChainCounts(mapId).then((c) => { if (live) setCounts(c); }).catch(() => {});
    const onChange = (e: Event) => setCounts((e as CustomEvent<ClearedCounts>).detail);
    window.addEventListener(CHAIN_CLEARED_EVENT, onChange);
    return () => { live = false; window.removeEventListener(CHAIN_CLEARED_EVENT, onChange); };
  }, [mapId]);

  async function run(fn: () => Promise<number>, done: (n: number) => string) {
    setBusy(true);
    try { toast.success(done(await fn())); }
    catch (e) { toast.error(e instanceof Error ? e.message : t("mapSidebar.updateSettingFailed")); }
    finally { setBusy(false); }
  }

  if (!anyNumbered && !counts.all) return null;
  return (
    <div className="map-sidebar__chain-clear">
      {anyNumbered && (
        <button type="button" className="map-sidebar__action" disabled={busy} onClick={() => setConfirmAll(true)}>
          {t("chainNumber.clearAll")}
        </button>
      )}
      {counts.last > 0 && (
        <button type="button" className="map-sidebar__action" disabled={busy}
          onClick={() => void run(() => restoreChainNumbers(mapId, "last"), (n) => t("chainNumber.restored", { count: n }))}>
          {t("chainNumber.restoreLast", { count: counts.last })}
        </button>
      )}
      {counts.all > counts.last && (
        <button type="button" className="map-sidebar__action" disabled={busy}
          onClick={() => void run(() => restoreChainNumbers(mapId, "all"), (n) => t("chainNumber.restored", { count: n }))}>
          {t("chainNumber.restoreAll", { count: counts.all })}
        </button>
      )}
      {confirmAll && (
        <ConfirmModal
          message={t("chainNumber.clearAllConfirm")}
          confirmLabel={t("chainNumber.clearAll")}
          danger
          showDontAskAgain={false}
          onCancel={() => setConfirmAll(false)}
          onConfirm={() => {
            setConfirmAll(false);
            void run(() => clearChainNumbers(mapId), (n) => t("chainNumber.cleared", { count: n }));
          }}
        />
      )}
    </div>
  );
}

function MapBookmarkFormat() {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const [open, setOpen] = useState(false);

  const current = map.bookmarkFormat?.trim();
  return (
    <div className="map-sidebar__field">
      <label className="map-sidebar__label">{t("mapSidebar.mapBookmark")}</label>
      <button
        type="button"
        className="map-sidebar__select map-sidebar__select--full map-sidebar__bookmark-trigger"
        onClick={() => setOpen(true)}
      >
        <span className={current ? undefined : "map-sidebar__bookmark-trigger--empty"}>
          {current || t("mapSidebar.mapBookmarkPlaceholder")}
        </span>
      </button>
      {open && <MapBookmarkFormatModal onClose={() => setOpen(false)} />}
    </div>
  );
}

// The format editor + token reference, in its own modal so the sidebar stays
// compact. Same optimistic-PATCH-with-revert as before; commits on blur and on
// close (idempotent — a no-op when unchanged).
function MapBookmarkFormatModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const [value, setValue] = useResettableState(map.bookmarkFormat ?? "");
  const [siteValue, setSiteValue] = useResettableState(map.siteBookmarkFormat ?? "");
  const [saving, setSaving] = useState(false);

  // One PATCH field per format; the store keeps both keys in sync. `field` is the
  // API/store key, `col` selects which map property to read the previous value.
  function setInStore(field: "bookmarkFormat" | "siteBookmarkFormat", v: string | null) {
    useMapStore.setState((s) => ({
      map: { ...s.map, [field]: v },
      maps: s.maps.map((m) => (m.id === map.id ? { ...m, [field]: v } : m)),
    }));
  }

  async function commitField(
    field: "bookmarkFormat" | "siteBookmarkFormat",
    raw: string,
    setLocal: (v: string) => void,
  ) {
    const trimmed = raw.trim();
    const next = trimmed === "" ? null : trimmed;
    const prev = (map[field] ?? null) as string | null;
    if (next === prev) return;
    setSaving(true);
    setInStore(field, next);
    try {
      await api(`/api/maps/${map.id}`, { method: "PATCH", body: JSON.stringify({ [field]: next }) });
    } catch (e) {
      setInStore(field, prev);
      setLocal(prev ?? "");
      toast.error(e instanceof Error ? e.message : t("mapSidebar.updateSettingFailed"));
    } finally {
      setSaving(false);
    }
  }

  const commitWh   = () => commitField("bookmarkFormat", value, setValue);
  const commitSite = () => commitField("siteBookmarkFormat", siteValue, setSiteValue);

  // Save both (optimistically) then close; each commit is a no-op when unchanged.
  function close() { void commitWh(); void commitSite(); onClose(); }

  // Portal to <body> so the fixed overlay isn't trapped by the sidebar's
  // transform/stacking context (which would pin it inside the sidebar).
  return createPortal(
    <div className="modal-overlay" onClick={close}>
      <div className="modal bookmark-fmt-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal__header">
          <h2 className="modal__title">{t("mapSidebar.mapBookmark")}</h2>
          <button type="button" className="icon-btn" onClick={close} aria-label={t("actions.close")}>✕</button>
        </div>
        <div className="modal__body">
          <p className="map-sidebar__help">{t("mapSidebar.mapBookmarkHelp")}</p>

          <label className="map-sidebar__label">{t("mapSidebar.mapBookmarkWh")}</label>
          <input
            className="map-sidebar__select map-sidebar__select--full"
            type="text"
            spellCheck={false}
            autoFocus
            value={value}
            disabled={saving}
            placeholder={t("mapSidebar.mapBookmarkPlaceholder")}
            onChange={(e) => setValue(e.target.value)}
            onBlur={commitWh}
            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          />
          <ul className="map-sidebar__tokens">
            {BOOKMARK_TOKENS.map((b) => (
              <li key={b.token}><code>{b.token}</code> - {b.desc}</li>
            ))}
          </ul>

          <label className="map-sidebar__label">{t("mapSidebar.mapBookmarkSite")}</label>
          <input
            className="map-sidebar__select map-sidebar__select--full"
            type="text"
            spellCheck={false}
            value={siteValue}
            disabled={saving}
            placeholder={t("mapSidebar.mapBookmarkPlaceholder")}
            onChange={(e) => setSiteValue(e.target.value)}
            onBlur={commitSite}
            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          />
          <ul className="map-sidebar__tokens">
            {SITE_BOOKMARK_TOKENS.map((b) => (
              <li key={b.token}><code>{b.token}</code> - {b.desc}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function MergeSection() {
  const { t } = useTranslation();
  const map = useMapStore((s) => s.map);
  const { user } = useAuth();
  const role = user?.role ?? "readonly";
  const isCorpMap = !!map.isCorpMap;
  const canToggleSource = isCorpMap && (role === "full" || isAdminRole(role));

  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // Read straight from the store (no mirrored local state) so switching maps
  // always shows the right value, and toggle optimistically + revert on error.
  const allowSource = !!map.allowAsMergeSource;
  const allowDestination = !!map.allowAsMergeDestination;

  function setFlagInStore(field: "allowAsMergeSource" | "allowAsMergeDestination", value: boolean) {
    useMapStore.setState((s) => ({
      map: { ...s.map, [field]: value },
      maps: s.maps.map((m) => (m.id === map.id ? { ...m, [field]: value } : m)),
    }));
  }

  async function toggleFlag(field: "allowAsMergeSource" | "allowAsMergeDestination", next: boolean) {
    setSaving(true);
    setFlagInStore(field, next);
    try {
      await api(`/api/maps/${map.id}`, {
        method: "PATCH",
        body: JSON.stringify({ [field]: next }),
      });
    } catch (e) {
      setFlagInStore(field, !next);
      toast.error(e instanceof Error ? e.message : t("mapSidebar.updateSettingFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="map-sidebar__hint">
        {t("mapSidebar.mergeHint")}
      </div>
      <button
        className="map-sidebar__action"
        onClick={() => setOpen(true)}
      >
        {t("mapSidebar.mergeButton")}
      </button>

      {canToggleSource && (
        <>
          <label className="map-sidebar__row map-sidebar__toggle-row">
            <span className="map-sidebar__label">{t("mapSidebar.allowMergeSource")}</span>
            <input
              type="checkbox"
              className="map-sidebar__toggle-input"
              checked={allowSource}
              disabled={saving}
              onChange={(e) => toggleFlag("allowAsMergeSource", e.target.checked)}
            />
          </label>
          <label className="map-sidebar__row map-sidebar__toggle-row">
            <span className="map-sidebar__label">{t("mapSidebar.allowMergeDest")}</span>
            <input
              type="checkbox"
              className="map-sidebar__toggle-input"
              checked={allowDestination}
              disabled={saving}
              onChange={(e) => toggleFlag("allowAsMergeDestination", e.target.checked)}
            />
          </label>
          <div className="map-sidebar__hint">
            <Trans i18nKey="mapSidebar.mergeFlagHint" />
          </div>
        </>
      )}

      {open && <MergeMapModal onClose={() => setOpen(false)} />}
    </>
  );
}

export function MapSidebar() {
  const { t } = useTranslation();
  const importInputRef = useRef<HTMLInputElement>(null);
  const wandererInputRef = useRef<HTMLInputElement>(null);
  const pathfinderInputRef = useRef<HTMLInputElement>(null);
  const [threshold, setThreshold] = useProximityThreshold();
  const [staleHours, setStaleHours] = useStaleThreshold();
  // Single source of truth for which section is expanded. Defaults to
  // Map Options so first-load users see something useful immediately.
  const [openSection, setOpenSection] = useUserSetting<SectionId>(
    "nexum.mapSidebar.openSection",
    "mapControls",
  );
  // Parallel columns in the system panel's pane stack. Read here and in
  // SystemPanel from the same key.
  const [panelColumns, setPanelColumns] = useUserSetting<number>('nexum.systemPanel.columns', 1);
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
  const notifPermission = useNotificationPermission();
  const { user } = useAuth();
  const isCorpMap = useMapStore((s) => !!s.map.isCorpMap);
  const isAllianceMap = useMapStore((s) => !!s.map.isAllianceMap);
  const isMapOwner = useIsMapOwner();
  // Per-entity share grants work on any map scope now; who may manage them
  // mirrors the server's requireShareAdmin (owner for personal, corp/alliance
  // admin for org maps). Hide the section for anyone else so it never suggests
  // an action the server would reject.
  const canManageShareGrants = canShareThisMap(user, isCorpMap, isAllianceMap, isMapOwner);
  // The map's colour theme answers to the same people as its shared bookmark
  // formats (the server gates both alike).
  const canEditMapTheme = canEditMapBookmark({ isCorpMap, isAllianceMap }, user?.role ?? "readonly", isMapOwner);
  // The audit log answers to the same people as sharing (requireMapAdmin on
  // the server): the owner, or the corp/alliance admins of an org map.
  const canViewAudit = canManageShareGrants;
  const auditMapId = useMapStore((s) => s.map.id);
  const auditMapName = useMapStore((s) => s.map.name);
  const [auditOpen, setAuditOpen] = useState(false);
  // Sending a destination to several characters only means anything with
  // more than one on the account.
  const hasAlts = useAccountLocations().byChar.size > 0;
  const [waypointSendTo, setWaypointSendTo] = useUserSetting<WaypointSendTo>(WAYPOINT_SEND_TO_KEY, "me");
  // The map-management buttons (optimize / spread / JSON / PNG / stale fade)
  // are hidden only when a readonly user is looking at a corp map. On their
  // own personal map a readonly user still owns the layout and can use the
  // full toolkit.
  const hideTopologyTools = user?.role === "readonly" && isCorpMap;

  function requestNotifPermission() {
    if (typeof Notification === "undefined") return;
    Notification.requestPermission().finally(() => notifyPermissionChanged());
  }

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

  const maps = useMapStore((s) => s.maps);
  const maxMaps = useMapStore((s) => s.maxMaps);
  const snapToGrid = useMapStore((s) => s.snapToGrid);
  const setSnapToGrid = useMapStore((s) => s.setSnapToGrid);
  const [snapGridStyle, setSnapGridStyle] = useUserSetting<"lines" | "dots">("nexum.snapGridStyle", "lines");
  const [pushApart, setPushApart] = useUserSetting<boolean>(PUSH_APART_KEY, false);
  const compactMode = useMapStore((s) => s.compactMode);
  const panelSideBySide = useMapStore((s) => s.panelSideBySide);
  const [exitsMinSec, setExitsMinSec] = useUserSetting<number>(EXITS_MIN_SECURITY_KEY, EXITS_MIN_SECURITY_DEFAULT);
  const [killsFilter, setKillsFilter] = useUserSetting<KillsFilter>(KILLS_FILTER_KEY, KILLS_FILTER_DEFAULT);
  const [alertVolume, setAlertVolume] = useUserSetting<number>(ALERT_VOLUME_KEY, ALERT_VOLUME_DEFAULT);
  const [soundsOn, setSoundsOn] = useUserSetting<boolean>(SOUNDS_ON_KEY, true);
  // Intel's sound (desktop app): which one, set here with the other alerts.
  const [intelSoundName, setIntelSoundName] = useUserSetting<string>(INTEL_SOUND_NAME_KEY, DEFAULT_INTEL_SOUND);
  const setPanelSideBySide = useMapStore((s) => s.setPanelSideBySide);
  const setCompactMode = useMapStore((s) => s.setCompactMode);
  const showMinimap = useMapStore((s) => s.showMinimap);
  const setShowMinimap = useMapStore((s) => s.setShowMinimap);
  const [minimapPosition, setMinimapPosition] = useMinimapPosition();
  const [placement, setPlacement] = useUserSetting<string>("nexum.map.placement", "east");
  const [placementPattern, setPlacementPattern] = useUserSetting<string>(PLACEMENT_PATTERN_KEY, "clockwise");
  const [placeByStars, setPlaceByStars] = useUserSetting<boolean>(PLACE_BY_STARS_KEY, true);
  // The active map sets its own layout, which wins over these.
  const mapLayoutPattern = useMapStore((s) => s.map.placementPattern || null);
  const mapLayoutDirection = useMapStore((s) => s.map.placementDirection ?? "east");
  const [colorVision, setColorVision] = useUserSetting<string>("nexum.a11y.colorVision", "off");
  const [homeColor, setHomeColor] = useUserSetting<string>(HOME_COLOR_KEY, HOME_COLOR_DEFAULT);
  const [hereColor, setHereColor] = useUserSetting<string>(HERE_COLOR_KEY, HERE_COLOR_DEFAULT);
  const [mapBgColor, setMapBgColor] = useUserSetting<string>(MAP_BG_COLOR_KEY, MAP_BG_COLOR_DEFAULT);
  const [gridColor, setGridColor] = useUserSetting<string>(GRID_COLOR_KEY, "");
  const [showGrid, setShowGrid] = useUserSetting<boolean>(SHOW_GRID_KEY, true);
  const bgImage = useMapBgImage();
  const orgBackgrounds = useOrgBackgrounds();
  const [bgChoice, setBgChoice] = useUserSetting<string>(BG_CHOICE_KEY, BG_CHOICE_DEFAULT);
  const anyBgShown = !!shownBackground(bgImage.url, bgChoice, orgBackgrounds.backgrounds);
  const orgBgName = (b: { name: string }, i: number) => b.name || t("mapSidebar.orgBgUnnamed", { n: i + 1 });
  const orgDefaultBg = orgBackgrounds.backgrounds.findIndex((b) => b.isDefault);
  const bgFileRef = useRef<HTMLInputElement>(null);
  const pickBgImage = (file: File | undefined) => {
    if (!file) return;
    setBgImage(file).catch((err: unknown) => {
      toast.error(t(err instanceof BgImageError && err.reason === "tooBig" ? "mapSidebar.bgImageTooBig" : "mapSidebar.bgImageFailed"));
    });
  };
  const [homeShape, setHomeShape] = useUserSetting<string>(HOME_SHAPE_KEY, HOME_SHAPE_DEFAULT);
  const [herePulse, setHerePulse] = useUserSetting<string>(HERE_PULSE_KEY, HERE_PULSE_DEFAULT);
  const [sigBookmarkFmt, setSigBookmarkFmt] = useUserSetting<string>("nexum.sig.bookmarkFormat", DEFAULT_BOOKMARK_FORMAT);
  const [siteBookmarkFmt, setSiteBookmarkFmt] = useUserSetting<string>("nexum.sig.siteBookmarkFormat", DEFAULT_SITE_BOOKMARK_FORMAT);
  const [k162BookmarkFmt, setK162BookmarkFmt] = useUserSetting<string>(K162_BOOKMARK_FORMAT_KEY, "");
  const uniformSize = useMapStore((s) => s.uniformSize);
  const setUniformSize = useMapStore((s) => s.setUniformSize);
  const showStatics = useMapStore((s) => s.showStatics);
  const setShowStatics = useMapStore((s) => s.setShowStatics);
  const [showUndivedWh, setShowUndivedWh] = useUserSetting<boolean>('nexum.map.showUndivedWh', true);
  const [showRegionBorders, setShowRegionBorders] = useUserSetting<boolean>('nexum.map.showRegionBorders', false);
  const easyConnect = useMapStore((s) => s.easyConnect);
  const setEasyConnect = useMapStore((s) => s.setEasyConnect);
  const mapOptionsOpen = useMapStore((s) => s.mapOptionsOpen);
  const setMapOptionsOpen = useMapStore((s) => s.setMapOptionsOpen);
  // Settings registers last, so with both open Escape closes the dialog first.
  useEscapeClose(() => setMapOptionsOpen(false), mapOptionsOpen);
  useEscapeClose(closeSettings, settingsOpen);
  const edgeStyle = useMapStore((s) => s.edgeStyle);
  const setEdgeStyle = useMapStore((s) => s.setEdgeStyle);
  const connectionThickness = useMapStore((s) => s.connectionThickness);
  const [connInfo, setConnInfo] = useUserSetting<ConnInfoMode>(CONN_INFO_KEY, "full");
  const setConnectionThickness = useMapStore((s) => s.setConnectionThickness);
  const routeMode = useMapStore((s) => s.routeMode);
  const setRouteMode = useMapStore((s) => s.setRouteMode);
  const [dangerWeight, setDangerWeight] = useUserSetting<number>(ROUTE_DANGER_WEIGHT_KEY, DANGER_WEIGHT_DEFAULT);
  const uiZoom = useMapStore((s) => s.uiZoom);
  const [density, setDensity] = useUserSetting<Density>('nexum.ui.density', 'comfortable');
  const setUiZoom = useMapStore((s) => s.setUiZoom);
  const optimizeConnections = useMapStore((s) => s.optimizeConnections);
  const requestAutoLayout = useMapStore((s) => s.requestAutoLayout);
  const connectionCount = useMapStore((s) => s.map.connections.length);
  const systemCount = useMapStore((s) => s.map.systems.length);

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

  return (
    <div className={`map-sidebar${mapOptionsOpen ? " map-sidebar--open" : ""}`}>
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

        <CollapsibleSection title={t("mapSidebar.sections.mapControls")} {...sectionProps("mapControls")}>
          {/* This map's colours, for everyone on it: editors only. */}
          {canEditMapTheme && <MapThemeField />}
          {canEditMapTheme && <GateExpiryField />}
          {canEditMapTheme && <SigAgeField />}
          {/* The map's own layout (for everyone on it): editors only. */}
          {!hideTopologyTools && <MapLayoutSettings />}
          <SettingToggle
            settingKey="nexum.map.centerOnJump"
            label={t("mapSidebar.centerOnJump")}
            defaultOn={true}
          />
          <SettingToggle
            settingKey="nexum.map.followAnyJump"
            label={t("mapSidebar.followAnyJump")}
            hint={t("mapSidebar.followAnyJumpHint")}
            defaultOn={false}
          />
          <SettingToggle
            settingKey="nexum.map.centerOnSelect"
            label={t("mapSidebar.centerOnSelect")}
            defaultOn={true}
          />
          <SettingToggle
            settingKey="nexum.map.invertZoom"
            label={t("mapSidebar.invertZoom")}
            defaultOn={false}
          />
          <SettingToggle
            settingKey={ROUTE_LINKS_KEY}
            label={t("mapSidebar.routeLinks")}
            defaultOn={false}
          />
          {isCorpMap || isAllianceMap ? (
            // Org maps opt in per map (set by admins), and only sync with the
            // same corp's / alliance's other opted-in maps.
            <MapPolicyToggle
              field="crossMapSync"
              label={t("mapSidebar.crossMapSyncOrg")}
              hint={t(isAllianceMap ? "mapSidebar.crossMapSyncAllianceHelp" : "mapSidebar.crossMapSyncCorpHelp")}
            />
          ) : (
            <>
              <SettingToggle
                settingKey="nexum.crossMapSync"
                label={t("mapSidebar.crossMapSync")}
                defaultOn={false}
              />
              <p className="map-sidebar__help">{t("mapSidebar.crossMapSyncHelp")}</p>
            </>
          )}
        </CollapsibleSection>

        <CollapsibleSection
          title={t("mapSidebar.sections.systemOptions")}
          {...sectionProps("systemOptions")}
        >
          {/* Where the docked panel sits: beneath the map (default) or beside
              it. The workspace sidebar has its own left/right control and is
              unaffected. */}
          <div className="map-sidebar__row">
            <label className="map-sidebar__label">{t("mapSidebar.panelLayout")}</label>
            <button
              className={`toolbar__toggle${panelSideBySide ? " toolbar__toggle--on" : ""}`}
              onClick={() => setPanelSideBySide(!panelSideBySide)}
              aria-pressed={panelSideBySide}
              data-tooltip={t("mapSidebar.panelLayoutTooltip")}
            >
              {panelSideBySide ? t("mapSidebar.panelBeside") : t("mapSidebar.panelBelow")}
            </button>
          </div>

          {/* Split the pane stack into parallel columns, so notes or killboard
              can sit BESIDE signatures rather than below them. Only offered in
              the below-the-map layout: the beside layout is a narrow strip and
              splitting it would leave both halves unreadable. */}
          {!panelSideBySide && (
            <div className="map-sidebar__row">
              <label className="map-sidebar__label">{t("mapSidebar.panelColumns")}</label>
              <div
                className="map-sidebar__btn-group map-sidebar__btn-group--inline"
                data-tooltip={t("mapSidebar.panelColumnsTooltip")}
              >
                {[1, 2, 3].map((n) => (
                  <button
                    key={n}
                    className={`toolbar__toggle${panelColumns === n ? " toolbar__toggle--on" : ""}`}
                    onClick={() => setPanelColumns(n)}
                    aria-pressed={panelColumns === n}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="map-sidebar__row">
            <label className="map-sidebar__label">{t("mapSidebar.compact")}</label>
            <button
              className={`toolbar__toggle${compactMode ? " toolbar__toggle--on" : ""}`}
              onClick={() => setCompactMode(!compactMode)}
              aria-pressed={compactMode}
            >
              {compactMode ? t("actions.on") : t("actions.off")}
            </button>
          </div>

          <div className="map-sidebar__row">
            <label className="map-sidebar__label">{t("mapSidebar.uniformSize")}</label>
            <button
              className={`toolbar__toggle${uniformSize ? " toolbar__toggle--on" : ""}`}
              onClick={() => setUniformSize(!uniformSize)}
              aria-pressed={uniformSize}
            >
              {uniformSize ? t("actions.on") : t("actions.off")}
            </button>
          </div>

          <div className="map-sidebar__row">
            <label className="map-sidebar__label">{t("mapSidebar.showStaticWhs")}</label>
            <button
              className={`toolbar__toggle${showStatics ? " toolbar__toggle--on" : ""}`}
              onClick={() => setShowStatics(!showStatics)}
              aria-pressed={showStatics}
            >
              {showStatics ? t("actions.on") : t("actions.off")}
            </button>
          </div>

          <div className="map-sidebar__row">
            <label className="map-sidebar__label">{t("mapSidebar.showUndivedWhs")}</label>
            <button
              className={`toolbar__toggle${showUndivedWh ? " toolbar__toggle--on" : ""}`}
              onClick={() => setShowUndivedWh(!showUndivedWh)}
              aria-pressed={showUndivedWh}
            >
              {showUndivedWh ? t("actions.on") : t("actions.off")}
            </button>
          </div>

          <div className="map-sidebar__row">
            <label className="map-sidebar__label">{t("mapSidebar.showRegionBorders")}</label>
            <button
              className={`toolbar__toggle${showRegionBorders ? " toolbar__toggle--on" : ""}`}
              onClick={() => setShowRegionBorders(!showRegionBorders)}
              aria-pressed={showRegionBorders}
              data-tooltip={t("mapSidebar.showRegionBordersTooltip")}
            >
              {showRegionBorders ? t("actions.on") : t("actions.off")}
            </button>
          </div>

          <div className="map-sidebar__row">
            <label className="map-sidebar__label">{t("mapSidebar.easyConnect")}</label>
            <button
              className={`toolbar__toggle${easyConnect ? " toolbar__toggle--on" : ""}`}
              onClick={() => setEasyConnect(!easyConnect)}
              aria-pressed={easyConnect}
            >
              {easyConnect ? t("actions.on") : t("actions.off")}
            </button>
          </div>

          <CustomIntelBlock />
        </CollapsibleSection>

        <CollapsibleSection
          title={t("mapSidebar.sections.contentFilter")}
          {...sectionProps("contentFilter")}
        >
          <ContentFilterBlock />
        </CollapsibleSection>

        <CollapsibleSection
          title={t("mapSidebar.sections.connections")}
          {...sectionProps("connections")}
        >
          <div className="map-sidebar__label">{t("mapSidebar.connectionStyle")}</div>
          <div className="map-sidebar__btn-group">
            {(
              [
                { value: "bezier", label: t("mapSidebar.edgeStyle.bezier") },
                { value: "straight", label: t("mapSidebar.edgeStyle.straight") },
                { value: "smoothstep", label: t("mapSidebar.edgeStyle.smoothstep") },
              ] as const
            ).map(({ value, label }) => (
              <button
                key={value}
                className={`map-sidebar__btn-group-item${edgeStyle === value ? " map-sidebar__btn-group-item--active" : ""}`}
                onClick={() => setEdgeStyle(value)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="map-sidebar__row">
            <label
              className="map-sidebar__label"
              htmlFor="connection-thickness"
            >
              {t("mapSidebar.connectionThickness")}
            </label>
            <Select
              id="connection-thickness"
              value={connectionThickness}
              onChange={(v) =>
                setConnectionThickness(
                  v as "thin" | "standard" | "thick" | "extra",
                )
              }
              options={[
                { value: "thin", label: t("mapSidebar.thickness.thin") },
                { value: "standard", label: t("mapSidebar.thickness.standard") },
                { value: "thick", label: t("mapSidebar.thickness.thick") },
                { value: "extra", label: t("mapSidebar.thickness.extra") },
              ]}
            />
          </div>

          <div className="map-sidebar__row">
            <label className="map-sidebar__label" htmlFor="connection-info">
              {t("mapSidebar.connInfo")}
            </label>
            <Select
              id="connection-info"
              value={connInfo}
              onChange={(v) => setConnInfo(v as ConnInfoMode)}
              options={[
                { value: "full", label: t("mapSidebar.connInfoFull") },
                { value: "folded", label: t("mapSidebar.connInfoFolded") },
              ]}
            />
          </div>

          <SettingToggle
            settingKey={LINK_SIG_IDS_KEY}
            label={t("mapSidebar.linkSigIds")}
          />

          {!hideTopologyTools && (
            <>
              <button
                className="map-sidebar__action"
                onClick={optimizeConnections}
                disabled={connectionCount === 0}
              >
                {t("mapSidebar.optimizeConnections")}
              </button>
              <button
                className="map-sidebar__action"
                onClick={requestAutoLayout}
                disabled={systemCount < 2}
                data-tooltip={t("mapSidebar.spreadNodesTooltip")}
              >
                {t("mapSidebar.spreadNodes")}
              </button>
              <button
                className="map-sidebar__action"
                onClick={reclassifyGates}
                disabled={connectionCount === 0 || reclassifying}
                data-tooltip={t("mapSidebar.reclassifyGatesTooltip")}
              >
                {reclassifying ? t("mapSidebar.reclassifyGatesBusy") : t("mapSidebar.reclassifyGates")}
              </button>
              <button
                className="map-sidebar__action"
                onClick={tidyLayout}
                disabled={systemCount < 2 || tidyingLayout}
                data-tooltip={t("mapSidebar.tidyLayoutTooltip")}
              >
                {tidyingLayout ? t("mapSidebar.tidyLayoutBusy") : t("mapSidebar.tidyLayout")}
              </button>
              <button
                className="map-sidebar__action"
                onClick={untangleLayout}
                disabled={systemCount < 2 || untangling}
                data-tooltip={t("mapSidebar.untangleLayoutTooltip")}
              >
                {untangling ? t("mapSidebar.untangleLayoutBusy") : t("mapSidebar.untangleLayout")}
              </button>
              <LazyWhSweepToggle />
            </>
          )}

          <FlagPresetsBlock />
        </CollapsibleSection>

        {/* Shared bookmark formats (wormhole + relic/data/gas) for this map.
            Its own section since it's no longer wormhole-only; renders nothing
            for users who can't manage the shared policy. */}
        <MapBookmarkSection sectionProps={sectionProps("bookmarks")} />

        <CollapsibleSection title={t("mapSidebar.sections.tracking")} {...sectionProps("tracking")}>
          {isCorpMap || isAllianceMap ? (
            // Corp/alliance maps use a map-level policy that overrides everyone's
            // personal K-space setting while they're on this map.
            <MapPolicyToggle
              field="skipKspace"
              label={t("mapSidebar.corpSkipKspace")}
              hint={t("mapSidebar.corpSkipKspaceHint")}
            />
          ) : (
            <>
              <SettingToggle
                settingKey="nexum.tracking.skipKspace"
                label={t("mapSidebar.skipKspace")}
                defaultOn={false}
              />
              <div className="map-sidebar__hint">{t("mapSidebar.skipKspaceHint")}</div>
            </>
          )}
          {/* Separate from "track jumps": that one decides whether the map GROWS
              as you fly, this one decides whether other people looking at the map
              can see where you are. Someone who turns tracking off to stop
              cluttering a map hasn't asked to disappear from their corp, so the
              two stay independent. Your own you-are-here dot is unaffected. */}
          <SettingToggle
            settingKey="nexum.presence.hidden"
            label={t("mapSidebar.hidePresence")}
            defaultOn={false}
          />
          <div className="map-sidebar__hint">{t("mapSidebar.hidePresenceHint")}</div>
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.route")} {...sectionProps("route")} titleOnly>
          <div className="map-sidebar__row">
            <label className="map-sidebar__label" htmlFor="route-mode">
              {t("mapSidebar.routePreference")}
            </label>
            <Select
              id="route-mode"
              value={routeMode}
              onChange={(v) => setRouteMode(v as "shortest" | "secure" | "safer")}
              options={[
                { value: "shortest", label: t("mapSidebar.routeShortest") },
                { value: "secure", label: t("mapSidebar.routeSecure") },
                { value: "safer", label: t("mapSidebar.routeSafer") },
              ]}
            />
          </div>
          {routeMode === "safer" && (
            <div className="map-sidebar__row" data-tooltip={t("routePlanner.strictnessHint", { count: cleanDangerWeight(dangerWeight) })}>
              <label className="map-sidebar__label" htmlFor="route-danger">{t("routePlanner.strictness")}</label>
              <div className="map-sidebar__danger">
                <input id="route-danger" type="range" min={1} max={10} step={1} value={cleanDangerWeight(dangerWeight)} onChange={(e) => setDangerWeight(Number(e.target.value))} />
                <span className="map-sidebar__danger-value">{cleanDangerWeight(dangerWeight)}</span>
              </div>
            </div>
          )}
          <p className="map-sidebar__hint">
            {t("mapSidebar.routeHint")}
            {routeMode === "safer" && <> {t("mapSidebar.routeSaferHint")}</>}
          </p>
          <SettingToggle
            settingKey="nexum.route.includeThera"
            label={t("mapSidebar.routeIncludeThera")}
            defaultOn={false}
          />
          <SettingToggle
            settingKey="nexum.route.includeTurnur"
            label={t("mapSidebar.routeIncludeTurnur")}
            defaultOn={false}
          />
          <SettingToggle
            settingKey="nexum.route.includeWormholes"
            label={t("mapSidebar.routeIncludeWormholes")}
            defaultOn={false}
          />
          <SettingToggle
            settingKey="nexum.route.includeAnsiblex"
            label={t("mapSidebar.routeIncludeAnsiblex")}
            defaultOn={false}
          />
          <SettingToggle
            settingKey="nexum.route.avoidEol"
            label={t("mapSidebar.routeAvoidEol")}
            defaultOn={false}
          />
          <p className="map-sidebar__hint">
            {t("mapSidebar.routeShortcutNote")}
          </p>
          <RouteAvoidList />
          {hasAlts && (
            <>
              <div className="map-sidebar__row">
                <label className="map-sidebar__label" htmlFor="waypoint-send-to">
                  {t("mapSidebar.waypointSendTo")}
                </label>
                <Select
                  id="waypoint-send-to"
                  value={waypointSendTo}
                  onChange={(v) => setWaypointSendTo(v as WaypointSendTo)}
                  options={[
                    { value: "me", label: t("mapSidebar.waypointSendToMe") },
                    { value: "allOnline", label: t("mapSidebar.waypointSendToAllOnline") },
                  ]}
                />
              </div>
              <p className="map-sidebar__hint">{t("mapSidebar.waypointSendToHint")}</p>
            </>
          )}
        </CollapsibleSection>


        <CollapsibleSection title={t("mapSidebar.sections.jumpRange")} {...sectionProps("jumpRange")} titleOnly>
          <JumpRangePane />
        </CollapsibleSection>

        <CollapsibleSection
          title={t("mapSidebar.sections.proximityAlerts")}
          {...sectionProps("proximityAlerts")}
        >
          <div className="map-sidebar__hint">
            {t("mapSidebar.proximityHint")}
          </div>
          <div className="map-sidebar__row">
            <label className="map-sidebar__label" htmlFor="proximity-threshold">
              {t("mapSidebar.threshold")}
            </label>
            <Select
              id="proximity-threshold"
              value={String(threshold)}
              onChange={(v) => setThreshold(parseInt(v, 10))}
              options={[
                { value: "0", label: t("mapSidebar.proximityInSystem") },
                { value: "1", label: t("mapSidebar.proximityLe", { count: 1 }) },
                { value: "2", label: t("mapSidebar.proximityLe", { count: 2 }) },
                { value: "3", label: t("mapSidebar.proximityLe", { count: 3 }) },
                { value: "4", label: t("mapSidebar.proximityLe", { count: 4 }) },
                ...[5, 6, 7, 8, 9, 10].map((n) => ({ value: String(n), label: t("mapSidebar.proximityLe", { count: n }) })),
              ]}
            />
          </div>
          <div className="map-sidebar__hint">
            {t("mapSidebar.proximityNotifyHint")}
          </div>
        </CollapsibleSection>

        <CollapsibleSection
          title={t("mapSidebar.sections.notifications")}
          {...sectionProps("notifications")}
        >
          <div className="map-sidebar__hint">{t("mapSidebar.notifHint")}</div>

          <div className="map-sidebar__row">
            <label className="map-sidebar__label">{t("mapSidebar.browserNotifications")}</label>
            {notifPermission === "granted" ? (
              <span className="map-sidebar__status map-sidebar__status--ok">
                {t("mapSidebar.notifEnabled")}
              </span>
            ) : notifPermission === "denied" ? (
              <span
                className="map-sidebar__status map-sidebar__status--err"
                data-tooltip={t("mapSidebar.notifBlockedTooltip")}
              >
                {t("mapSidebar.notifBlocked")}
              </span>
            ) : (
              <button
                type="button"
                className="toolbar__toggle"
                onClick={requestNotifPermission}
              >
                {t("mapSidebar.notifEnable")}
              </button>
            )}
          </div>
          {notifPermission === "denied" && (
            <div className="map-sidebar__hint">{t("mapSidebar.notifBlockedHint")}</div>
          )}

          <div className="notif-grid">
            <div className="notif-grid__head">
              <span />
              <span>{t("mapSidebar.notifColDesktop")}</span>
              <span>{t("mapSidebar.notifColSound")}</span>
            </div>
            <NotifRow
              label={t("mapSidebar.notifK162")}
              desktopKey={NOTIFY.k162Desktop}
              soundKey={NOTIFY.k162Sound}
            />
            <NotifRow
              label={t("mapSidebar.notifProximity")}
              desktopKey={NOTIFY.proximityDesktop}
              soundKey={NOTIFY.proximitySound}
            />
            <NotifRow
              label={t("mapSidebar.notifWatchlist")}
              desktopKey={NOTIFY.watchlistDesktop}
              soundKey={NOTIFY.watchlistSound}
            />
            <NotifRow
              label={t("mapSidebar.notifExits")}
              desktopKey={NOTIFY.exitsDesktop}
              soundKey={NOTIFY.exitsSound}
            />
            <NotifRow
              label={t("mapSidebar.notifKills")}
              desktopKey={NOTIFY.killsDesktop}
              soundKey={NOTIFY.killsSound}
            />
            <NotifRow
              label={t("mapSidebar.notifEol")}
              desktopKey={NOTIFY.eolDesktop}
              soundKey={NOTIFY.eolSound}
            />
            {/* Intel channels are read by the desktop app only. */}
            {isDesktop() && (
              <NotifRow
                label={t("mapSidebar.notifIntel")}
                desktopKey={NOTIFY.intelDesktop}
                soundKey={NOTIFY.intelSound}
              />
            )}
          </div>
          {isDesktop() && (
            <label className="map-sidebar__field">
              <span>{t("mapSidebar.notifIntelSound")}</span>
              <span className="map-sidebar__row" style={{ gap: 6 }}>
                <Select
                  value={INTEL_SOUNDS.includes(intelSoundName as never) ? intelSoundName : DEFAULT_INTEL_SOUND}
                  onChange={(v) => { setIntelSoundName(v); playIntelSound(v); }}
                  options={INTEL_SOUNDS.map((id) => ({ value: id, label: t(`mapSidebar.intelSounds.${id}`) }))}
                />
                <button type="button" className="toolbar__toggle" onClick={() => playIntelSound(intelSoundName)}>
                  {t("mapSidebar.notifIntelPreview")}
                </button>
              </span>
            </label>
          )}
          {/* Which exits count. Only meaningful with the row above switched on,
              so it sits under the grid rather than in it. */}
          <label className="map-sidebar__field">
            <span>{t("mapSidebar.notifExitsMinSec")}</span>
            <Select
              value={String(exitsMinSec)}
              onChange={(v) => setExitsMinSec(Number(v))}
              options={[
                { value: String(EXITS_MIN_SECURITY_OFF), label: t("mapSidebar.notifExitsOff") },
                { value: "0.45", label: t("mapSidebar.notifExitsHiSec") },
                { value: "0.05", label: t("mapSidebar.notifExitsLowSec") },
                { value: "-1",   label: t("mapSidebar.notifExitsAny") },
              ]}
            />
          </label>
          <div className="map-sidebar__hint">{t("mapSidebar.notifExitsHint")}</div>

          {/* Which kills count for the Kills row. */}
          <label className="map-sidebar__field">
            <span>{t("mapSidebar.notifKillsWhich")}</span>
            <Select
              value={killsFilter}
              onChange={(v) => setKillsFilter(v as KillsFilter)}
              options={[
                { value: "special", label: t("mapSidebar.notifKillsSpecial") },
                { value: "billion", label: t("mapSidebar.notifKillsBillion") },
                { value: "all",     label: t("mapSidebar.notifKillsAll") },
              ]}
            />
          </label>
          <div className="map-sidebar__hint">{t("mapSidebar.notifKillsHint")}</div>

          {/* Every alert sound on or off, and their volume. The voice has its
              own pair in the Announcer section. The chimes come from code
              rather than a file, so this scales their gain (and macOS has no
              per-app volume to fall back on). Releasing the slider plays a
              sample, since a number alone says nothing about how loud it is. */}
          <label className="map-sidebar__row map-sidebar__toggle-row">
            <span className="map-sidebar__label">{t("mapSidebar.notifSounds")}</span>
            <input
              type="checkbox"
              className="map-sidebar__toggle-input"
              checked={soundsOn !== false}
              onChange={(e) => setSoundsOn(e.target.checked)}
            />
          </label>
          <label className="map-sidebar__field">
            <span>{t("mapSidebar.notifVolume", { pct: alertVolume })}</span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={alertVolume}
              disabled={soundsOn === false}
              onChange={(e) => setAlertVolume(Number(e.target.value))}
              onMouseUp={() => previewAlertVolume()}
              onKeyUp={() => previewAlertVolume()}
              aria-label={t("mapSidebar.notifVolume", { pct: alertVolume })}
            />
          </label>
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.announcer")} {...sectionProps("announcer")}>
          <AnnouncerSection />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.activity")} {...sectionProps("activity")} titleOnly>
          <div className="map-sidebar__hint">
            {t("mapSidebar.activityHint")}
          </div>
          <SettingToggle
            settingKey="nexum.activity.combined"
            label={t("mapSidebar.activityCombined")}
            defaultOn={false}
          />
          <div className="map-sidebar__hint">
            {t("mapSidebar.activityCombinedHint")}
          </div>
          <SettingToggle settingKey="nexum.activity.showJumps" label={t("mapSidebar.activityJumps")} />
          <SettingToggle
            settingKey="nexum.activity.showShipKills"
            label={t("mapSidebar.activityShipKills")}
          />
          <SettingToggle
            settingKey="nexum.activity.showPodKills"
            label={t("mapSidebar.activityPodKills")}
          />
          <SettingToggle
            settingKey="nexum.activity.showNpcKills"
            label={t("mapSidebar.activityNpcKills")}
          />
          <SettingToggle
            settingKey="nexum.activity.showNpcDelta"
            label={t("mapSidebar.activityNpcDelta")}
          />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.fleet")} {...sectionProps("fleet")} titleOnly>
          <div className="map-sidebar__hint">
            {t("mapSidebar.fleetHint")}
          </div>
          <SettingToggle
            settingKey="nexum.fleet.showMembers"
            label={t("mapSidebar.showFleetMembers")}
          />
          <SettingToggle
            settingKey="nexum.account.showOnMap"
            label={t("mapSidebar.showAccountChars")}
          />
        </CollapsibleSection>

        {!hideTopologyTools && (
          <CollapsibleSection
            title={t("mapSidebar.sections.staleFade")}
            {...sectionProps("staleFade")}
          >
            <div className="map-sidebar__hint">
              {t("mapSidebar.staleHint")}
            </div>
            <div className="map-sidebar__row">
              <label className="map-sidebar__label" htmlFor="stale-threshold">
                {t("mapSidebar.threshold")}
              </label>
              <Select
                id="stale-threshold"
                value={String(staleHours)}
                onChange={(v) => setStaleHours(parseInt(v, 10))}
                options={[
                  { value: "1", label: t("units.hours", { count: 1 }) },
                  { value: "4", label: t("units.hours", { count: 4 }) },
                  { value: "12", label: t("units.hours", { count: 12 }) },
                  { value: "24", label: t("units.hours", { count: 24 }) },
                  { value: "48", label: t("units.hours", { count: 48 }) },
                  { value: "168", label: t("units.weeks", { count: 1 }) },
                  { value: "720", label: t("units.months", { count: 1 }) },
                  { value: "0", label: t("mapSidebar.staleNever") },
                ]}
              />
            </div>
          </CollapsibleSection>
        )}

        <CollapsibleSection title={t("mapSidebar.sections.importExport")} {...sectionProps("export")}>
          {/* Maps: not for read-only members of a corp map. Your own settings:
              for everyone. */}
          {!hideTopologyTools && (
            <div className="map-sidebar__section">
              <div
                className={`map-sidebar__import-wrap${atMapLimit ? " map-sidebar__import-wrap--disabled" : ""}`}
                data-tooltip={atMapLimit ? t("mapSidebar.importAtLimit", { max: maxMaps }) : undefined}
              >
                <button
                  className="map-sidebar__action"
                  onClick={() => importInputRef.current?.click()}
                  disabled={atMapLimit}
                >
                  {t("mapSidebar.importJson")}
                </button>
              </div>
              <div
                className={`map-sidebar__import-wrap${atMapLimit ? " map-sidebar__import-wrap--disabled" : ""}`}
                data-tooltip={atMapLimit ? t("mapSidebar.importAtLimit", { max: maxMaps }) : undefined}
              >
                <button
                  className="map-sidebar__action"
                  onClick={() => wandererInputRef.current?.click()}
                  disabled={atMapLimit}
                  title={t("mapSidebar.importWandererTitle")}
                >
                  {t("mapSidebar.importWanderer")}
                </button>
                <button
                  className="map-sidebar__action"
                  onClick={() => pathfinderInputRef.current?.click()}
                  disabled={atMapLimit}
                  title={t("mapSidebar.importPathfinderTitle")}
                >
                  {t("mapSidebar.importPathfinder")}
                </button>
                <button
                  className="map-sidebar__action"
                  onClick={() => setTripwireOpen(true)}
                  disabled={atMapLimit}
                  title={t("tripwire.buttonTitle")}
                >
                  {t("tripwire.button")}
                </button>
              </div>

              {/* Adds to the open map, so not held back by the map limit. */}
              <button
                type="button"
                className="map-sidebar__action"
                onClick={() => setImportSystemsOpen(true)}
                title={t("mapSidebar.importSystemsTitle")}
              >
                {t("mapSidebar.importSystems")}
              </button>

              <button className="map-sidebar__action" onClick={handleExport}>
                {t("mapSidebar.exportJson")}
              </button>
              <button
                type="button"
                className="map-sidebar__action"
                onClick={handleExportPng}
                disabled={systemCount === 0}
              >
                {t("mapSidebar.exportPng")}
              </button>
            </div>
          )}
          <SettingsTransfer />
        </CollapsibleSection>

        <CollapsibleSection title={t("mapSidebar.sections.mergeMaps")} {...sectionProps("mergeMaps")}>
          <MergeSection />
        </CollapsibleSection>

        {canShareThisMap(user, isCorpMap, isAllianceMap, isMapOwner) && (
          <CollapsibleSection
            title={t("mapSidebar.sections.liveSharing")}
            {...sectionProps("share")}
          >
            <ShareSection />
          </CollapsibleSection>
        )}

        {canManageShareGrants && (
          <CollapsibleSection
            title={t("mapSidebar.sections.shareMap")}
            {...sectionProps("shareGrants")}
          >
            <MapSharesSection />
          </CollapsibleSection>
        )}

        {canViewAudit && auditMapId && (
          <CollapsibleSection
            title={t("mapSidebar.sections.auditLog")}
            {...sectionProps("auditLog")}
          >
            <div className="map-sidebar__hint">{t("audit.sidebarHint")}</div>
            <button type="button" className="map-sidebar__action" onClick={() => setAuditOpen(true)}>
              {t("audit.open")}
            </button>
          </CollapsibleSection>
        )}
        </div>

      </div>
      </SidebarSearchContext.Provider>

      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleImport(file);
          e.target.value = "";
        }}
      />

      <input
        ref={wandererInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleImportWanderer(file);
          e.target.value = "";
        }}
      />

      <input
        ref={pathfinderInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleImportPathfinder(file);
          e.target.value = "";
        }}
      />

      {patchNotesOpen && <Suspense fallback={null}><PatchNotesModal onClose={() => setPatchNotesOpen(false)} /></Suspense>}

      {auditOpen && auditMapId && createPortal(
        <MapAuditModal mapId={auditMapId} mapName={auditMapName} onClose={() => setAuditOpen(false)} />,
        document.body,
      )}

      {importSystemsOpen && auditMapId && (
        <ImportSystemsModal mapId={auditMapId} anchor={null} onClose={() => setImportSystemsOpen(false)} />
      )}

      {tripwireOpen && (
        <TripwireImportModal onImport={handleImportTripwire} onClose={() => setTripwireOpen(false)} />
      )}

      {settingsOpen && createPortal(
        <div className="settings-modal__overlay" onClick={closeSettings}>
          <div className="settings-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="settings-modal__head">
              <h2 className="settings-modal__title">{t("mapSidebar.settings")}</h2>
              <span className="settings-modal__head-actions">
                <button type="button" className="btn btn--ghost" onClick={startTour}>{t("tour.take")}</button>
                <button type="button" className="icon-btn" onClick={closeSettings} title={t("actions.close")}>✕</button>
              </span>
            </div>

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
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label">{t("mapSidebar.showGrid")}</label>
                    <button className={`toolbar__toggle${showGrid ? " toolbar__toggle--on" : ""}`} onClick={() => setShowGrid(!showGrid)} aria-pressed={showGrid}>
                      {showGrid ? t("actions.on") : t("actions.off")}
                    </button>
                  </div>
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label">{t("mapSidebar.snapToGrid")}</label>
                    <button className={`toolbar__toggle${snapToGrid ? " toolbar__toggle--on" : ""}`} onClick={() => setSnapToGrid(!snapToGrid)} aria-pressed={snapToGrid}>
                      {snapToGrid ? t("actions.on") : t("actions.off")}
                    </button>
                  </div>
                  {snapToGrid && (
                    <div className="map-sidebar__row">
                      <label className="map-sidebar__label" htmlFor="snap-grid-style">{t("mapSidebar.gridStyle")}</label>
                      <Select id="snap-grid-style" value={snapGridStyle} onChange={(v) => setSnapGridStyle(v as "lines" | "dots")} options={[
                        { value: "lines", label: t("mapSidebar.gridStyleLines") },
                        { value: "dots", label: t("mapSidebar.gridStyleDots") },
                      ]} />
                    </div>
                  )}
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label">{t("mapSidebar.pushApart")}</label>
                    <button className={`toolbar__toggle${pushApart ? " toolbar__toggle--on" : ""}`} onClick={() => setPushApart(!pushApart)} aria-pressed={pushApart}>
                      {pushApart ? t("actions.on") : t("actions.off")}
                    </button>
                  </div>
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label">{t("mapSidebar.minimap")}</label>
                    <button className={`toolbar__toggle${showMinimap ? " toolbar__toggle--on" : ""}`} onClick={() => setShowMinimap(!showMinimap)} aria-pressed={showMinimap}>
                      {showMinimap ? t("actions.on") : t("actions.off")}
                    </button>
                  </div>
                  {showMinimap && (
                    <div className="map-sidebar__row">
                      <label className="map-sidebar__label" htmlFor="minimap-position">{t("mapSidebar.position")}</label>
                      <Select id="minimap-position" value={minimapPosition} onChange={(v) => setMinimapPosition(v as MinimapPosition)} options={[
                        { value: "bottom-right", label: t("mapSidebar.minimapPos.bottomRight") },
                        { value: "bottom-left", label: t("mapSidebar.minimapPos.bottomLeft") },
                        { value: "top-right", label: t("mapSidebar.minimapPos.topRight") },
                        { value: "top-left", label: t("mapSidebar.minimapPos.topLeft") },
                      ]} />
                    </div>
                  )}
                  {mapLayoutPattern && (
                    <div className="map-sidebar__hint">
                      {t("mapSidebar.placementOverridden", {
                        layout: `${t(`mapSidebar.placementPatternOptions.${mapLayoutPattern}`)}, ${t(`mapSidebar.placementOptions.${mapLayoutDirection}`)}`,
                      })}
                    </div>
                  )}
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label" htmlFor="placement-dir">{t("mapSidebar.placement")}</label>
                    <Select id="placement-dir" value={normalizePlacement(placement)} onChange={(v) => setPlacement(v)} options={[
                      { value: "east", label: t("mapSidebar.placementOptions.east") },
                      { value: "south", label: t("mapSidebar.placementOptions.south") },
                      { value: "west", label: t("mapSidebar.placementOptions.west") },
                      { value: "north", label: t("mapSidebar.placementOptions.north") },
                    ]} />
                  </div>
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label" htmlFor="placement-pattern">{t("mapSidebar.placementPattern")}</label>
                    <Select id="placement-pattern" value={normalizePlacementPattern(placementPattern)} onChange={(v) => setPlacementPattern(v)} options={[
                      { value: "clockwise", label: t("mapSidebar.placementPatternOptions.clockwise") },
                      { value: "flower", label: t("mapSidebar.placementPatternOptions.flower") },
                    ]} />
                  </div>
                  {normalizePlacementPattern(placementPattern) === "flower" && (
                    <div className="map-sidebar__hint">{t("mapSidebar.placementPatternFlowerHint")}</div>
                  )}
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label">{t("mapSidebar.placeByStars")}</label>
                    <button className={`toolbar__toggle${placeByStars !== false ? " toolbar__toggle--on" : ""}`} onClick={() => setPlaceByStars(placeByStars === false)} aria-pressed={placeByStars !== false}>
                      {placeByStars !== false ? t("actions.on") : t("actions.off")}
                    </button>
                  </div>
                  <div className="map-sidebar__hint">{t("mapSidebar.placeByStarsHint")}</div>
                </div>
              )}

              {(settingsSearching || settingsTab === "appearance") && (
                <div className="settings-modal__group" data-filter-group>
                  {settingsSearching && <h3 className="settings-modal__group-title" data-filter-title>{t("mapSidebar.sections.appearance")}</h3>}
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label" htmlFor="ui-zoom">{t("mapSidebar.fontSize")}</label>
                    <div className="map-sidebar__zoom">
                      <input id="ui-zoom" type="range" min={0.8} max={1.5} step={0.05} value={uiZoom} onChange={(e) => setUiZoom(parseFloat(e.target.value))} className="map-sidebar__zoom-slider" />
                      <button type="button" className="map-sidebar__zoom-value" onClick={() => setUiZoom(1)} title={t("mapSidebar.resetZoom")}>
                        {Math.round(uiZoom * 100)}%
                      </button>
                    </div>
                  </div>
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label" htmlFor="ui-density">{t("mapSidebar.density")}</label>
                    <Select id="ui-density" value={density} onChange={(v) => setDensity(v as Density)} options={[
                      { value: "comfortable", label: t("mapSidebar.densityOptions.comfortable") },
                      { value: "compact",     label: t("mapSidebar.densityOptions.compact") },
                      { value: "dense",       label: t("mapSidebar.densityOptions.dense") },
                    ]} />
                  </div>
                  <div className="map-sidebar__hint">
                    {t("mapSidebar.densityHint")}
                  </div>
                  <ThemePicker />
                  <SettingToggle settingKey={MAP_THEMES_KEY} label={t("mapSidebar.mapTheme.toggle")} />
                  <div className="map-sidebar__hint">{t("mapSidebar.mapTheme.toggleHint")}</div>
                  {/* Only in season (utils/seasonal.ts); on by default. */}
                  {seasonAt(new Date()) && (<>
                    <SeasonalToggle label={t("mapSidebar.seasonal")} />
                    <div className="map-sidebar__hint">{t(seasonAt(new Date()) === "halloween" ? "mapSidebar.seasonalHintHalloween" : "mapSidebar.seasonalHint")}</div>
                  </>)}
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label" htmlFor="color-vision">{t("mapSidebar.colorVision")}</label>
                    <Select id="color-vision" value={colorVision} onChange={(v) => setColorVision(v)} options={[
                      { value: "off", label: t("mapSidebar.colorVisionOptions.off") },
                      { value: "deuteranopia", label: t("mapSidebar.colorVisionOptions.deuteranopia") },
                      { value: "protanopia", label: t("mapSidebar.colorVisionOptions.protanopia") },
                      { value: "tritanopia", label: t("mapSidebar.colorVisionOptions.tritanopia") },
                    ]} />
                  </div>
                  {(() => {
                    const markerColor = (id: string, label: 'mapSidebar.homeColor' | 'mapSidebar.hereColor', value: string, set: (v: string) => void, def: string) => {
                      const color = safeColor(value, def);
                      return (
                        <div className="map-sidebar__row">
                          <label className="map-sidebar__label" htmlFor={id}>{t(label)}</label>
                          <div className="map-sidebar__color">
                            {value !== def && (
                              <button type="button" className="map-sidebar__zoom-value" onClick={() => set(def)}>
                                {t("mapSidebar.resetColor")}
                              </button>
                            )}
                            <label className="map-sidebar__swatch" style={{ background: color }}>
                              <input id={id} type="color" value={color} onChange={(e) => set(e.target.value)} />
                            </label>
                          </div>
                        </div>
                      );
                    };
                    return (
                      <>
                        {markerColor("home-color", "mapSidebar.homeColor", homeColor, setHomeColor, HOME_COLOR_DEFAULT)}
                        <div className="map-sidebar__row">
                          <label className="map-sidebar__label" htmlFor="home-shape">{t("mapSidebar.homeShape")}</label>
                          <Select id="home-shape" value={normaliseHomeShape(homeShape)} onChange={(v) => setHomeShape(v)}
                            options={HOME_SHAPES.map((sh) => ({ value: sh, label: t(`mapSidebar.homeShapes.${sh}`) }))} />
                        </div>
                        {markerColor("here-color", "mapSidebar.hereColor", hereColor, setHereColor, HERE_COLOR_DEFAULT)}
                        <div className="map-sidebar__row">
                          <label className="map-sidebar__label" htmlFor="here-pulse">{t("mapSidebar.herePulse")}</label>
                          <Select id="here-pulse" value={normalisePulse(herePulse)} onChange={(v) => setHerePulse(v)}
                            options={HERE_PULSES.map((p) => ({ value: p, label: t(`mapSidebar.herePulseOptions.${p}`) }))} />
                        </div>
                      </>
                    );
                  })()}
                  {([
                    // '' follows the theme; Reset goes back to that.
                    ["map-bg-color", "mapSidebar.mapBgColor", mapBgColor, setMapBgColor, MAP_BG_THEME, MAP_BG_COLOR_DEFAULT],
                    // Grid: '' follows the grid style's own colour; Reset goes back to that.
                    ["grid-color", "mapSidebar.gridColor", gridColor, setGridColor, GRID_COLOR_AUTO.lines, ""],
                  ] as const).map(([id, label, value, set, def, reset]) => {
                    // Unset follows the theme: show what the theme paints.
                    const color = resolveColorHex(safeColor(value, def), '#0b0e16');
                    return (
                      <div key={id} className="map-sidebar__row">
                        <label className="map-sidebar__label" htmlFor={id}>{t(label)}</label>
                        <div className="map-sidebar__color">
                          {value !== reset && (
                            <button type="button" className="map-sidebar__zoom-value" onClick={() => set(reset)}>
                              {t("mapSidebar.resetColor")}
                            </button>
                          )}
                          <label className="map-sidebar__swatch" style={{ background: color }}>
                            <input id={id} type="color" value={color} onChange={(e) => set(e.target.value)} />
                          </label>
                        </div>
                      </div>
                    );
                  })}
                  {orgBackgrounds.backgrounds.length > 0 && (
                    <>
                      <div className="map-sidebar__row">
                        <label className="map-sidebar__label" htmlFor="org-bg">{t("mapSidebar.orgBg")}</label>
                        <Select id="org-bg"
                          value={bgChoice === "none" || orgBackgrounds.backgrounds.some((b) => b.id === bgChoice) ? bgChoice : "default"}
                          onChange={(v) => setBgChoice(v)} options={[
                            { value: "default", label: orgDefaultBg >= 0
                              ? t("mapSidebar.orgBgDefaultNamed", { name: orgBgName(orgBackgrounds.backgrounds[orgDefaultBg], orgDefaultBg) })
                              : t("mapSidebar.orgBgDefaultNone") },
                            ...orgBackgrounds.backgrounds.map((b, i) => ({ value: b.id, label: orgBgName(b, i) })),
                            { value: "none", label: t("mapSidebar.orgBgNone") },
                          ]} />
                      </div>
                      {bgImage.url && <p className="map-sidebar__help">{t("mapSidebar.orgBgOverridden")}</p>}
                    </>
                  )}
                  <div className="map-sidebar__row">
                    <label className="map-sidebar__label">{t("mapSidebar.bgImage")}</label>
                    <div className="map-sidebar__color">
                      {bgImage.url && (
                        <button type="button" className="map-sidebar__zoom-value" onClick={() => void clearBgImage()}>
                          {t("mapSidebar.bgImageRemove")}
                        </button>
                      )}
                      <button type="button" className="map-sidebar__zoom-value" onClick={() => bgFileRef.current?.click()}>
                        {t(bgImage.url ? "mapSidebar.bgImageChange" : "mapSidebar.bgImageChoose")}
                      </button>
                      <input ref={bgFileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden
                        onChange={(e) => { pickBgImage(e.target.files?.[0]); e.target.value = ""; }} />
                    </div>
                  </div>
                  <p className="map-sidebar__help">{t("mapSidebar.bgImageHint")}</p>
                  {anyBgShown && (
                    <>
                      <div className="map-sidebar__row">
                        <label className="map-sidebar__label" htmlFor="bg-fit">{t("mapSidebar.bgImageFit")}</label>
                        <Select id="bg-fit" value={bgImage.fit} onChange={(v) => setBgFit(v as BgFit)}
                          options={BG_FITS.map((f) => ({ value: f, label: t(`mapSidebar.bgFitOptions.${f}`) }))} />
                      </div>
                      <div className="map-sidebar__row">
                        <label className="map-sidebar__label" htmlFor="bg-dim">{t("mapSidebar.bgImageDim", { pct: bgImage.dim })}</label>
                        <input id="bg-dim" type="range" min={0} max={90} step={5} value={bgImage.dim}
                          onChange={(e) => setBgDim(parseInt(e.target.value, 10))} className="map-sidebar__zoom-slider" />
                      </div>
                    </>
                  )}
                  <AppearanceCode />
                </div>
              )}


              {(settingsSearching || settingsTab === "signatures") && (
                <div className="settings-modal__group" data-filter-group>
                  {settingsSearching && <h3 className="settings-modal__group-title" data-filter-title>{t("mapSidebar.sections.wormholeBookmarks")}</h3>}
                  <div className="map-sidebar__field">
                    <label className="map-sidebar__label" htmlFor="sig-bookmark-fmt">{t("mapSidebar.sigBookmark")}</label>
                    <input id="sig-bookmark-fmt" className="map-sidebar__select map-sidebar__select--full" type="text" spellCheck={false} value={sigBookmarkFmt} onChange={(e) => setSigBookmarkFmt(e.target.value)} placeholder={DEFAULT_BOOKMARK_FORMAT} />
                  </div>
                  <p className="map-sidebar__help">{t("mapSidebar.bookmarkHelp")}</p>
                  <ul className="map-sidebar__tokens">
                    {BOOKMARK_TOKENS.map((b) => (
                      <li key={b.token}><code>{b.token}</code> - {b.desc}</li>
                    ))}
                  </ul>
                  <div className="map-sidebar__field">
                    <label className="map-sidebar__label" htmlFor="k162-bookmark-fmt">{t("mapSidebar.k162Bookmark")}</label>
                    <input id="k162-bookmark-fmt" className="map-sidebar__select map-sidebar__select--full" type="text" spellCheck={false} value={k162BookmarkFmt} onChange={(e) => setK162BookmarkFmt(e.target.value)} placeholder={t("mapSidebar.k162BookmarkPlaceholder")} />
                  </div>
                  <p className="map-sidebar__help">{t("mapSidebar.k162BookmarkHelp")}</p>
                  <SettingToggle settingKey={COPY_BOOKMARK_ON_JUMP} label={t("mapSidebar.copyBookmarkOnJump")} />
                  <p className="map-sidebar__help">{t("mapSidebar.copyBookmarkOnJumpHelp")}</p>
                  <div className="map-sidebar__field">
                    <label className="map-sidebar__label" htmlFor="site-bookmark-fmt">{t("mapSidebar.siteBookmark")}</label>
                    <input id="site-bookmark-fmt" className="map-sidebar__select map-sidebar__select--full" type="text" spellCheck={false} value={siteBookmarkFmt} onChange={(e) => setSiteBookmarkFmt(e.target.value)} placeholder={DEFAULT_SITE_BOOKMARK_FORMAT} />
                  </div>
                  <p className="map-sidebar__help">{t("mapSidebar.siteBookmarkHelp")}</p>
                  <ul className="map-sidebar__tokens">
                    {SITE_BOOKMARK_TOKENS.map((b) => (
                      <li key={b.token}><code>{b.token}</code> - {b.desc}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Every "Don't show this again" in one place, to turn back on. */}
              {(settingsSearching || settingsTab === "confirmations") && (
                <div className="settings-modal__group" data-filter-group>
                  {settingsSearching && <h3 className="settings-modal__group-title" data-filter-title>{t("mapSidebar.confirmations")}</h3>}
                  <p className="map-sidebar__help">{t("mapSidebar.confirmationsHelp")}</p>
                  <SettingToggle
                    settingKey={SKIP_CONFIRM_KEY}
                    label={t("mapSidebar.confirmDeletes")}
                    invert
                  />
                  <SettingToggle
                    settingKey={CONFIRM_KEY_DELETE_KEY}
                    label={t("mapSidebar.confirmKeyDelete")}
                  />
                  <SettingToggle
                    settingKey={CONFIRM_SIG_MISMATCH_KEY}
                    label={t("mapSidebar.confirmSigMismatch")}
                  />
                </div>
              )}

              {(settingsSearching || settingsTab === "shortcuts") && (
                <div className="settings-modal__group" data-filter-group>
                  {settingsSearching && <h3 className="settings-modal__group-title" data-filter-title>{t("mapSidebar.sections.shortcuts")}</h3>}
                  <div className="map-sidebar__shortcut"><kbd>⌘/Ctrl + K</kbd><span>{t("mapSidebar.shortcut.searchSystems")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>H</kbd><span>{t("mapSidebar.shortcut.centreHome")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>Del</kbd><span>{t("mapSidebar.shortcut.removeSelected")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>⌘/Ctrl + Z</kbd><span>{t("mapSidebar.shortcut.undo")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>Shift or ⌘/Ctrl + click</kbd><span>{t("mapSidebar.shortcut.multiSelect")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>Shift + drag</kbd><span>{t("mapSidebar.shortcut.rubberBand")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>Shift + drag</kbd><span>{t("mapSidebar.shortcut.moveLinks")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>Shift + click</kbd><span>{t("mapSidebar.shortcut.moveOneLink")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>Shift + double-click</kbd><span>{t("mapSidebar.shortcut.lockSide")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>Shift + double-click</kbd><span>{t("mapSidebar.shortcut.lockEnd")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>Right-click</kbd><span>{t("mapSidebar.shortcut.lockLink")}</span></div>
                  <div className="map-sidebar__shortcut"><kbd>Shift + ⌘/Ctrl + V</kbd><span>{t("mapSidebar.shortcut.overwriteSigs")}</span></div>
                  <p className="map-sidebar__shortcut-note">{t("mapSidebar.shortcut.vivaldiNote")}</p>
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
