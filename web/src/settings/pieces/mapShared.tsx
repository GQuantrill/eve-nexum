// The map's own settings and admin (everyone on the map gets them): live
// broadcast, collapsed-hole removal, corp/alliance policies, shared bookmark
// formats and chain numbers, merge. Moved out of MapSidebar so both layouts
// (classic sidebar, new Map settings) draw the same pieces.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Trans, useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { expiresIn } from "../../i18n/format";
import { useMapStore } from "../../store/mapStore";
import { useAuth, isAdminRole, isAllianceAdminRole } from "../../context/AuthContext";
import { api } from "../../api/client";
import { ConfirmModal } from "../../components/ui/ConfirmModal";
import { clearChainNumbers, restoreChainNumbers, clearedChainCounts, CHAIN_CLEARED_EVENT, type ClearedCounts } from "../../utils/chainClear";
import { toast } from '../../utils/toastStore';
import { Select } from "../../components/ui/Select";
import { useResettableState } from "../../hooks/useResettableState";
import { BOOKMARK_TOKENS, SITE_BOOKMARK_TOKENS } from "../../utils/signatureBookmark";
import { MergeMapModal } from "../../components/ui/MergeMapModal";
import { useLocked } from "../lockedContext";


// Expiry windows offered to the share-link generator. Mirror the server's
// SHARE_EXPIRY_HOURS_ALLOWED — anything not on this list is rejected.
const SHARE_EXPIRY_OPTIONS: Array<{ hours: number; label: (t: TFunction) => string }> = [
  { hours: 1, label: (t) => t("units.hours", { count: 1 }) },
  { hours: 12, label: (t) => t("units.hours", { count: 12 }) },
  { hours: 24, label: (t) => t("units.days", { count: 1 }) },
  { hours: 72, label: (t) => t("units.days", { count: 3 }) },
  { hours: 168, label: (t) => t("units.weeks", { count: 1 }) },
  // Valid until revoked or replaced by a new link.
  { hours: 0, label: (t) => t("mapSidebar.shareNever") },
];
const SHARE_EXPIRY_DEFAULT = 24;

export function ShareSection() {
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
  const isActive = !!map.shareToken && (map.shareNoExpiry === true || expiresAt > now);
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
        expiresAt: string | null;
        noExpiry?: boolean;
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
          shareNoExpiry: r.noExpiry === true,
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
        map: { ...s.map, shareToken: null, shareExpiresAt: null, shareNoExpiry: false },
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
    if (map.shareNoExpiry) return t("share.neverExpires");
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

export function LazyWhSweepToggle() {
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
export function MapPolicyToggle({ field, label, hint }: {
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
// Chain numbers ("L+1", utils/chainNumber.ts): a map setting, since the
// numbers go into bookmarks the whole corp shares. Same people as the formats.
export function MapChainNumbering() {
  const { t } = useTranslation();
  // Read-only (new Map settings window): no clear / restore buttons.
  const locked = useLocked();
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
      {!locked && <ChainClearButtons mapId={map.id} />}
    </>
  );
}

// Clear the chain numbers off the map, or put cleared ones back
// (utils/chainClear.ts). Turning numbering off keeps them, since they are in
// the pilots' bookmarks too. A selection clears from the map's right-click.
export function ChainClearButtons({ mapId }: { mapId: string }) {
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

export function MapBookmarkFormat() {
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
export function MapBookmarkFormatModal({ onClose }: { onClose: () => void }) {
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

export function MergeSection() {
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
