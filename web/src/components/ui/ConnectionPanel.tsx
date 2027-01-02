import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { mass, timeAgo } from '../../i18n/format';
import { isProtectedGate } from '../../utils/gateProtection';
import { useMapStore } from '../../store/mapStore';
import { useConnectionJumps, useJumpLogStore, type JumpRow } from '../../store/jumpLogStore';
import { useWormholeTypes } from '../../hooks/useWormholeTypes';
import { useNow30s } from '../../hooks/useNow30s';
import { useCanEdit } from '../../hooks/useCanEdit';
import { systemDisplayName } from '../../utils/systemName';
import { useCharacterLocation } from '../../hooks/useCharacterLocation';
import { WHTypeInfo } from './WHTypeInfo';
import { Select } from './Select';
import { RollPlanPanel } from './RollPlanPanel';
import { readPlan, nextSave, pruneObs, addPass, undoLastPass, calcRollerSide, passesFromLocalStack, type SharedRollPlan, type HoleState } from '../../utils/rollPlanner';
import { useAuth } from '../../context/AuthContext';
import { serverNow } from '../../utils/serverClock';
import { inferredSize } from '../../utils/wormholeSize';
import { SIDE_KEY, clampSide, readSideWidth } from '../../utils/panelSideWidth';
import { effectiveExpiryMs, lifeBucket, knownMaxLifeHours } from '../../utils/whLifetime';
import { ConfirmModal } from './ConfirmModal';
import { IconPickerDialog } from './IconPickerDialog';
import { FloatingPanel, type PanelGeometry } from './FloatingPanel';
import { useUserSetting } from '../../hooks/useUserSetting';
import { XIcon, TagIcon, ArrowSquareOutIcon } from '../../icons';
import { DynamicIcon } from '../DynamicIcon';
import { api } from '../../api/client';
import { useScopeHeld } from '../../hooks/useScopeHeld';
import { promptForScope } from '../../utils/scopePrompt';
import { scheduleSigRemoval } from '../../store/sigRemovalQueue';
import { useFlagPresets } from '../../hooks/useFlagPresets';
import { useOrgFlagPresets } from '../../hooks/useOrgFlagPresets';
import type { MassStatus, TimeStatus, ConnectionSize, Signature, SystemClass } from '../../types';
import {
  massRange, collapseState, passOutcome, safePassesLeft, flipSide,
  loadRoller, saveRoller, loadSession, clearSession,
  ROLLER_PRESETS, PROP_MASS,
  type RollerShip, type RollSide,
} from '../../utils/rolling';

// Common rolling-mass presets, in kg
const PRESETS: Array<{ label: string; kg: number }> = [
  { label: '+ Frigate (1.5)',  kg:   1_500_000 },
  { label: '+ Cruiser (12)',   kg:  12_000_000 },
  { label: '+ HIC (15)',       kg:  15_000_000 },
  { label: '+ BS cold (100)',  kg: 100_000_000 },
  { label: '+ BS hot (200)',   kg: 200_000_000 },
  { label: '+ Dread (1300)',   kg: 1_300_000_000 },
];

// Where the floating connection window opens the first time, before the pilot
// has dragged it anywhere. Deliberately modest: the docked strip used to take a
// third of the viewport, and the point of the window is to stop doing that.
const DEFAULT_GEO: PanelGeometry = { x: 120, y: 120, w: 560, h: 420 };

// Compact mass for button labels: "200M", "1.3B".
function massShort(kg: number): string {
  if (kg >= 1_000_000_000) return `${(kg / 1_000_000_000).toFixed(1)}B`;
  return `${Math.round(kg / 1_000_000)}M`;
}

function deriveStatus(remainingFraction: number): MassStatus {
  if (remainingFraction <= 0.10) return 'critical';
  if (remainingFraction <= 0.50) return 'destabilized';
  return 'stable';
}

// Inverse of deriveStatus: the most-remaining edge of each status band. Used
// when the pilot picks a mass status by hand (they eyeballed the hole in-game,
// or someone else rolled it) so the rolling calculator reflects that state
// instead of only counting passes it saw. Each maps to the boundary — the
// optimistic edge — of its band: destabilized = 50% left, critical = 10% left.
const STATUS_REMAINING_FRACTION: Record<MassStatus, number> = {
  stable:       1.0,
  moreThan50:   1.0,
  destabilized: 0.50,
  critical:     0.10,
};
function massUsedForStatus(status: MassStatus, totalMass: number): number {
  return Math.round(totalMass * (1 - STATUS_REMAINING_FRACTION[status]));
}

// Match a sig's `whLeadsTo` against the other endpoint. The dropdown can
// store either a class abbrev ("C2") or a system name ("J123456"), so we
// accept either.
function sigPointsAtOther(
  sig:  Signature,
  otherClass: string,
  otherName:  string,
): boolean {
  if (!sig.whType || !sig.whLeadsTo) return false;
  const target = sig.whLeadsTo.toUpperCase();
  return target === otherClass.toUpperCase() ||
         target === otherName.toUpperCase();
}

// Given the signatures on both endpoint systems, find a WH code from a sig
// whose leads-to matches the other endpoint. Prefer a non-K162 code since
// K162 carries no mass spec — the other side has the real WH type.
function detectWhType(
  srcSigs: Signature[],
  tgtSigs: Signature[],
  src:     { systemClass: SystemClass; name: string },
  tgt:     { systemClass: SystemClass; name: string },
): string | null {
  const matches: string[] = [];
  for (const s of srcSigs) {
    if (sigPointsAtOther(s, tgt.systemClass, tgt.name)) matches.push(s.whType.toUpperCase());
  }
  for (const s of tgtSigs) {
    if (sigPointsAtOther(s, src.systemClass, src.name)) matches.push(s.whType.toUpperCase());
  }
  if (matches.length === 0) return null;
  return matches.find(t => t !== 'K162') ?? matches[0];
}

// Roller mass field, in millions of kg. Holds its own text while you type, so
// clearing it to retype (100 -> 200) works: a fully controlled number input
// snaps the last digit straight back, because "" isn't a number. Focus or a
// double-click selects the whole value for the same reason.
function MassInput({ valueM, onCommit }: { valueM: number; onCommit: (m: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const selectAll = (e: { currentTarget: HTMLInputElement }) => e.currentTarget.select();
  return (
    <input type="number" min={0} step={5}
      value={draft ?? String(valueM)}
      onFocus={selectAll}
      onDoubleClick={selectAll}
      onChange={(e) => {
        setDraft(e.target.value);
        const m = parseFloat(e.target.value);
        if (!isNaN(m)) onCommit(m);
      }}
      onBlur={() => setDraft(null)} />
  );
}

// Mass used so far, in millions of kg, typed in by the pilot. Unlike the roller
// fields it's shared (it goes to the server), so it's only sent once they're
// done: Enter or leaving the field, not on every keystroke.
function UsedMassInput({ valueM, disabled, onCommit }: {
  valueM: number; disabled: boolean; onCommit: (m: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = String(Math.round(valueM * 10) / 10);
  const commit = () => {
    if (draft === null) return;
    const m = parseFloat(draft);
    setDraft(null);
    if (!isNaN(m) && m >= 0 && String(m) !== shown) onCommit(m);
  };
  return (
    <input type="number" min={0} step={10} disabled={disabled}
      value={draft ?? shown}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') { e.stopPropagation(); setDraft(null); }
      }} />
  );
}

export function ConnectionPanel() {
  const { t } = useTranslation();
  // Without the ship scope there is never a current ship: the button says so
  // and offers to enable it, rather than looking like you're in no ship.
  const shipHeld = useScopeHeld('ship');
  const fmtMass = (kg: number) => mass(t, kg);
  const collapseLabel: Record<string, string> = {
    open:      t('connPanel.collapse.open'),
    maybe:     t('connPanel.collapse.maybe'),
    collapsed: t('connPanel.collapse.collapsed'),
  };
  const { map, selectedConnectionId, updateConnection: rawUpdate, removeConnection: rawRemove, selectConnection } =
    useMapStore();
  const whTypes = useWormholeTypes();
  const now     = useNow30s();
  const canEdit = useCanEdit();
  const location = useCharacterLocation();

  // Rolling state. The roller ship (cold/hot mass) is a per-pilot preference.
  // Every pass is recorded in the connection's shared roll plan (its pass
  // list), so Undo pass works after a restart, on another device and for
  // anyone on the map, and the plan's "Back a step" takes back the same
  // passes. Which side this pilot's roller is on comes from their own passes
  // in that list (calcRollerSide), so it follows an undo made by anyone.
  const [roller, setRoller] = useState<RollerShip>(() => loadRoller());
  const me = useAuth().user?.characterId;
  const [pendingPass, setPendingPass] = useState<{ kg: number; hot: boolean; strand: boolean } | null>(null);
  const [sessionConnId, setSessionConnId] = useState<string | undefined>(undefined);
  // "Custom" ship explicitly chosen from the preset dropdown. Needed because the
  // preset name is otherwise derived purely from the cold/hot masses — so picking
  // "Custom" while the masses still match a preset would snap straight back. This
  // flag makes the choice stick so the pilot can then type their own masses.
  const [rollerCustom, setRollerCustom] = useState(false);
  // Open state for the connection-flag icon picker.
  const [flagPickerOpen, setFlagPickerOpen] = useState(false);
  // Saved flag templates: the org's standardised set first, then the pilot's
  // own. Applying one is an ordinary field update, so it syncs, undoes and
  // renders on the edge exactly like a hand-set flag.
  const [myPresets]  = useFlagPresets();
  const orgPresets   = useOrgFlagPresets();
  // Signatures on the two endpoint systems — feeds both the WH-type auto-detect
  // and the per-end "backing signature" link dropdowns below.
  const [endpointSigs, setEndpointSigs] = useState<{ src: Signature[]; tgt: Signature[] }>({ src: [], tgt: [] });

  // Docked strip vs floating window. Floating is the default: docked, this panel
  // is six columns of controls and took roughly a third of the viewport, over
  // the map it describes. Both the choice and the window geometry are
  // cross-device settings, so the panel comes back where it was left.
  const [floating, setFloating] = useUserSetting<boolean>('nexum.connPanel.float', true);
  // Beside the map, the docked panel is a column in the system panel's slot and
  // at its width. Left as the row-mode strip, its columns wouldn't shrink, so in
  // that row it pushed the map to zero width and filled the screen.
  const sideBySide = useMapStore((s) => s.panelSideBySide);
  const asColumn = !floating && sideBySide;
  // The column's width is the system panel's: same setting, same handle, so
  // resizing either one sets both.
  const [sideWidth, setSideWidth] = useState(readSideWidth);
  const onSideResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sideWidth;
    let next = startW;
    const onMove = (ev: MouseEvent) => {
      next = clampSide(startW + (startX - ev.clientX));
      setSideWidth(next);
    };
    const onUp = () => {
      localStorage.setItem(SIDE_KEY, String(next));
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };
  const [savedGeo, setSavedGeo] = useUserSetting<PanelGeometry>('nexum.connPanel.geometry', DEFAULT_GEO);
  // Height follows the content until the pilot drags the corner. A stargate link
  // is two lines and a button; a wormhole with a jump log is many times that, and
  // one fixed height cannot serve both without leaving the short one mostly
  // empty. Dragging the corner is taken as "I want this size" and ends it.
  const [autoHeight, setAutoHeight] = useUserSetting<boolean>('nexum.connPanel.autoHeight', true);

  // No-op the mutation calls when the user lacks topology permission. The
  // panel still renders so readonly users can inspect the connection.
  const updateConnection: typeof rawUpdate = (...args) => { if (canEdit) rawUpdate(...args); };
  const removeConnection: typeof rawRemove = (...args) => { if (canEdit) rawRemove(...args); };

  const conn = map.connections.find((c) => c.id === selectedConnectionId);
  const src = conn ? map.systems.find((s) => s.id === conn.sourceId) : undefined;
  const tgt = conn ? map.systems.find((s) => s.id === conn.targetId) : undefined;

  // Fetch the signatures on both endpoint systems whenever the selected
  // connection (or its endpoints) changes. Held in state so both the WH-type
  // auto-detect and the link dropdowns read the same list. Cleared for
  // gate / Ansiblex links, which are never wormholes.
  useEffect(() => {
    if (!conn || !src || !tgt || !map.id || conn.connectionType !== 'standard') {
      // Deliberate: clears this pane's own state when the record it shows changes.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEndpointSigs({ src: [], tgt: [] });
      return;
    }
    let cancelled = false;
    Promise.all([
      api<Signature[]>(`/api/maps/${map.id}/systems/${src.id}/signatures`).catch(() => [] as Signature[]),
      api<Signature[]>(`/api/maps/${map.id}/systems/${tgt.id}/signatures`).catch(() => [] as Signature[]),
    ]).then(([s, tg]) => { if (!cancelled) setEndpointSigs({ src: s, tgt: tg }); });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn?.id, src?.id, tgt?.id, map.id, conn?.connectionType]);

  // Jump log for the selected wormhole connection. Fetched once per connection
  // (SSE keeps it live after that via jumpLogStore). Read from the store so live
  // `jump.logged` events update the panel without a refetch.
  const jumps = useConnectionJumps(conn?.id ?? null);
  const [jumpLogFolded, setJumpLogFolded] = useUserSetting<boolean>('nexum.connPanel.jumpLogFolded', false);
  useEffect(() => {
    if (!conn || !map.id || conn.connectionType !== 'standard') return;
    const cid = conn.id;
    let cancelled = false;
    api<JumpRow[]>(`/api/maps/${map.id}/connections/${cid}/jumps`)
      .then((rows) => { if (!cancelled) useJumpLogStore.getState().seed(cid, rows); })
      .catch(() => { /* best-effort */ });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn?.id, conn?.connectionType, map.id]);

  // Auto-detect the WH type from the fetched endpoint signatures. Only fills if
  // conn.type is strictly `null` (never touched) so manual entries — including
  // manual clearing to '' — are never overwritten. Already-set K162 may be
  // upgraded to the real code from the other side.
  useEffect(() => {
    if (!conn || !src || !tgt || conn.connectionType !== 'standard') return;
    if (conn.type !== null && conn.type.toUpperCase() !== 'K162') return;
    const detected = detectWhType(endpointSigs.src, endpointSigs.tgt, src, tgt);
    if (!detected) return;
    if (conn.type && conn.type.toUpperCase() === 'K162' && detected === 'K162') return;
    updateConnection(conn.id, { type: detected });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn?.id, endpointSigs]);

  // Default the connection's size from its wormhole type's SDE max-jump-mass,
  // once per (connection, type). Leaves manual size changes intact (the key
  // only changes when the *type* changes), and never overrides a code we can't
  // size yet (waits for the types to load). Wormhole connections only.
  const sizeSyncedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!conn || conn.connectionType !== 'standard') return;
    const code = conn.type?.toUpperCase() ?? null;
    // Re-runs when an endpoint's class arrives, not just when the code changes:
    // a K162 drawn before the far system resolved still gets capped.
    const key = `${conn.id}:${code ?? ''}:${src?.systemClass ?? ''}:${tgt?.systemClass ?? ''}`;
    if (key === sizeSyncedFor.current) return;

    const next = inferredSize({
      code, whTypes, currentSize: conn.size,
      classA: src?.systemClass, classB: tgt?.systemClass,
    });
    // Nothing to apply. Leave the key unset while the types are still loading so
    // a known code still syncs once they arrive.
    if (!next) { if (code && whTypes[code]) sizeSyncedFor.current = key; return; }

    sizeSyncedFor.current = key;
    if (next !== conn.size) updateConnection(conn.id, { size: next });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn?.id, conn?.type, conn?.connectionType, conn?.size, src?.systemClass, tgt?.systemClass, whTypes]);

  // Persist the roller config whenever the pilot tweaks it.
  useEffect(() => { saveRoller(roller); }, [roller]);

  // Escape closes the panel, so it is dismissable without hunting for a button.
  // Skipped while either of this panel's own dialogs is up — those close on
  // Escape themselves, and stealing the key would shut the whole panel instead
  // of the dialog in front of it.
  useEffect(() => {
    if (!selectedConnectionId || flagPickerOpen || pendingPass) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') selectConnection(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedConnectionId, flagPickerOpen, pendingPass, selectConnection]);

  // A new connection selected: start its panel afresh. Done during render
  // (React's "adjust state on prop change" pattern), so there's no extra commit.
  if (conn?.id !== sessionConnId) {
    setSessionConnId(conn?.id);
    setPendingPass(null);
    setRollerCustom(false);
  }

  // Undo history this browser kept before passes were shared: added to the
  // connection's pass list once, then dropped from the browser.
  const connId = conn?.id;
  const connPlan = conn?.rollPlan;
  const connUsed = conn?.massUsed ?? 0;
  const connType = conn?.type;
  useEffect(() => {
    if (!connId || !canEdit || me == null) return;
    const s = loadSession(connId);
    if (!s.stack.length) return;
    clearSession(connId);
    const spec = connType ? whTypes[connType.toUpperCase()] : undefined;
    if (!spec || !(spec.totalMass > 0)) return;
    const plan = readPlan(connPlan);
    const next = passesFromLocalStack(plan, s.stack, {
      name: roller.name, hotKg: roller.hotKg, coldKg: roller.coldKg, by: me, side: s.side,
      massUsed: connUsed, at: new Date(serverNow()).toISOString(),
    });
    if (next) rawUpdate(connId, { rollPlan: nextSave(next, plan) });
  }, [connId, connPlan, connUsed, connType, canEdit, me, roller, whTypes, rawUpdate]);

  if (!conn) return null;

  const update = (updates: Parameters<typeof updateConnection>[1]) =>
    updateConnection(conn.id, updates);

  // Candidate sigs for the per-end "backing signature" link: wormholes, plus
  // unclassified sigs (an unscanned hole). Labelled by sig code + WH type.
  const linkSigs = (list: Signature[]) =>
    list.filter((s) => s.sigType === 'wormhole' || s.sigType === 'unknown');
  const sigLabel = (s: Signature) => {
    const code = s.sigId || t('connPanel.sigUnnamed');
    return s.whType ? `${code} · ${s.whType}` : code;
  };

  // A catalog entry with no mass (K162: its numbers belong to the other end's
  // type) is no spec at all. Treated as one, it read as a hole with nothing
  // left and showed COLLAPSED, max jump "—".
  const rawSpec = conn.type ? whTypes[conn.type.toUpperCase()] : undefined;
  const whSpec = rawSpec && rawSpec.totalMass > 0 ? rawSpec : undefined;
  const massUsed = conn.massUsed ?? 0;

  // Another ship through the hole: recorded in the roll plan's pass list like
  // every pass, so it can be taken back later.
  const addTraffic = (label: string, kg: number) => {
    const other = label.replace(/^\+\s*/, '').replace(/\s*\([^)]*\)$/, '');
    commitRoll(addPass(rollPlan, {
      shipId: '', other, hot: false, out: false, kg,
      at: new Date(serverNow()).toISOString(), usedAfter: massUsed + kg,
    }), kg);
  };

  // The shared roll plan. States the hole showed are tied to the mass through
  // when they were seen, so anything that takes mass off or retypes it has to
  // take back the states seen past it (they no longer describe the hole).
  const rollPlan = readPlan(conn.rollPlan);
  const side: RollSide = calcRollerSide(rollPlan, me);
  // Every save of the plan counts on from the one it was made from (see
  // nextSave), even an emptied plan, so a stale save is always caught.
  const saved = (p: SharedRollPlan) => nextSave(p, rollPlan);
  const obsPatch = (next: number, clear = false): { rollPlan?: SharedRollPlan | null } => {
    if (!rollPlan.obs.length) return {};
    const p = clear ? { ...rollPlan, obs: [] } : pruneObs(rollPlan, next);
    return p === rollPlan ? {} : { rollPlan: saved(p) };
  };

  // The mass that has gone through, from a pass or typed in by the pilot.
  const setMassUsed = (kg: number, clearObs = false) => {
    if (!whSpec) return;
    const next = Math.max(0, kg);
    // Derive the status from the WORST-case remaining — the same basis as the
    // calculator's fill bar and pass warnings — so a pass that pushes the hole
    // into the critical band flags Critical, not just Destabilized. Deriving
    // from nominal here lagged: the bar went red while the dropdown stayed
    // destabilized.
    const r = massRange(whSpec.totalMass, next);
    const nextStatus = deriveStatus(r.worstRemaining / (r.worstTotal || 1));
    update({ massUsed: next, massStatus: nextStatus, ...rollBrokenPatch(next), ...obsPatch(next, clearObs) });
  };

  // A step of the shared roll plan: the plan, the mass it moved, and what the
  // hole showed, in one update so everyone sees them land together. A state
  // seen is the truth about the hole, so it sets the mass status; "closed"
  // breaks the link like any collapse, and taking that back restores it.
  const OBS_STATUS: Record<HoleState, MassStatus> = { fresh: 'stable', reduced: 'destabilized', crit: 'critical', closed: 'critical' };
  const commitRoll = (plan: SharedRollPlan, kgDelta: number) => {
    if (!whSpec) return;
    const next = Math.max(0, massUsed + kgDelta);
    const patch: Parameters<typeof updateConnection>[1] = { rollPlan: saved(plan) };
    if (kgDelta !== 0) {
      const r = massRange(whSpec.totalMass, next);
      Object.assign(patch, { massUsed: next, massStatus: deriveStatus(r.worstRemaining / (r.worstTotal || 1)), ...rollBrokenPatch(next) });
    }
    const seen = plan.obs.filter((o) => o.used === next).pop();
    if (seen) patch.massStatus = OBS_STATUS[seen.state];
    const wasClosed = rollPlan.obs.some((o) => o.state === 'closed');
    const isClosed = plan.obs.some((o) => o.state === 'closed');
    if (isClosed && !conn.broken) patch.broken = true;
    if (!isClosed && wasClosed && conn.broken && !('broken' in patch)) patch.broken = false;
    update(patch);
  };

  // Past even the best-case total, the hole is gone: mark the link broken, the
  // same as a vanished sig, so auto-remove clears it. Backing out of that (undo,
  // reset) restores it, but only a link the roll broke. One broken for another
  // reason, like its sig disappearing, stays broken.
  const rollBrokenPatch = (next: number): { broken?: boolean } => {
    if (!whSpec || !conn) return {};
    const was = collapseState(whSpec.totalMass, massUsed) === 'collapsed';
    const now = collapseState(whSpec.totalMass, next) === 'collapsed';
    if (now && !conn.broken) return { broken: true };
    if (!now && was && conn.broken) return { broken: false };
    return {};
  };

  // A roller pass: recorded in the shared pass list (which also moves the
  // roller to the other side, see calcRollerSide).
  const applyPass = (kg: number, hot: boolean) => {
    if (!conn || !whSpec) return;
    commitRoll(addPass(rollPlan, {
      shipId: '', other: roller.name.slice(0, 40) || '?', roller: true, by: me, hot, out: side === 'home', kg,
      at: new Date(serverNow()).toISOString(), usedAfter: massUsed + kg,
    }), kg);
  };

  // Click handler for a pass button — confirm first if it would collapse the hole.
  const onPass = (kg: number, hot: boolean) => {
    if (!whSpec) return;
    if (passOutcome(whSpec.totalMass, massUsed, kg) === 'collapse') {
      setPendingPass({ kg, hot, strand: flipSide(side) === 'far' });
      return;
    }
    applyPass(kg, hot);
  };

  // Takes back the last pass, whoever flew it and from wherever. A calculator
  // pass taken back puts its roller back where it was, for everyone.
  const undoPass = () => {
    if (!conn || !rollPlan.passes.length) return;
    const r = undoLastPass(rollPlan);
    commitRoll(r.plan, -r.kgOff);
  };

  // Typed in: what's known to have gone through (the jump log, the fleet's own
  // count). The passes stay, so they can still be taken back.
  const enterMassUsed = (kg: number) => {
    if (!conn) return;
    setMassUsed(kg, true);
  };

  const resetRoll = () => {
    if (!conn) return;
    // The plan's ships stay; its passes and states start again with the mass.
    const plan = rollPlan.passes.length || rollPlan.obs.length
      ? { rollPlan: saved({ ships: rollPlan.ships, passes: [], obs: [] }) } : {};
    update({ massUsed: 0, massStatus: 'stable', ...rollBrokenPatch(0), ...plan });
  };

  // Picking a mass status by hand also seeds massUsed to that band's boundary,
  // so the rolling calculator's remaining estimate reflects the chosen state
  // (setting Critical drops "left" to ~10%, not the full bar). The passes
  // flown stay in the roll plan, so they can still be taken back.
  const changeMassStatus = (status: MassStatus) => {
    if (whSpec) update({ massStatus: status, massUsed: massUsedForStatus(status, whSpec.totalMass), ...obsPatch(0, true) });
    else        update({ massStatus: status });
  };

  // Wormhole-only fields (type, sig link, mass / time / size, rolling calc)
  // don't apply to stargates or Ansiblex jump bridges — only 'standard' links.
  const isWormhole = conn.connectionType === 'standard';
  // A real stargate can never be removed, so don't offer to.
  const lockedGate = isProtectedGate(conn, map);

  // The backing sigs each end links to, as loaded for this panel.
  const linkedSigs = ([
    [conn.sourceId, conn.sourceSignatureId, endpointSigs.src],
    [conn.targetId, conn.targetSignatureId, endpointSigs.tgt],
  ] as Array<[string, string | null, Signature[]]>).flatMap(([systemId, sigId, sigs]) => {
    const sig = sigId ? sigs.find((x) => x.id === sigId) : undefined;
    return sig ? [{ systemId, sig }] : [];
  });

  const body = (
    <aside className={`system-panel${floating ? ' system-panel--float' : ''}${asColumn ? ' system-panel--conn-side' : ''}`}>
      {/* Title + broken banner stack as one left column, so the banner sits
          directly under the connection name and wraps within it instead of
          becoming its own squeezed column that overlaps on narrow screens. */}
      {/* Floating mode draws its own title bar, so the header below would be a
          duplicate title inside the window — and with nothing left in it the
          column would still sit in the flex row contributing a gap, reading as
          an indent on everything after it. Dropped entirely unless the broken
          banner needs somewhere to live. */}
      {(!floating || conn.broken) && (
      <div className="conn-headcol">
        {!floating && (
          <div className="system-panel__header">
            <h2 className="system-panel__title">
              {src ? systemDisplayName(src) : '?'} → {tgt ? systemDisplayName(tgt) : '?'}
            </h2>
            <button
              className="icon-btn"
              onClick={() => setFloating(true)}
              title={t('panel.undock')}
              aria-label={t('panel.undock')}
            >
              <ArrowSquareOutIcon size={14} weight="regular" />
            </button>
            <button
              className="icon-btn"
              onClick={() => selectConnection(null)}
              title={t('actions.close')}
              aria-label={t('actions.close')}
            >
              <XIcon size={14} weight="bold" />
            </button>
          </div>
        )}

        {conn.broken && (
          <div className="conn-broken-banner">
            {/* Say why it broke: a roll past collapse, not a deleted sig. */}
            <span className="conn-broken-banner__text">
              {whSpec && collapseState(whSpec.totalMass, massUsed) === 'collapsed'
                ? t('connPanel.brokenNoticeRolled')
                : t('connPanel.brokenNotice')}
            </span>
            <button
              type="button"
              className="sys-btn"
              disabled={!canEdit}
              onClick={() => update({ broken: false })}
              title={t('connPanel.restoreTitle')}
            >
              {t('connPanel.restore')}
            </button>
          </div>
        )}
      </div>
      )}

      {!isWormhole && (
        <p className="conn-gate-note">
          {t(conn.connectionType === 'jumpgate' ? 'connPanel.jumpgateNote' : 'connPanel.gateNote')}
        </p>
      )}

      {isWormhole && (<>
      {/* Column 1 — wormhole type + backing signatures */}
      <div className="conn-col conn-col--wh">
      <label className="field">
        <span>{t('connPanel.whType')} <WHTypeInfo code={conn.type} /></span>
        <input
          type="text"
          value={conn.type ?? ''}
          onChange={(e) => update({ type: e.target.value.toUpperCase() })}
          placeholder={t('connPanel.whTypePlaceholder')}
        />
      </label>

      {conn.connectionType === 'standard' && (
        <div className="conn-siglink">
          <div className="conn-siglink__label">{t('connPanel.sigLink')}</div>
          <label className="field">
            <span>{t('connPanel.sigInSystem', { system: src ? systemDisplayName(src) : '?' })}</span>
            <Select
              value={conn.sourceSignatureId ?? ''}
              disabled={!canEdit}
              onChange={(v) => update({ sourceSignatureId: v || null })}
              options={[
                { value: '', label: t('connPanel.sigNone') },
                ...linkSigs(endpointSigs.src).map((s) => ({ value: s.id, label: sigLabel(s) })),
              ]}
            />
          </label>
          <label className="field">
            <span>{t('connPanel.sigInSystem', { system: tgt ? systemDisplayName(tgt) : '?' })}</span>
            <Select
              value={conn.targetSignatureId ?? ''}
              disabled={!canEdit}
              onChange={(v) => update({ targetSignatureId: v || null })}
              options={[
                { value: '', label: t('connPanel.sigNone') },
                ...linkSigs(endpointSigs.tgt).map((s) => ({ value: s.id, label: sigLabel(s) })),
              ]}
            />
          </label>
        </div>
      )}
      </div>

      {/* Column 2 — mass / time / size */}
      <div className="conn-col conn-col--status">
      <label className="field">
        <span>{t('connPanel.massStatus')}</span>
        <Select
          value={conn.massStatus === 'moreThan50' ? 'stable' : (conn.massStatus ?? '')}
          onChange={(v) => changeMassStatus(v as MassStatus)}
          options={[
            { value: 'stable', label: t('connPanel.stable') },
            { value: 'destabilized', label: t('connPanel.destabilized') },
            { value: 'critical', label: t('connPanel.critical') },
          ]}
        />
      </label>

      <label className="field">
        <span>{t('connPanel.timeStatus')}</span>
        <Select
          value={(() => {
            // Derive the live stage from the hole's effective expiry so the
            // dropdown tracks the same countdown the edge label shows.
            const expiry = effectiveExpiryMs(conn, whTypes);
            if (expiry != null) return lifeBucket(expiry - now);
            return conn.timeStatus === 'lessThan24h' ? 'lessThan24h' : 'fresh';
          })()}
          onChange={(val) => {
            const v = val as TimeStatus;
            // A picked stage becomes a manual expiry that then ages from now.
            const expiresIn = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
            const maxLife = knownMaxLifeHours(conn, whTypes);
            switch (v) {
              case 'fresh':       update({ timeStatus: 'fresh',       eolAt: null, lifetimeExpiresAt: maxLife ? expiresIn(maxLife) : null }); break;
              case 'lessThan24h': update({ timeStatus: 'lessThan24h', eolAt: null, lifetimeExpiresAt: expiresIn(24) }); break;
              case 'lessThan4h':  update({ timeStatus: 'lessThan4h',  eolAt: null, lifetimeExpiresAt: expiresIn(4) });  break;
              case 'lessThan1h':  update({ timeStatus: 'lessThan1h',  eolAt: null, lifetimeExpiresAt: expiresIn(1) });  break;
              case 'expired':     update({ timeStatus: 'expired',     eolAt: null, lifetimeExpiresAt: expiresIn(0) });  break;
            }
          }}
          options={[
            ...((knownMaxLifeHours(conn, whTypes) ?? 48) > 24
              ? [{ value: 'fresh', label: t('connPanel.fresh') }]
              : []),
            { value: 'lessThan24h', label: t('connPanel.lessThan1d') },
            { value: 'lessThan4h', label: t('connPanel.lessThan4h') },
            { value: 'lessThan1h', label: t('connPanel.lessThan1h') },
            { value: 'expired', label: t('connPanel.expired') },
          ]}
        />
      </label>

      <label className="field">
        <span>{t('connPanel.size')}</span>
        <Select
          value={conn.size}
          onChange={(v) => update({ size: v as ConnectionSize })}
          options={[
            { value: 'xl', label: t('connPanel.sizeXl') },
            { value: 'large', label: t('connPanel.sizeLarge') },
            { value: 'medium', label: t('connPanel.sizeMedium') },
            { value: 'small', label: t('connPanel.sizeSmall') },
          ]}
        />
      </label>
      </div>

      {/* Column 3 — flag */}
      <div className="conn-col conn-col--flag">
      {/* Corp/alliance-shared flag: a single icon + note surfaced on the edge
          (e.g. "DO NOT ROLL — fleet inbound"). Setting a new icon replaces the
          old one. Synced to every viewer via the connection update path. */}
      <label className="field conn-flag">
        <span>{t('connPanel.flagLabel')}</span>
        {(orgPresets.length > 0 || myPresets.length > 0) && (
          <div className="conn-flag__presets">
            {orgPresets.length > 0 && (
              <>
                <span className="conn-flag__presets-label">{t('flagPresets.orgGroup')}</span>
                {orgPresets.map((p) => (
                  <button
                    key={`org-${p.id}`}
                    type="button"
                    className="conn-flag__preset"
                    disabled={!canEdit}
                    style={{ borderColor: p.color, color: p.color }}
                    title={p.name}
                    onClick={() => update({ flagIcon: p.icon, flagColor: p.color, flagNote: p.name })}
                  >
                    <DynamicIcon name={p.icon} size={13} weight="fill" />
                    <span>{p.name}</span>
                  </button>
                ))}
              </>
            )}
            {myPresets.length > 0 && (
              <>
                {orgPresets.length > 0 && <span className="conn-flag__presets-label">{t('flagPresets.mineGroup')}</span>}
                {myPresets.map((p) => (
                  <button
                    key={`me-${p.id}`}
                    type="button"
                    className="conn-flag__preset"
                    disabled={!canEdit}
                    style={{ borderColor: p.color, color: p.color }}
                    title={p.name}
                    onClick={() => update({ flagIcon: p.icon, flagColor: p.color, flagNote: p.name })}
                  >
                    <DynamicIcon name={p.icon} size={13} weight="fill" />
                    <span>{p.name}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}
        <div className="conn-flag__row">
          {(() => {
            return (
              <button
                type="button"
                className="sys-btn conn-flag__pick"
                disabled={!canEdit}
                onClick={() => setFlagPickerOpen(true)}
                title={t('connPanel.flagAdd')}
              >
                {conn.flagIcon ? <DynamicIcon name={conn.flagIcon} size={16} weight="fill" /> : <TagIcon size={16} />}
                {!conn.flagIcon && <span>{t('connPanel.flagAdd')}</span>}
              </button>
            );
          })()}
          {conn.flagIcon && (
            <input
              type="color"
              className="conn-flag__color"
              value={conn.flagColor ?? '#f0a030'}
              disabled={!canEdit}
              onChange={(e) => update({ flagColor: e.target.value })}
              title={t('connPanel.flagColor')}
              aria-label={t('connPanel.flagColor')}
            />
          )}
          {conn.flagIcon && (
            <button
              type="button"
              className="icon-btn conn-flag__remove"
              disabled={!canEdit}
              onClick={() => update({ flagIcon: null, flagNote: null, flagColor: null, flagBlink: false })}
              data-tooltip={t('connPanel.flagRemove')}
            >
              <XIcon size={14} weight="bold" />
            </button>
          )}
        </div>
        {conn.flagIcon && (
          <input
            type="text"
            value={conn.flagNote ?? ''}
            maxLength={200}
            disabled={!canEdit}
            onChange={(e) => update({ flagNote: e.target.value || null })}
            placeholder={t('connPanel.flagNotePlaceholder')}
          />
        )}
        {conn.flagIcon && (
          <label className="conn-flag__blink">
            <input
              type="checkbox"
              checked={conn.flagBlink}
              disabled={!canEdit}
              onChange={(e) => update({ flagBlink: e.target.checked })}
            />
            <span>{t('connPanel.flagBlink')}</span>
          </label>
        )}
      </label>
      </div>

      {flagPickerOpen && (
        <IconPickerDialog
          current={conn.flagIcon}
          onPick={(name) => update({ flagIcon: name })}
          onClose={() => setFlagPickerOpen(false)}
        />
      )}

      {/* Column 4 — rolling calculator */}
      <div className="conn-col conn-col--roller">
      {whSpec ? (() => {
        const range    = massRange(whSpec.totalMass, massUsed);
        const cState   = collapseState(whSpec.totalMass, massUsed);
        const scaleMax = range.bestTotal || 1;
        const fillPct  = Math.min(100, (massUsed / scaleMax) * 100);
        const worstPct = (range.worstTotal / scaleMax) * 100;
        const fillStatus = deriveStatus(range.worstRemaining / (range.worstTotal || 1));

        const tooHeavyCold = roller.coldKg > whSpec.maxJumpMass;
        const tooHeavyHot  = roller.hotKg  > whSpec.maxJumpMass;
        const hotOutcome   = passOutcome(whSpec.totalMass, massUsed, roller.hotKg);
        const coldOutcome  = passOutcome(whSpec.totalMass, massUsed, roller.coldKg);

        const lightKg      = Math.min(roller.coldKg, roller.hotKg);
        const lightOutcome = passOutcome(whSpec.totalMass, massUsed, lightKg);
        const nextEndsFar  = flipSide(side) === 'far';
        const passes       = safePassesLeft(whSpec.totalMass, massUsed, roller.hotKg);

        let guidanceLevel: 'ok' | 'warn' | 'danger' = 'ok';
        let guidanceText: string;
        if (cState === 'collapsed') {
          guidanceLevel = 'danger';
          guidanceText  = t('connPanel.guidanceCollapsed');
        } else if (lightOutcome === 'safe') {
          guidanceText  = t('connPanel.guidanceSafe', { min: passes.min, max: passes.max, count: passes.max });
        } else if (lightOutcome === 'risky') {
          guidanceLevel = nextEndsFar ? 'danger' : 'warn';
          guidanceText  = nextEndsFar
            ? t('connPanel.guidanceRiskyFar')
            : t('connPanel.guidanceRiskyHome');
        } else {
          guidanceLevel = 'danger';
          guidanceText  = nextEndsFar
            ? t('connPanel.guidanceDangerFar')
            : t('connPanel.guidanceDangerHome');
        }

        const myShip = location.ship;
        const canUseMyShip = !!(myShip && myShip.mass != null && myShip.mass > 0);
        const presetName = rollerCustom ? 'Custom' : (ROLLER_PRESETS.find(p => p.coldKg === roller.coldKg && p.hotKg === roller.hotKg)?.name ?? 'Custom');
        const setMass = (key: 'coldKg' | 'hotKg', m: number) =>
          setRoller(r => ({ ...r, name: 'Custom', [key]: Math.max(0, Math.round(m * 1_000_000)) }));

        return (
        <div className="mass-tracker">
          <div className="mass-tracker__header">
            <span className="mass-tracker__label">{t('connPanel.rollingCalculator')}</span>
            <span className={`roll-pill roll-pill--${cState}`}>{collapseLabel[cState]}</span>
          </div>

          <div className="mass-tracker__bar">
            <div className="roll-band" style={{ left: `${worstPct}%`, width: `${100 - worstPct}%` }} title="±10% mass variance — collapse possible anywhere in here" />
            <div className={`mass-tracker__fill mass-tracker__fill--${fillStatus}`} style={{ width: `${fillPct}%` }} />
          </div>
          <div className="mass-tracker__remaining">
            {t('connPanel.remaining', {
              worst: fmtMass(range.worstRemaining),
              best: fmtMass(range.bestRemaining),
              used: fmtMass(massUsed),
              max: fmtMass(whSpec.maxJumpMass),
            })}
          </div>
          {/* Known how much has been through? Say so, rather than picking a
              mass status, which only puts it on that band's edge. */}
          <label className="roller__mass" title={t('connPanel.massUsedTitle')}>
            <span>{t('connPanel.massUsedLabel')}</span>
            <UsedMassInput valueM={massUsed / 1_000_000} disabled={!canEdit}
              onCommit={(m) => enterMassUsed(Math.round(m * 1_000_000))} />
            <span className="roller__unit">M</span>
          </label>

          {/* Roller ship config (per-pilot, persisted) */}
          <div className="roller">
            <div className="roller__row">
              <Select
                value={presetName}
                onChange={(v) => {
                  if (v === 'Custom') { setRollerCustom(true); return; }
                  const p = ROLLER_PRESETS.find(x => x.name === v);
                  if (p) { setRollerCustom(false); setRoller({ ...p }); }
                }}
                options={[
                  ...ROLLER_PRESETS.map(p => ({ value: p.name, label: p.name })),
                  { value: 'Custom', label: t('connPanel.custom') },
                ]}
              />
              <button
                type="button"
                className="sys-btn"
                disabled={shipHeld && !canUseMyShip}
                title={!shipHeld
                  ? t('scopes.needsSelf', { group: t('scopes.groups.ship.title') })
                  : canUseMyShip ? t('connPanel.useMyShipTitle', { ship: myShip!.typeName, mass: fmtMass(myShip!.mass!) }) : t('connPanel.noCurrentShip')}
                onClick={() => {
                  if (!shipHeld) { promptForScope('ship'); return; }
                  if (canUseMyShip) setRoller({ name: myShip!.typeName, coldKg: myShip!.mass!, hotKg: myShip!.mass! + PROP_MASS });
                }}
              >
                {t('connPanel.useMyShip')}
              </button>
            </div>
            <div className="roller__masses">
              <label className="roller__mass">
                <span>{t('connPanel.cold')}</span>
                <MassInput valueM={roller.coldKg / 1_000_000} onCommit={(m) => setMass('coldKg', m)} />
                <span className="roller__unit">M</span>
              </label>
              <label className="roller__mass">
                <span>{t('connPanel.hot')}</span>
                <MassInput valueM={roller.hotKg / 1_000_000} onCommit={(m) => setMass('hotKg', m)} />
                <span className="roller__unit">M</span>
              </label>
            </div>
          </div>

          {tooHeavyCold ? (
            <div className="mass-tracker__budget mass-tracker__budget--blocked">
              {t('connPanel.tooHeavyCold', { mass: fmtMass(roller.coldKg), max: fmtMass(whSpec.maxJumpMass) })}
            </div>
          ) : rollPlan.ships.length > 0 ? (
            // The shared roll plan is in use: passes are flown from there, so
            // every one lands in the plan everyone sees.
            <>
              <div className="roll-guidance">{t('connPanel.planInUse')}</div>
              <div className="roll-actions">
                <button type="button" className="sys-btn mass-tracker__reset" disabled={!canEdit} onClick={resetRoll}>
                  {t('connPanel.reset')}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="roll-side">
                {t('connPanel.roller')} <span className={`roll-side__dot roll-side__dot--${side}`} />
                <strong>{side === 'home' ? t('connPanel.homeSideLabel') : t('connPanel.farSideLabel')}</strong>
              </div>

              {/* Cold then hot, the same order as the mass inputs above. */}
              <div className="roll-pass">
                <button
                  type="button"
                  className={`sys-btn roll-pass__btn roll-pass__btn--${coldOutcome}`}
                  disabled={!canEdit}
                  title={t('connPanel.passTitle', { mass: fmtMass(roller.coldKg), side: nextEndsFar ? t('connPanel.far') : t('connPanel.home') })}
                  onClick={() => onPass(roller.coldKg, false)}
                >
                  {t('connPanel.passCold', { mass: massShort(roller.coldKg) })}
                </button>
                <button
                  type="button"
                  className={`sys-btn roll-pass__btn roll-pass__btn--${hotOutcome}`}
                  disabled={!canEdit || tooHeavyHot}
                  title={tooHeavyHot ? t('connPanel.tooHeavyHotTitle') : t('connPanel.passTitle', { mass: fmtMass(roller.hotKg), side: nextEndsFar ? t('connPanel.far') : t('connPanel.home') })}
                  onClick={() => onPass(roller.hotKg, true)}
                >
                  {t('connPanel.passHot', { mass: massShort(roller.hotKg) })}
                </button>
              </div>

              {/* Say why the hot pass is off, not only in its tooltip. */}
              {tooHeavyHot && (
                <div className="roll-guidance roll-guidance--warn">{t('connPanel.tooHeavyHotTitle')}</div>
              )}
              <div className={`roll-guidance roll-guidance--${guidanceLevel}`}>{guidanceText}</div>

              <div className="roll-actions">
                <button type="button" className="sys-btn" disabled={!canEdit || rollPlan.passes.length === 0} onClick={undoPass}>
                  {t('connPanel.undoPass')}
                </button>
                <button type="button" className="sys-btn mass-tracker__reset" disabled={!canEdit} onClick={resetRoll}>
                  {t('connPanel.reset')}
                </button>
              </div>
            </>
          )}

          {/* Other ships passed (not your roller — feed the same total, no side flip) */}
          <details className="roll-other">
            <summary>{t('connPanel.otherShips')}</summary>
            <div className="mass-tracker__buttons">
              {PRESETS
                .filter(p => p.kg <= whSpec.maxJumpMass || p.kg < 200_000_000)
                .map(p => (
                  <button key={p.label} type="button" className="sys-btn mass-tracker__btn"
                    disabled={!canEdit} onClick={() => addTraffic(p.label, p.kg)}>
                    {p.label}
                  </button>
                ))}
            </div>
          </details>
        </div>
        );
      })() : conn.type ? (
        <div className="mass-tracker__hint">{t('connPanel.noMassData', { type: conn.type })}</div>
      ) : (
        <div className="mass-tracker__hint">{t('connPanel.enterWhType')}</div>
      )}
      </div>

      {/* The shared roll plan: its own column beside the calculator, so the two
          sit side by side in a wide panel and stack in a narrow one. */}
      {whSpec && (
        <div className="conn-col conn-col--rollplan">
          <RollPlanPanel
            plan={rollPlan}
            totalMass={whSpec.totalMass}
            maxJumpMass={whSpec.maxJumpMass}
            massUsed={massUsed}
            roller={roller}
            canEdit={canEdit}
            commit={commitRoll}
            massShort={massShort}
          />
        </div>
      )}

      {/* Column 5 — jump log. Passive shared intel: which known ships have jumped
          through this hole (either way), so pilots can eyeball the mass that's
          gone through. It NEVER mutates the connection's mass — separate from the
          rolling calculator on purpose. */}
      <div className="conn-col conn-col--jumplog">
        <div className="mass-tracker__header">
          {jumps.length > 0 ? (
            // Folds the list away (the total stays): fifty frigate passes make
            // a long list.
            <button
              type="button"
              className="mass-tracker__label jumplog__toggle"
              aria-expanded={!jumpLogFolded}
              title={t(jumpLogFolded ? 'connPanel.jumpLog.expand' : 'connPanel.jumpLog.collapse')}
              onClick={() => setJumpLogFolded(!jumpLogFolded)}
            >
              <span className="jumplog__caret" aria-hidden="true">{jumpLogFolded ? '\u25B8' : '\u25BE'}</span>
              {t('connPanel.jumpLog.title')}
            </button>
          ) : (
            <span className="mass-tracker__label">{t('connPanel.jumpLog.title')}</span>
          )}
          {canEdit && jumps.length > 0 && (
            <button
              type="button"
              className="jumplog__clear"
              title={t('connPanel.jumpLog.clearTitle')}
              onClick={() => {
                useJumpLogStore.getState().clearConnection(conn.id);
                void api(`/api/maps/${map.id}/connections/${conn.id}/jumps`, { method: 'DELETE' }).catch(() => {});
              }}
            >
              {t('connPanel.jumpLog.clear')}
            </button>
          )}
        </div>
        {jumps.length === 0 ? (
          <div className="mass-tracker__hint">{t('connPanel.jumpLog.empty')}</div>
        ) : (() => {
          const srcName = src ? systemDisplayName(src) : '?';
          const tgtName = tgt ? systemDisplayName(tgt) : '?';
          // Prefer each row's own stored from/to (self-describing); fall back to
          // the live connection endpoints via the direction flag for older rows.
          const routeOf = (j: JumpRow) => {
            const from = j.fromSystemName ?? (j.direction === 'forward' ? srcName : tgtName);
            const to   = j.toSystemName   ?? (j.direction === 'forward' ? tgtName : srcName);
            return `${from} → ${to}`;
          };
          // Each jump counts hot (base + one prop-mod's mass) or cold (base),
          // per its own flag — a viewer marks it once they know. Can't add prop to
          // a ship whose base mass we never resolved (leave null).
          const shownMass = (j: JumpRow) => j.shipMass == null ? null : (j.hot ? j.shipMass + PROP_MASS : j.shipMass);
          const totalMass = jumps.reduce((sum, j) => sum + (shownMass(j) ?? 0), 0);
          // Flip one jump's hot flag: optimistic store update + PATCH.
          const toggleHot = (j: JumpRow) => {
            const updated = { ...j, hot: !j.hot };
            useJumpLogStore.getState().updateJump(updated);
            void api(`/api/maps/${map.id}/connections/${conn.id}/jumps/${j.id}`, {
              method: 'PATCH', body: JSON.stringify({ hot: updated.hot }),
            }).catch(() => { useJumpLogStore.getState().updateJump(j); /* revert on failure */ });
          };
          return (
            <>
              <div className="jumplog__total">
                {t('connPanel.jumpLog.total', { count: jumps.length, mass: fmtMass(totalMass) })}
              </div>
              {!jumpLogFolded && <ul className="jumplog__list">
                {jumps.map((j) => (
                  <li key={j.id} className="jumplog__row">
                    <div className="jumplog__line">
                      <span className="jumplog__pilot">{j.characterName ?? '—'}</span>
                      <span className="jumplog__time">{timeAgo(t, j.jumpedAt)}</span>
                    </div>
                    <div className="jumplog__line jumplog__line--sub">
                      <span className="jumplog__ship">
                        {j.shipTypeName ?? t('connPanel.jumpLog.unknownShip')}
                        {j.shipGroup ? <span className="jumplog__class"> · {j.shipGroup}</span> : null}
                      </span>
                      <span className="jumplog__mass">{shownMass(j) != null ? fmtMass(shownMass(j)!) : '—'}</span>
                    </div>
                    <div className="jumplog__line jumplog__line--sub">
                      <span className="jumplog__route">{routeOf(j)}</span>
                      {canEdit ? (
                        <button
                          type="button"
                          className={`jumplog__hot-btn${j.hot ? ' jumplog__hot-btn--hot' : ''}`}
                          title={j.hot ? t('connPanel.jumpLog.hotTitle', { prop: fmtMass(PROP_MASS) }) : t('connPanel.jumpLog.coldTitle')}
                          onClick={() => toggleHot(j)}
                        >
                          {j.hot ? t('connPanel.hot') : t('connPanel.cold')}
                        </button>
                      ) : (
                        <span className={`jumplog__hot-badge${j.hot ? ' jumplog__hot-badge--hot' : ''}`}>
                          {j.hot ? t('connPanel.hot') : t('connPanel.cold')}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>}
            </>
          );
        })()}
      </div>

      {pendingPass && (
        <ConfirmModal
          message={t('connPanel.collapseConfirm', { mass: fmtMass(pendingPass.kg) }) + (pendingPass.strand ? t('connPanel.collapseConfirmStrand') : t('connPanel.collapseConfirmHome'))}
          confirmLabel={t('connPanel.rollIt')}
          showDontAskAgain={false}
          onConfirm={() => { applyPass(pendingPass.kg, pendingPass.hot); setPendingPass(null); }}
          onCancel={() => setPendingPass(null)}
        />
      )}
      </>)}

      {lockedGate ? (
        <p className="conn-gate-note">{t('connPanel.gateProtected')}</p>
      ) : (
      <div className="conn-remove">
        {/* Only offered when there is a linked sig to take with it. */}
        {linkedSigs.length > 0 && (
          <button
            type="button"
            className="btn btn--danger"
            onClick={() => {
              if (!canEdit) return;
              // The hole is gone, so its linked sigs go with it, rather than
              // being left in the sig lists to clear by hand. The connection
              // goes first: deleting a sig that backs a live link would only
              // mark it broken.
              removeConnection(conn.id);
              for (const { systemId, sig } of linkedSigs) scheduleSigRemoval(map.id, systemId, sig, 0);
            }}
          >
            {t('connPanel.removeConnectionAndSigs')}
          </button>
        )}
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => { removeConnection(conn.id); }}
        >
          {t('connPanel.removeConnection')}
        </button>
      </div>
      )}
    </aside>
  );

  // The handle sits on a wrapper rather than the panel, which scrolls in this
  // layout and would carry a handle inside it out of reach.
  if (asColumn) {
    return (
      <div className="conn-side" style={{ width: sideWidth }}>
        <div className="system-panel__resize-handle" onMouseDown={onSideResize} />
        {body}
      </div>
    );
  }
  if (!floating) return body;

  // Clamp the remembered geometry to the CURRENT viewport, so a window placed on
  // a larger screen doesn't reopen off the edge of a smaller one with no way to
  // drag it back. Size first, then the corner against that size.
  const w = Math.max(320, Math.min(savedGeo.w, window.innerWidth));
  const h = Math.max(200, Math.min(savedGeo.h, window.innerHeight));
  const geometry: PanelGeometry = {
    w, h,
    x: Math.max(0, Math.min(savedGeo.x, window.innerWidth  - w)),
    y: Math.max(0, Math.min(savedGeo.y, window.innerHeight - h)),
  };

  return (
    <FloatingPanel
      title={`${src ? systemDisplayName(src) : '?'} → ${tgt ? systemDisplayName(tgt) : '?'}`}
      geometry={geometry}
      onCommit={setSavedGeo}
      onRedock={() => setFloating(false)}
      onClose={() => selectConnection(null)}
      autoHeight={autoHeight}
      onManualResize={() => setAutoHeight(false)}
      zIndex={47}
    >
      {body}
    </FloatingPanel>
  );
}
