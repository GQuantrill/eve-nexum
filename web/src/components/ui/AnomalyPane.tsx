import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { charPortrait } from '../../utils/eveImages';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { useMapStore, awaitSystemCreate } from '../../store/mapStore';
import { useCanEditContent } from '../../hooks/useCanEditContent';
import { useShareMode } from '../../context/ShareModeContext';
import { systemDisplayName } from '../../utils/systemName';
import { useUserSetting } from '../../hooks/useUserSetting';
import { useClickOutside } from '../../hooks/useClickOutside';
import type { Anomaly, AnomType } from '../../types';
import { parseAnomClipboard, type ParsedAnom } from '../../utils/anomParse';
import { ConfirmModal } from './ConfirmModal';
import { shouldSkipConfirm } from '../../utils/confirmPref';
import { NotesEditor } from './NotesEditor';
import { Select } from './Select';
import { XIcon, ColumnsIcon } from '../../icons';
import { toast } from '../../utils/toastStore';
import { dragColumn, edgeTarget } from '../../utils/columnResize';
import { duration, DASH } from '../../i18n/format';
import { useMergedAnoms } from '../../utils/mergedAnoms';

// Cosmic anomalies don't need scanning — the probe scanner lists them at 100%
// straight away. Paste parsing and classification live in utils/anomParse.

const ANOM_TYPE_LABELS: Record<AnomType, string> = {
  unknown:   'Unknown',
  combat:    'Combat',
  ore:       'Ore',
  homefront: 'Homefront',
};

type SortCol = 'anomId' | 'anomType' | 'name' | 'createdAt' | 'updatedAt';
type ColKey  = 'id' | 'type' | 'name' | 'notes' | 'created' | 'updated';

// Resizable columns, left to right as drawn.
const RESIZE_ORDER: readonly ColKey[] = ['id', 'type', 'name', 'notes', 'created', 'updated'];

const DEFAULT_WIDTHS: Record<ColKey, number> = {
  id:      72,
  type:    108,
  name:    200,
  notes:   220,
  created: 80,
  updated: 80,
};

// Columns the user can hide to slim the pane down (handy for an undocked, narrow
// window). ID / Type / Name always stay. Label keys reuse the existing header
// translations. Hidden columns are stored as a list under one ui_settings key;
// empty (the default) = all shown, so a later-added hideable column defaults
// visible without migration.
const HIDEABLE_COLS = [
  { key: 'notes',   labelKey: 'anomalies.colNotes' },
  { key: 'created', labelKey: 'anomalies.colAge' },
  { key: 'updated', labelKey: 'anomalies.colUpdated' },
] as const satisfies ReadonlyArray<{ key: ColKey; labelKey: string }>;

// Grace-period choices (seconds) offered before an overwrite-paste actually
// deletes an anomaly absent from the new scan. Mirrors the signature pane.
const OVERWRITE_DELAY_OPTIONS = [0, 5, 10, 30, 60, 120] as const;
const OVERWRITE_DELAY_DEFAULT = 10;
function formatDelay(sec: number): string {
  return sec >= 60 ? `${sec / 60}m` : `${sec}s`;
}

// Filter chips + type-select options. Reuses the sig-* type colour classes,
// which already cover combat / ore / unknown.
const ANOM_TYPE_FILTER_ORDER: AnomType[] = ['combat', 'ore', 'homefront', 'unknown'];
const ANOM_TYPE_OPTIONS: AnomType[] = ['combat', 'ore', 'homefront', 'unknown'];

// Single module-level 1 s tick shared across every ElapsedCell instance, so the
// age/updated cells refresh without each pane driving its own per-second state
// update (which would re-render every row including its MDEditor).
let tickNow = Date.now();
const tickSubs = new Set<() => void>();
let tickTimer: ReturnType<typeof setInterval> | null = null;

function startTickIfNeeded() {
  if (tickTimer) return;
  tickTimer = setInterval(() => {
    tickNow = Date.now();
    tickSubs.forEach((fn) => fn());
  }, 1000);
}

function ElapsedCell({ iso, className, byCharId, byName }: {
  iso: string | undefined;
  className?: string;
  byCharId?: number | string | null;
  byName?: string | null;
}) {
  const { t } = useTranslation();
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick((n) => n + 1);
    tickSubs.add(fn);
    startTickIfNeeded();
    return () => {
      tickSubs.delete(fn);
      if (tickSubs.size === 0 && tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
    };
  }, []);
  const text = iso
    ? duration(t, Math.floor((tickNow - new Date(iso).getTime()) / 1000))
    : DASH;
  return (
    <td className={className}>
      {/* Who scanned it, where the eye already is when reading the age.
          Nothing is rendered when the row predates attribution or the scout's
          account is gone -- a placeholder face would imply we know and don't. */}
      {byCharId != null && (
        <img
          className="sig-td__scout"
          src={charPortrait(byCharId, 32)}
          alt=""
          loading="lazy"
          data-tooltip={byName ?? String(byCharId)}
        />
      )}
      <span>{text}</span>
    </td>
  );
}

/**
 * `headless`: signatures and anomalies share one table (Settings > System
 * panel). The pane draws nothing but its confirm prompt; it still loads,
 * syncs and takes pastes, and hands its rows to the signatures table through
 * utils/mergedAnoms. Its paste then follows the Signatures panel's
 * overwrite switch and delay, the only ones on screen.
 */
export function AnomalyPane({ systemId, headless = false }: { systemId: string; headless?: boolean }) {
  const { t } = useTranslation();
  const anomTypeLabel = (type: AnomType) =>
    type === 'unknown' ? t('anomType.unknown') : ANOM_TYPE_LABELS[type];
  const activeMapId     = useMapStore((s) => s.activeMapId);
  const map             = useMapStore((s) => s.map);
  const currentSystemId = useMapStore((s) => s.currentSystemId);
  const canEdit         = useCanEditContent();
  const { isShareMode } = useShareMode();

  const [anoms, setAnoms]         = useState<Anomaly[]>([]);
  const [selected, setSelected]   = useState<Set<string>>(new Set());
  const [pendingAction, setPendingAction] = useState<{ message: string; fn: () => void; confirmLabel?: string; showDontAskAgain?: boolean } | null>(null);
  const [sortCol, setSortCol]     = useState<SortCol | null>('anomId');
  const [sortDir, setSortDir]     = useState<'asc' | 'desc'>('asc');
  const [typeFilter, setTypeFilter] = useState<Set<AnomType>>(new Set());

  const toggleTypeFilter = (type: AnomType) => {
    setTypeFilter((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  };

  const [savedColWidths, setColWidths] = useUserSetting<Partial<Record<ColKey, number>>>(
    'nexum.anomPane.colWidths',
    {},
  );
  const colWidths = useMemo(
    () => ({ ...DEFAULT_WIDTHS, ...savedColWidths }) as Record<ColKey, number>,
    [savedColWidths],
  );

  // Hidden columns, persisted per user (shared across every Anomalies pane).
  const [hiddenColsArr, setHiddenColsArr] = useUserSetting<ColKey[]>('nexum.anomPane.hiddenCols', []);
  const hiddenCols = useMemo(() => new Set(hiddenColsArr), [hiddenColsArr]);
  const isColVisible = useCallback((c: ColKey) => !hiddenCols.has(c), [hiddenCols]);
  const toggleCol = (c: ColKey) =>
    setHiddenColsArr((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));
  const [colMenuOpen, setColMenuOpen] = useState(false);
  const colMenuRef = useRef<HTMLDivElement>(null);
  useClickOutside(colMenuOpen, colMenuRef, () => setColMenuOpen(false));

  const pendingUpdates = useRef<Map<string, Partial<Anomaly>>>(new Map());
  const debounceTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const anomsRef       = useRef<Anomaly[]>([]);
  useEffect(() => { anomsRef.current = anoms; }, [anoms]);

  // Overwrite-on-paste: when on (or Shift held), a paste also removes anomalies
  // whose ID is absent from the pasted scan. Off by default (additive).
  const [overwriteOnPaste, setOverwriteOnPaste] = useUserSetting<boolean>(
    headless ? 'nexum.sigPane.overwriteOnPaste' : 'nexum.anomPane.overwriteOnPaste',
    false,
  );
  const shiftHeldRef = useRef(false);

  const [overwriteDelay, setOverwriteDelay] = useUserSetting<number>(
    headless ? 'nexum.sigPane.overwriteDelay' : 'nexum.anomPane.overwriteDelay',
    OVERWRITE_DELAY_DEFAULT,
  );

  // Anomalies pending delayed removal, plus their timers.
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const removalTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => () => {
    for (const tm of removalTimers.current.values()) clearTimeout(tm);
    removalTimers.current.clear();
  }, []);

  useEffect(() => {
    const onDown = (e: KeyboardEvent) => { if (e.key === 'Shift') shiftHeldRef.current = true; };
    const onUp   = (e: KeyboardEvent) => { if (e.key === 'Shift') shiftHeldRef.current = false; };
    const reset  = () => { shiftHeldRef.current = false; };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', reset);
    };
  }, []);

  // Bumped when another client changes this system's anomalies (live sync).
  const anomRev = useMapStore((s) => s.anomRev[systemId] ?? 0);

  useEffect(() => {
    if (!activeMapId) return;
    for (const tm of removalTimers.current.values()) clearTimeout(tm);
    removalTimers.current.clear();
    // Deliberate: clears this pane's own state when the record it shows changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRemoving(new Set());
    setAnoms([]);
    setSelected(new Set());

    // Share viewers don't get anomalies embedded in the payload yet, and the
    // /api/maps route isn't reachable on the placeholder "shared" mapId — the
    // panel is hidden in share mode (see SystemPanel), so just bail.
    if (isShareMode) return;

    // Wait for a just-jumped-to system's create POST to commit before fetching,
    // or the GET 404s ("Failed to load anomalies"). Existing systems fetch now.
    let cancelled = false;
    const fetchAnoms = () => {
      if (cancelled) return;
      api<Anomaly[]>(`/api/maps/${activeMapId}/systems/${systemId}/anomalies`)
        .then((data) => { if (!cancelled) setAnoms(data); })
        .catch(() => { if (!cancelled) toast.error(i18n.t('anomalies.loadFailed')); });
    };
    const pending = awaitSystemCreate(systemId);
    if (pending) void pending.then(fetchAnoms); else fetchAnoms();
    return () => { cancelled = true; };
  }, [activeMapId, systemId, isShareMode]);

  // Live sync: re-fetch in place when a remote client changes this system's
  // anomalies. Guarded so it doesn't fire on initial mount (rev starts at 0).
  useEffect(() => {
    if (!activeMapId || isShareMode || anomRev === 0) return;
    api<Anomaly[]>(`/api/maps/${activeMapId}/systems/${systemId}/anomalies`)
      .then(setAnoms)
      .catch(() => {});
  }, [anomRev, activeMapId, systemId, isShareMode]);

  const updateAnom = (id: string, updates: Partial<Anomaly>) => {
    const withTs = { ...updates, updatedAt: new Date().toISOString() };
    setAnoms((prev) => prev.map((a) => a.id === id ? { ...a, ...withTs } : a));

    pendingUpdates.current.set(id, { ...(pendingUpdates.current.get(id) ?? {}), ...updates });
    clearTimeout(debounceTimers.current.get(id));
    debounceTimers.current.set(id, setTimeout(async () => {
      const payload = pendingUpdates.current.get(id);
      if (!payload || !activeMapId) return;
      pendingUpdates.current.delete(id);
      api(`/api/maps/${activeMapId}/systems/${systemId}/anomalies/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }).catch(() => toast.error(t('anomalies.saveFailed')));
    }, 500));
  };

  const clearRemoval = (id: string) => {
    const tm = removalTimers.current.get(id);
    if (tm) { clearTimeout(tm); removalTimers.current.delete(id); }
    setRemoving((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev); next.delete(id); return next;
    });
  };

  const deleteAnom = (id: string) => {
    if (!activeMapId) return;
    clearRemoval(id);
    setAnoms((prev) => prev.filter((a) => a.id !== id));
    setSelected((prev) => { const next = new Set(prev); next.delete(id); return next; });
    api(`/api/maps/${activeMapId}/systems/${systemId}/anomalies/${id}`, { method: 'DELETE' })
      .catch(() => toast.error(t('anomalies.deleteFailed')));
  };

  const scheduleRemoval = (id: string, delaySec: number) => {
    const existing = removalTimers.current.get(id);
    if (existing) clearTimeout(existing);
    if (delaySec <= 0) {
      removalTimers.current.delete(id);
      deleteAnom(id);
      return;
    }
    setRemoving((prev) => { const next = new Set(prev); next.add(id); return next; });
    const tm = setTimeout(() => deleteAnom(id), delaySec * 1000);
    removalTimers.current.set(id, tm);
  };

  const processPaste = useCallback(async (parsed: ParsedAnom[], overwrite: boolean, delaySec: number) => {
    if (!activeMapId) return;
    const existing = anomsRef.current;
    const toUpdate: { id: string; updates: Partial<Anomaly> }[] = [];
    const toCreate: ParsedAnom[] = [];

    for (const p of parsed) {
      const match = existing.find((a) => a.anomId === p.anomId);
      if (match) {
        const updates: Partial<Anomaly> = {};
        if (p.anomType !== 'unknown') updates.anomType = p.anomType;
        if (p.name) updates.name = p.name;
        toUpdate.push({ id: match.id, updates });
      } else {
        toCreate.push(p);
      }
    }

    // Overwrite mode: anomalies absent from the new scan are flagged for
    // delayed removal (an anomaly that reappears has its removal cancelled).
    // Blank/manually-added rows (no ID) are left alone.
    if (overwrite) {
      const pastedIds = new Set(parsed.map((p) => p.anomId));
      for (const a of existing) {
        if (!a.anomId) continue;
        if (pastedIds.has(a.anomId)) clearRemoval(a.id);
        else scheduleRemoval(a.id, delaySec);
      }
    }

    for (const { id, updates } of toUpdate) updateAnom(id, updates);

    const created = (await Promise.all(
      toCreate.map((p) =>
        api<Anomaly>(
          `/api/maps/${activeMapId}/systems/${systemId}/anomalies`,
          { method: 'POST', body: JSON.stringify({ anomId: p.anomId, anomType: p.anomType, name: p.name }) },
        ).catch(() => null),
      ),
    )).filter((a): a is Anomaly => a !== null);

    setAnoms((prev) => [...prev, ...created].sort((a, b) => a.anomId.localeCompare(b.anomId)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMapId, systemId]);

  useEffect(() => {
    if (!activeMapId) return;

    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable
      ) return;

      const text = e.clipboardData?.getData('text') ?? '';
      const parsed = parseAnomClipboard(text);
      if (parsed.length === 0) return;

      e.preventDefault();

      const overwrite = overwriteOnPaste || shiftHeldRef.current;
      const delaySec = overwriteDelay;

      if (currentSystemId && currentSystemId !== systemId) {
        const cur = map.systems.find((s) => s.id === currentSystemId);
        const sel = map.systems.find((s) => s.id === systemId);
        const currentName  = cur ? systemDisplayName(cur) : 'unknown';
        const selectedName = sel ? systemDisplayName(sel) : 'unknown';
        setPendingAction({
          message: t('anomalies.pasteDifferentSystem', { current: currentName, selected: selectedName }),
          fn: () => processPaste(parsed, overwrite, delaySec),
          confirmLabel: t('actions.ok'),
          showDontAskAgain: false,
        });
        return;
      }

      processPaste(parsed, overwrite, delaySec);
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [activeMapId, systemId, currentSystemId, map.systems, processPaste, overwriteOnPaste, overwriteDelay, t]);

  const addAnom = async () => {
    if (!activeMapId) return;
    const anom = await api<Anomaly>(
      `/api/maps/${activeMapId}/systems/${systemId}/anomalies`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    setAnoms((prev) => [...prev, anom]);
  };

  const confirm = (message: string, action: () => void) => {
    if (shouldSkipConfirm()) { action(); return; }
    setPendingAction({ message, fn: action });
  };

  const deleteSelected = () => confirm(
    t('anomalies.deleteSelectedConfirm', { count: selected.size }),
    () => { for (const id of selected) deleteAnom(id); },
  );

  const deleteAll = () => confirm(
    t('anomalies.deleteAllConfirm', { count: anomsRef.current.length }),
    () => { for (const a of anomsRef.current) deleteAnom(a.id); },
  );

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const allChecked = anoms.length > 0 && selected.size === anoms.length;
  const someChecked = selected.size > 0 && !allChecked;
  const toggleAll = () => setSelected(allChecked ? new Set() : new Set(anoms.map((a) => a.id)));

  const handleSort = (col: SortCol) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  };

  const sortedAnoms = useMemo(() => {
    const base = typeFilter.size ? anoms.filter((a) => typeFilter.has(a.anomType)) : anoms;
    if (!sortCol) return base;
    return [...base].sort((a, b) => {
      const av = (a[sortCol] ?? '').toLowerCase();
      const bv = (b[sortCol] ?? '').toLowerCase();
      const cmp = av.localeCompare(bv);
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [anoms, sortCol, sortDir, typeFilter]);

  // Name takes any width the pane has beyond the other columns' (its <col>
  // has no width; the table's min-width still covers its own), so the others
  // stay exactly as set and a drag starts from what's on screen. Before, all
  // of them stretched and a drag seemed stuck. See utils/columnResize.
  const tableMinWidth = RESIZE_ORDER.reduce((a, c) => a + (isColVisible(c) ? colWidths[c] : 0), 0) + 24 + 28;
  const resizer = (at: ColKey) => {
    const target = edgeTarget(RESIZE_ORDER.filter(isColVisible), 'name', at);
    if (!target) return null;
    return (
      <div
        className="sig-th__resize"
        onMouseDown={(e) => {
          const th = e.currentTarget.closest('th');
          const el = target.sign === 1 ? th : th?.nextElementSibling;
          if (!el) return;
          dragColumn(e, el, target.sign, (px) =>
            setColWidths((prev) => ({ ...prev, [target.col]: px })));
        }}
      />
    );
  };

  const sortInd = (col: SortCol) =>
    sortCol === col ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';

  // Headless: hand the rows and the latest actions to the signatures table.
  const actionsRef = useRef({ updateAnom, deleteAnom, clearRemoval });
  useEffect(() => { actionsRef.current = { updateAnom, deleteAnom, clearRemoval }; });
  useEffect(() => {
    if (!headless) return;
    useMergedAnoms.setState({ cur: {
      systemId, anoms, removing,
      update: (id, patch) => actionsRef.current.updateAnom(id, patch),
      remove: (id) => actionsRef.current.deleteAnom(id),
      keep:   (id) => actionsRef.current.clearRemoval(id),
    } });
  }, [headless, systemId, anoms, removing]);
  useEffect(() => {
    if (!headless) return;
    return () => useMergedAnoms.setState((s) => (s.cur?.systemId === systemId ? { cur: null } : s));
  }, [headless, systemId]);

  if (headless) {
    return pendingAction ? (
      <ConfirmModal
        message={pendingAction.message}
        onConfirm={() => { pendingAction.fn(); setPendingAction(null); }}
        onCancel={() => setPendingAction(null)}
        confirmLabel={pendingAction.confirmLabel}
        showDontAskAgain={pendingAction.showDontAskAgain}
      />
    ) : null;
  }

  return (
    <>
    {pendingAction && (
      <ConfirmModal
        message={pendingAction.message}
        onConfirm={() => { pendingAction.fn(); setPendingAction(null); }}
        onCancel={() => setPendingAction(null)}
        confirmLabel={pendingAction.confirmLabel}
        showDontAskAgain={pendingAction.showDontAskAgain}
      />
    )}
    <div className="sig-pane">
      {anoms.length === 0 && (
        <p className="sig-pane__hint">{t('anomalies.pasteHint')}</p>
      )}
      {/* Filters and actions share ONE row. This pane is tall and vertical space
          is the scarce resource here, so the two no longer take a line each.
          The filter is placed on the left with CSS `order` rather than by
          moving the markup, which keeps the tab order (actions first) intact. */}
      <div className="sig-pane__controls">
      {canEdit && (
        <div className="sig-pane__toolbar">
          <button className="icon-btn" onClick={addAnom} title={t('anomalies.addAnomaly')}>{t('anomalies.addAnomaly')}</button>
          <label
            className={`sig-overwrite-toggle${overwriteOnPaste ? ' sig-overwrite-toggle--active' : ''}`}
            data-tooltip={t('anomalies.overwriteTooltip')}
          >
            <input
              type="checkbox"
              className="map-sidebar__toggle-input"
              checked={overwriteOnPaste}
              onChange={(e) => setOverwriteOnPaste(e.target.checked)}
            />
            <span>{t('anomalies.overwriteToggle')}</span>
          </label>
          <Select
            value={String(overwriteDelay)}
            onChange={(v) => setOverwriteDelay(Number(v))}
            ariaLabel={t('anomalies.removeDelayLabel')}
            title={t('anomalies.removeDelayTooltip')}
            options={OVERWRITE_DELAY_OPTIONS.map((s) => ({
              value: String(s),
              label: s === 0 ? t('anomalies.removeDelayInstant') : formatDelay(s),
            }))}
          />
          {selected.size > 0 && (
            <button className="sig-toolbar-btn sig-toolbar-btn--danger" onClick={deleteSelected}>
              {t('anomalies.deleteSelected', { count: selected.size })}
            </button>
          )}
          {anoms.length > 0 && (
            <button className="sig-toolbar-btn sig-toolbar-btn--danger" onClick={deleteAll}>
              {t('anomalies.deleteAll')}
            </button>
          )}
        </div>
      )}

      {anoms.length > 0 && (
        <div className="sig-pane__filter" role="group" aria-label={t('anomalies.filterLabel')}>
          {ANOM_TYPE_FILTER_ORDER.map((type) => (
            <button
              key={type}
              type="button"
              className={`sig-filter-chip sig-filter-chip--${type}${typeFilter.has(type) ? ' sig-filter-chip--active' : ''}`}
              aria-pressed={typeFilter.has(type)}
              onClick={() => toggleTypeFilter(type)}
            >
              {t(`anomType.${type}`)}
            </button>
          ))}
          {typeFilter.size > 0 && (
            <button type="button" className="sig-filter-clear" onClick={() => setTypeFilter(new Set())}>
              {t('anomalies.filterClear')}
            </button>
          )}
          <div className="sig-col-menu" ref={colMenuRef}>
            <button
              type="button"
              className={`icon-btn sig-col-menu__btn${hiddenCols.size > 0 ? ' sig-col-menu__btn--active' : ''}`}
              onClick={() => setColMenuOpen((o) => !o)}
              aria-expanded={colMenuOpen}
              aria-label={t('anomalies.columns')}
              data-tooltip={t('anomalies.columns')}
            >
              <ColumnsIcon size={14} weight="regular" />
            </button>
            {colMenuOpen && (
              <div className="sig-col-menu__pop" role="menu">
                <div className="sig-col-menu__title">{t('anomalies.columns')}</div>
                {HIDEABLE_COLS.map(({ key, labelKey }) => (
                  <label key={key} className="sig-col-menu__item">
                    <input
                      type="checkbox"
                      checked={isColVisible(key)}
                      onChange={() => toggleCol(key)}
                    />
                    <span>{t(labelKey)}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      </div>

      {anoms.length === 0 ? (
        <div className="sig-pane__empty">{t('anomalies.empty')}</div>
      ) : sortedAnoms.length === 0 ? (
        <div className="sig-pane__empty">{t('anomalies.noMatchFilter')}</div>
      ) : (
        <div className="sig-table-wrap">
        <table className="sig-table" style={{ minWidth: tableMinWidth }}>
          <colgroup>
            <col className="sig-col--check" />
            <col style={{ width: colWidths.id }} />
            <col style={{ width: colWidths.type }} />
            <col />
            {isColVisible('notes')   && <col style={{ width: colWidths.notes }} />}
            {isColVisible('created') && <col style={{ width: colWidths.created }} />}
            {isColVisible('updated') && <col style={{ width: colWidths.updated }} />}
            <col className="sig-col--actions" />
          </colgroup>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  className="sig-checkbox"
                  checked={allChecked}
                  ref={(el) => { if (el) el.indeterminate = someChecked; }}
                  onChange={toggleAll}
                />
              </th>
              <th className="sig-th sig-th--sortable" onClick={() => handleSort('anomId')}>
                {t('anomalies.colId')}{sortInd('anomId')}
                {resizer('id')}
              </th>
              <th className="sig-th sig-th--sortable" onClick={() => handleSort('anomType')}>
                {t('anomalies.colType')}{sortInd('anomType')}
                {resizer('type')}
              </th>
              <th className="sig-th sig-th--sortable" onClick={() => handleSort('name')}>
                {t('anomalies.colName')}{sortInd('name')}
                {resizer('name')}
              </th>
              {isColVisible('notes') && (
                <th className="sig-th">
                  {t('anomalies.colNotes')}
                  {resizer('notes')}
                </th>
              )}
              {isColVisible('created') && (
                <th className="sig-th sig-th--sortable sig-th--time" onClick={() => handleSort('createdAt')}>
                  {t('anomalies.colAge')}{sortInd('createdAt')}
                  {resizer('created')}
                </th>
              )}
              {isColVisible('updated') && (
                <th className="sig-th sig-th--sortable sig-th--time" onClick={() => handleSort('updatedAt')}>
                  {t('anomalies.colUpdated')}{sortInd('updatedAt')}
                  {resizer('updated')}
                </th>
              )}
              <th className="sig-cell--actions" />
            </tr>
          </thead>
          <tbody>
            {sortedAnoms.map((anom) => (
              <tr
                key={anom.id}
                className={`${selected.has(anom.id) ? 'sig-row--selected' : ''} ${anom.anomType === 'unknown' ? 'sig-row--unknown' : ''} ${removing.has(anom.id) ? 'sig-row--removing' : ''}`}
                style={removing.has(anom.id) && overwriteDelay > 0 ? { animationDuration: `${overwriteDelay}s` } : undefined}
              >
                <td>
                  <input
                    type="checkbox"
                    className="sig-checkbox"
                    checked={selected.has(anom.id)}
                    onChange={() => toggleSelect(anom.id)}
                  />
                </td>
                <td>
                  <input
                    className="sig-input sig-input--id"
                    value={anom.anomId}
                    onChange={(e) => updateAnom(anom.id, { anomId: e.target.value.toUpperCase() })}
                    placeholder="ABC-123"
                    maxLength={7}
                    spellCheck={false}
                  />
                </td>
                <td>
                  <Select
                    className="sig-type-select"
                    value={anom.anomType}
                    onChange={(v) => updateAnom(anom.id, { anomType: v as AnomType })}
                    options={ANOM_TYPE_OPTIONS.map((at) => ({
                      value: at,
                      text:  anomTypeLabel(at),
                      label: <span className={`sig-select--type-${at}`}>{anomTypeLabel(at)}</span>,
                    }))}
                  />
                </td>
                <td>
                  <input
                    className="sig-input"
                    value={anom.name}
                    onChange={(e) => updateAnom(anom.id, { name: e.target.value })}
                    placeholder={t('anomalies.namePlaceholder')}
                  />
                </td>
                {isColVisible('notes') && (
                  <td className="sig-notes-cell">
                    <NotesEditor
                      value={anom.notes}
                      onChange={(v) => updateAnom(anom.id, { notes: v })}
                      compact
                      readOnly={!canEdit}
                    />
                  </td>
                )}
                {isColVisible('created') && (
                  <ElapsedCell
                    iso={anom.createdAt}
                    byCharId={anom.createdByCharId}
                    byName={anom.createdByName}
                    className="sig-td--time"
                  />
                )}
                {isColVisible('updated') && <ElapsedCell iso={anom.updatedAt} className="sig-td--time sig-td--updated" />}
                <td className="sig-cell--actions">
                  {canEdit && (
                    <button
                      className="icon-btn icon-btn--danger"
                      onClick={() => deleteAnom(anom.id)}
                      title={t('actions.delete')}
                    ><XIcon size={12} weight="bold" /></button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </div>
    </>
  );
}
