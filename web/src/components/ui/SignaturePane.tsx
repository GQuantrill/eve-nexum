import {
  withChain, sigChainState, numberAllOrder, reserveChainNumbers, clearChainReservation, setChainReservation, CHAIN_LABEL_RE,
  type SigChainState,
  useChainWait,
} from '../../utils/chainNumber';
import { clearChainNumbers } from '../../utils/chainClear';
import { maybeConfirmWhJump } from '../../hooks/whJumpConfirm';
import { linkFill } from '../../utils/whSigFill';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { charPortrait } from '../../utils/eveImages';
import { siteSafety } from '../../utils/siteSafety';
import { siteLevelLabel } from '../../utils/siteLevel';
import { sigSortKey } from '../../utils/sigSort';
import { api, ApiError } from '../../api/client';
import i18n from '../../i18n';
import { useMapStore, awaitSystemCreate } from '../../store/mapStore';
import { useCanEditContent } from '../../hooks/useCanEditContent';
import { useShareMode } from '../../context/ShareModeContext';
import { systemDisplayName } from '../../utils/systemName';
import { useUserSetting, readUserSetting, writeUserSetting } from '../../hooks/useUserSetting';
import { usePopover } from '../../hooks/usePopover';
import type { Signature, SigType, MapConnection, MassStatus, TimeStatus, ConnectionSize, Anomaly, AnomType } from '../../types';
import { useMergedAnoms } from '../../utils/mergedAnoms';
import { SigTypeIcon } from './SigTypeIcon';
import { connectionForSig, effectiveWhState, effectiveWhSize, lifePatch, LIFE_CYCLE } from '../../utils/whState';
import { whSizeForType, whSizeLabel, whSizeShort } from '../../utils/wormholeSize';
import { leadsToForTypeChange, isDrifterHole, typeClashesWithLeadsTo } from '../../utils/whDest';
import { ConfirmModal } from './ConfirmModal';
import { shouldSkipConfirm, CONFIRM_SIG_MISMATCH_KEY } from '../../utils/confirmPref';
import { NotesEditor } from './NotesEditor';
import { WormholeTypePicker } from './WormholeTypePicker';
import { Select } from './Select';
import { XIcon, CopyIcon, ColumnsIcon, CheckIcon, XCircleIcon, ArrowCounterClockwiseIcon, GearIcon, SparkleIcon } from '../../icons';
import { useUiLayout } from '../../settings/layout';
import { LeadsToDropdown } from './LeadsToDropdown';
import { loadStargateNeighbors, isKnownStargateAdjacent } from '../../utils/stargateAdjacency';
import { toast } from '../../utils/toastStore';
import { GHOST_TIERS, defaultGhostTier, ghostTier } from '../../utils/ghostSites';
import { parseSigClipboard, pasteUpdatesFor, forScannedSystem, PASTED_WH_STATE, type ParsedSig } from '../../utils/sigPaste';
import { reevaluateConnectionsForSystem } from '../../utils/whAutoDetect';
import {
  looksLikeOtherSystem, previousValues, pasteChanged, pushSigPasteUndo, undoStep, adoptRemovalSideEffects,
  type SigPasteRecord,
} from '../../utils/sigPasteUndo';
import { CLASS_COLORS } from '../../data/wormholes';
import { alertInboundK162 } from '../../utils/k162Alert';
import { dragColumn, edgeTarget } from '../../utils/columnResize';
import {
  formatBookmarkName, DEFAULT_BOOKMARK_FORMAT, formatSiteBookmarkName, DEFAULT_SITE_BOOKMARK_FORMAT,
  K162_BOOKMARK_FORMAT_KEY, wormholeBookmarkFormat, bookmarkSystemName } from '../../utils/signatureBookmark';
import { useWormholeTypes } from '../../hooks/useWormholeTypes';
import { duration, DASH } from '../../i18n/format';
import {
  scheduleSigRemoval, cancelSigRemoval, pendingRemovalIds, subscribeSigRemovals, isSigRemovalPending,
} from '../../store/sigRemovalQueue';

// Whether deleting this sig could sever a wormhole: it names a hole and where
// it goes, or a connection lists it as its backing signature (which holds
// even when nobody filled in the destination).
function backsALink(sig: Signature): boolean {
  // A destination is enough: a hole jumped before its code was known still
  // leads where it says (whAutoDetect decides which link, if any, is its).
  if (sig.whLeadsTo) return true;
  return !!connectionForSig(sig.id, useMapStore.getState().map.connections);
}

// Aging bands for wormhole signatures, anchored to the WH type's known
// lifetime from the SDE catalog (useWormholeTypes) — the single source, so
// every code with a lifetime tints, not just a hardcoded handful. K162 and
// unknown codes return '' (no lifetime known from this side); other sig types
// are skipped.
//
//   < 50% of lifetime → fresh, no tint
//   50–90%            → mid (yellow row)
//   90–100%           → near EOL (orange)
//   > 100%            → past expected lifetime (red — likely closed)
function whAgeRowClass(
  sigType: string,
  whType: string,
  createdAt: string | undefined,
  now: number,
  whTypes: ReturnType<typeof useWormholeTypes>,
): string {
  if (sigType !== 'wormhole' || !whType || !createdAt) return '';
  const wh = whTypes[whType.toUpperCase()];
  if (!wh || wh.lifetimeHours <= 0) return '';
  const ageH = (now - new Date(createdAt).getTime()) / 3_600_000;
  const pct  = ageH / wh.lifetimeHours;
  if (pct < 0.5)  return '';
  if (pct < 0.9)  return 'sig-row--wh-mid';
  if (pct < 1.0)  return 'sig-row--wh-eol';
  return 'sig-row--wh-past';
}

// Threshold (hours) past which any signature's age cell goes red. Flat
// "you scanned this three days ago, it's probably gone" heuristic applied
// uniformly — wormholes included, regardless of TTL.
const STALE_AGE_HOURS = 72;

function isSigStale(
  _sigType: string,
  _whType: string,
  createdAt: string | undefined,
  now: number,
): boolean {
  if (!createdAt) return false;
  const ageH = (now - new Date(createdAt).getTime()) / 3_600_000;
  return ageH >= STALE_AGE_HOURS;
}

const SIG_TYPE_LABELS: Record<SigType, string> = {
  unknown:  'Unknown',
  wormhole: 'Wormhole',
  data:     'Data',
  relic:    'Relic',
  combat:   'Combat',
  gas:      'Gas',
  ore:      'Ore',
  ghost:    'Ghost',
};

// A signature carrying no information at all: no scan ID, no name, no notes, no
// wormhole data, and the default 'unknown' type — i.e. an "Add signature" row
// that was never filled in. The overwrite sweep normally skips blank-ID rows to
// protect in-progress manual entries, but these carry nothing to protect, so a
// clear-down should remove them instead of leaving them to accumulate forever.
// "Add signature" rows start as drafts that only exist in this tab, and are
// saved once something is typed into them. Saving the empty row straight away
// left litter on the map whenever the button was clicked by mistake (e.g. to
// focus the pane before pasting); other pilots saw a row with no ID and no data.
const DRAFT_PREFIX = 'draft-';
const isDraft = (id: string) => id.startsWith(DRAFT_PREFIX);
// The fields a draft is saved with, which are also what can make it non-empty.
const DRAFT_FIELDS = ['sigId', 'sigType', 'name', 'notes', 'whType', 'whLeadsTo', 'ghostType'] as const;
// A re-fetch of this system's sigs, plus any unsaved drafts still open here.
const withDrafts = (data: Signature[], current: Signature[]) =>
  [...data, ...current.filter((s) => isDraft(s.id))];

function isContentlessSig(s: Signature): boolean {
  return !s.sigId && !s.name?.trim() && !s.notes?.trim()
      && !s.whType && !s.whLeadsTo && s.sigType === 'unknown';
}

/**
 * The type cell for a ghost site: its tier. Blank `ghostType` means "read the
 * tier off the name", which is what a paste gives you; picking one pins it, so
 * a mis-scanned or hand-typed name can still be corrected. The em-dash option
 * clears back to the name-derived value.
 */
function GhostTypeCell({ sig, isShareMode, onChange }: {
  sig:         Signature;
  isShareMode: boolean;
  onChange:    (ghostType: string) => void;
}) {
  const { t } = useTranslation();
  const g = ghostTier(sig.sigType, sig.name, sig.ghostType);

  if (isShareMode) return <span className="sig-text">{g?.tier ?? ''}</span>;

  return (
    <Select
      className="sig-type-select"
      value={g?.tier ?? ''}
      ariaLabel={t('signatures.colWh')}
      title={g ? t(g.space) : undefined}
      onChange={onChange}
      options={[
        { value: '', label: '\u2014', text: '' },
        ...GHOST_TIERS.map((gt) => ({ value: gt.value, label: gt.value })),
      ]}
    />
  );
}

/**
 * Mass and life for a wormhole row, recordable before the hole is jumped.
 *
 * Writes to the CONNECTION when one backs this sig, so the far side's signature
 * and the map edge show the same thing without anything being copied about.
 * Before that it stages on the signature and is handed over when the connection
 * appears. Two chips rather than two columns — the table is crowded enough.
 */
const MASS_CYCLE: Array<MassStatus | ''> = ['', 'moreThan50', 'destabilized', 'critical'];
// Mass and life pick from a list like size does: the cell shows the short
// form (EVE's own wording and colours), the open list adds
// the full one.
const MASS_SHORT: Record<string, string> = { '': '\u2013', moreThan50: '>50%', destabilized: '<50%', critical: '<10%' };
const MASS_LONG = {
  '': 'signatures.whSizeUnknown', moreThan50: 'ctxMenu.massStable', destabilized: 'ctxMenu.massDestab', critical: 'ctxMenu.massCrit',
} as const;
const LIFE_SHORT: Record<string, string> = {
  '': '\u2013', moreThan24h: '>24h', lessThan24h: '<24h', lessThan4h: '<4h', lessThan1h: '<1h', expired: '!',
};
const LIFE_LONG = {
  '': 'signatures.whSizeUnknown', moreThan24h: 'signatures.lifeMoreThan1d', lessThan24h: 'ctxMenu.life1d', lessThan4h: 'ctxMenu.life4h',
  lessThan1h: 'ctxMenu.life1h', expired: 'ctxMenu.lifeExpired',
} as const;
const opt = (value: string, tone: string, short: string, long: string) => ({
  value, text: long, label: (
    <span className="sig-size-opt">
      <b className={`sig-whstate__v--${tone}`}>{short}</b>
      <span className="sig-size-opt__long">{long}</span>
    </span>
  ),
});

function WhStateCell({ sig, conn, whTypes, isShareMode, onChange }: {
  sig:         Signature;
  conn:        MapConnection | undefined;
  whTypes:     ReturnType<typeof useWormholeTypes>;
  isShareMode: boolean;
  onChange:    (patch: { massStatus?: MassStatus | ''; timeStatus?: TimeStatus | ''; whSize?: ConnectionSize | '' }) => void;
}) {
  const { t } = useTranslation();
  // Drive off the shared tick rather than the module's `tickNow` directly:
  // that value only advances while something is subscribed, and the Age /
  // Updated columns that normally do the subscribing can be hidden. Reading it
  // unsubscribed froze the clock at page load, so a hole an hour from closing
  // still measured as four hours out.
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

  if (sig.sigType !== 'wormhole') return null;

  const state = effectiveWhState(sig, conn, whTypes, tickNow);
  // EVE's own wording for the two reduced states — clearer than a symbol,
  // and it matches what show-info tells you at the hole.
  const massLabel = state.massStatus === 'critical' ? '<10%'
                  : state.massStatus === 'destabilized' ? '<50%'
                  : state.massStatus === 'moreThan50' ? '>50%'
                  : '\u2013';
  const timeLabel = state.timeStatus === 'moreThan24h' ? '>24h'
                  : state.timeStatus === 'lessThan1h'  ? '<1h'
                  : state.timeStatus === 'lessThan4h'  ? '<4h'
                  : state.timeStatus === 'lessThan24h' ? '<24h'
                  : state.timeStatus === 'expired'     ? '!'
                  : '\u2013';

  // Size: the connection's, else what was noted here. Until one is noted, the
  // blank choice shows the size the wormhole type implies, as a hint.
  const size = effectiveWhSize(sig, conn);
  const typeSize = whSizeForType(sig.whType, whTypes);
  const sizeTitle = `${t('signatures.whStateSize')}${size ? `: ${whSizeLabel(t, size)}` : typeSize ? `: ${whSizeLabel(t, typeSize)} (${t('signatures.whSizeFromType')})` : ''}`;

  if (isShareMode) {
    return (
      <span className="sig-whstate">
        <span className="sig-whstate__chip" title={sizeTitle}>{size ? whSizeShort(size) : typeSize ? whSizeShort(typeSize) : '\u2013'}</span>
        <span className={`sig-whstate__chip sig-whstate__chip--mass-${state.massStatus || 'none'}`}>{massLabel}</span>
        <span className={`sig-whstate__chip sig-whstate__chip--time-${state.timeStatus || 'none'}`}>{timeLabel}</span>
      </span>
    );
  }

  // The choices on offer; anything else (stable, fresh, an old 'eol') shows
  // as not noted, as the cycling chips did.
  const massValue = MASS_CYCLE.includes(state.massStatus) ? state.massStatus : '';
  const lifeValue = LIFE_CYCLE.includes(state.timeStatus) ? state.timeStatus : '';

  return (
    <span className="sig-whstate">
      <Select
        className={`sig-whstate__size sig-whstate__size--size${size ? '' : ' sig-whstate__size--unset'}`}
        value={size}
        ariaLabel={t('signatures.whStateSize')}
        title={sizeTitle}
        onChange={(v) => onChange({ whSize: v as ConnectionSize | '' })}
        options={[
          // The cell shows the short form; the open list adds the full name.
          { value: '', text: t('signatures.whSizeUnknown'), label: (
            <span className="sig-size-opt">
              <b>{typeSize ? whSizeShort(typeSize) : '\u2013'}</b>
              <span className="sig-size-opt__long">{t('signatures.whSizeUnknown')}</span>
            </span>
          ) },
          ...(['small', 'medium', 'large', 'xl'] as const).map((s) => ({ value: s, text: whSizeLabel(t, s), label: (
            <span className="sig-size-opt">
              <b>{whSizeShort(s)}</b>
              <span className="sig-size-opt__long">{whSizeLabel(t, s)}</span>
            </span>
          ) })),
        ]}
      />
      <Select
        className="sig-whstate__size sig-whstate__size--mass"
        value={massValue}
        ariaLabel={t('signatures.whStateMass')}
        title={t('signatures.whStateMass')}
        onChange={(v) => onChange({ massStatus: v as MassStatus | '' })}
        options={MASS_CYCLE.map((m) => opt(m, `mass-${m || 'none'}`, MASS_SHORT[m], t(MASS_LONG[m as keyof typeof MASS_LONG])))}
      />
      <Select
        className="sig-whstate__size sig-whstate__size--life"
        value={lifeValue}
        ariaLabel={t('signatures.whStateLife')}
        title={t('signatures.whStateLife')}
        onChange={(v) => onChange({ timeStatus: v as TimeStatus | '' })}
        options={LIFE_CYCLE.map((l) => opt(l, `time-${l || 'none'}`, LIFE_SHORT[l], t(LIFE_LONG[l as keyof typeof LIFE_LONG])))}
      />
    </span>
  );
}

type SortCol = 'sigId' | 'sigType' | 'whType' | 'whLeadsTo' | 'name' | 'createdAt' | 'updatedAt';
type ColKey  = 'id' | 'type' | 'whtype' | 'leadsto' | 'whstate' | 'name' | 'safe' | 'level' | 'notes' | 'created' | 'updated';

// Resizable columns, left to right as drawn.
const RESIZE_ORDER: readonly ColKey[] = ['id', 'type', 'whtype', 'whstate', 'leadsto', 'name', 'safe', 'level', 'notes', 'created', 'updated'];

const DEFAULT_WIDTHS: Record<ColKey, number> = {
  id:      72,
  type:    108,
  whtype:  170,
  leadsto: 190,
  whstate: 206, // = WHSTATE_MIN_WIDTH (defined below)
  name:    140,
  safe:    52,
  level:   44,
  notes:   220,
  created: 80,
  updated: 80,
};

// Group column width with "Group as icons" on: the icon and the picker caret.
// Not drag-resizable in that mode, so the text-mode width the user tuned is
// kept for when they switch back.
const TYPE_ICON_WIDTH = 44;

// The leads-to cell holds the destination picker AND the copy-bookmark button
// side by side; below this the picker can't show a full J-code (J######)
// without the copy button spilling into the next column. Enforced as a floor
// on the column width so neither a squeezed narrow viewport nor a saved-narrow
// layout can clip it.
const LEADSTO_MIN_WIDTH = 132;

// The State cell holds three dropdowns (size, mass, life), about 195px at 100%
// text size plus the cell's padding. The old default (104) dates from the small
// chips; once columns stopped stretching to fill the pane, the life dropdown
// slid under Leads To and looked gone. A floor like Leads To's.
const WHSTATE_MIN_WIDTH = 206;

// Columns the user can hide to slim the pane down (handy for an undocked, narrow
// window). ID / Group / Type / Leads To always stay — they're the core scan
// data. Label keys reuse the existing header translations. Hidden columns are
// stored as a list under one ui_settings key; empty (the default) = all shown,
// so a later-added hideable column defaults visible without migration.
const HIDEABLE_COLS = [
  { key: 'whstate', labelKey: 'signatures.colWhState' },
  { key: 'name',    labelKey: 'signatures.colName' },
  { key: 'safe',    labelKey: 'signatures.colSafe' },
  { key: 'level',   labelKey: 'signatures.colLevel' },
  { key: 'notes',   labelKey: 'signatures.colNotes' },
  { key: 'created', labelKey: 'signatures.colAge' },
  { key: 'updated', labelKey: 'signatures.colUpdated' },
] as const satisfies ReadonlyArray<{ key: ColKey; labelKey: string }>;

// Columns that only mean something for some sig types; the rest apply to all.
// Type holds a wormhole's code or a ghost site's tier; Safe is only ever set
// for relic and data sites (siteSafety).
const COL_SIG_TYPES: Partial<Record<ColKey, readonly SigType[]>> = {
  whtype:  ['wormhole', 'ghost'],
  whstate: ['wormhole'],
  leadsto: ['wormhole'],
  safe:    ['relic', 'data'],
  level:   ['relic', 'data', 'ghost', 'combat', 'gas', 'ore'],
};

// Grace-period choices (seconds) offered before an overwrite-paste actually
// deletes a despawned sig. 0 = delete immediately. Compact s/m labels read
// fine across locales; only "Instant" is translated.
const OVERWRITE_DELAY_OPTIONS = [0, 5, 10, 30, 60, 120] as const;
const OVERWRITE_DELAY_DEFAULT = 10;
function formatDelay(sec: number): string {
  return sec >= 60 ? `${sec / 60}m` : `${sec}s`;
}

// Order the type-filter chips most-useful-first. Covers every SigType.
const SIG_TYPE_FILTER_ORDER: SigType[] = ['wormhole', 'data', 'relic', 'gas', 'ore', 'combat', 'ghost', 'unknown'];

// The filter chips: each sig group, plus Drifter holes as their own chip. A
// Drifter hub lists dozens of them beside a handful of ordinary holes, so
// "Wormhole" means the ordinary ones and the Drifter holes come and go with
// their own chip.
type SigFilterKey = SigType | 'drifter' | 'anomaly';

// Anomalies in this table (Settings > System panel): a row is one or the other.
type TableRow = { kind: 'sig'; sig: Signature } | { kind: 'anom'; anom: Anomaly };
const ANOM_TYPES: AnomType[] = ['combat', 'ore', 'homefront', 'unknown'];
const EMPTY_ANOMS: Anomaly[] = [];
// The sort columns an anomaly has too; sorting by any other puts them last.
const ANOM_SORT_KEY: Record<string, 'anomId' | 'name' | 'createdAt' | 'updatedAt'> = {
  sigId: 'anomId', name: 'name', createdAt: 'createdAt', updatedAt: 'updatedAt',
};
const sigFilterKey = (s: Signature): SigFilterKey => (isDrifterHole(s) ? 'drifter' : s.sigType);

// Signature-type Select options. Wormhole leads because it is far and away the
// most common thing anyone picks here; the rest follow in label order (which
// holds for English — the labels are translated, the order isn't). Used for
// both the per-row type picker and the bulk "set type" dropdown.
const SIG_TYPE_OPTIONS: SigType[] = ['wormhole', 'combat', 'data', 'gas', 'ghost', 'ore', 'relic', 'unknown'];

// The "Safe" cell: green tick / red cross for relic-and-data site safety, blank
// otherwise.
function SafeCell({ sig }: { sig: Signature }) {
  const { t } = useTranslation();
  const s = siteSafety(sig);
  return (
    <td className="sig-td--safe" style={{ textAlign: 'center' }}
      title={s === 'safe' ? t('signatures.safeYes') : s === 'unsafe' ? t('signatures.safeNo') : undefined}>
      {s === 'safe'   && <CheckIcon size={14} weight="bold" color="#3ddc84" />}
      {s === 'unsafe' && <XCircleIcon size={14} weight="bold" color="#e5484d" />}
    </td>
  );
}

// Probe scan strength a level needs (minimum) and is comfortable at.
const LEVEL_STRENGTH: Record<number, { min: number; rec: string }> = {
  1: { min: 40, rec: '42' },
  2: { min: 42, rec: '50' },
  3: { min: 42, rec: '60-75' },
  4: { min: 72, rec: '90' },
  5: { min: 104, rec: '105-115' },
};

// Sig types that have a scanning level.
const LEVEL_SIG_TYPES = new Set(['relic', 'data', 'ghost', 'combat', 'gas', 'ore']);

// What a level ("3") takes to scan: the strength, then the kind of ship.
function levelReqLines(t: TFunction, lvl: string): string[] {
  const n = Number(lvl);
  const req = LEVEL_STRENGTH[n];
  if (!req) return [];
  return ['', t('signatures.levelStrength', { min: req.min, rec: req.rec }),
    t(`signatures.levelShip_${n}` as 'signatures.levelShip_1')];
}

// The "Lvl" cell: the site's scanning difficulty. Worked out from the name
// (siteLevel), blank for anything not on the list -- but levels drift, so a
// scout can set it by hand (1-5), or put it back to the worked-out one.
function LevelCell({ sig, systemClass, readOnly, onChange }: {
  sig: Signature; systemClass: string; readOnly: boolean; onChange: (scanLevel: string) => void;
}) {
  const { t } = useTranslation();
  if (!LEVEL_SIG_TYPES.has(sig.sigType)) return <td className="sig-td--level" />;
  // A ghost site is level 3 wherever it is, so its type alone is enough.
  const auto = sig.sigType === 'ghost' ? '3' : siteLevelLabel(sig.name, systemClass);
  const manual = /^[1-5]$/.test(sig.scanLevel ?? '') ? sig.scanLevel! : '';
  const lvl = manual || auto;
  // Hover: the level (and, when set by hand, what the name says), then what
  // each level it could be takes to scan.
  const lines: string[] = [];
  if (lvl) lines.push(t('signatures.levelTitle', { n: lvl }));
  if (manual) lines.push(auto ? t('signatures.levelManual', { auto }) : t('signatures.levelManualNoAuto'));
  if (lvl) lines.push(...levelReqLines(t, lvl));
  const title = lines.length ? lines.join('\n') : undefined;

  if (readOnly) {
    return (
      <td className="sig-td--level" style={{ textAlign: 'center' }} title={title}>
        <span className={manual ? 'sig-level--manual' : undefined}>{lvl ?? ''}</span>
      </td>
    );
  }
  return (
    <td className="sig-td--level" style={{ textAlign: 'center' }}>
      <Select
        className={`sig-whstate__size sig-whstate__size--size sig-level-select${manual ? ' sig-level--manual' : ''}`}
        value={manual}
        ariaLabel={t('signatures.colLevel')}
        title={title}
        onChange={(v) => onChange(v)}
        options={[
          // The cell shows the short form; the open list adds the full name.
          { value: '', text: t('signatures.levelAuto'), label: (
            <span className="sig-size-opt">
              <b>{auto ?? '\u2013'}</b>
              <span className="sig-size-opt__long">{t('signatures.levelAuto')}</span>
            </span>
          ) },
          ...['1', '2', '3', '4', '5'].map((n) => ({ value: n, text: t('signatures.levelOption', { n }), label: (
            <span className="sig-size-opt">
              <b>{n}</b>
              <span className="sig-size-opt__long">{t('signatures.levelOption', { n })}</span>
            </span>
          ) })),
        ]}
      />
    </td>
  );
}

// Single module-level 1 s tick shared across every ElapsedCell instance.
// Previously each SignaturePane drove a state update every second, which
// re-rendered every row including its embedded MDEditor — extremely expensive.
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

/**
 * Who scanned the row, as the leading column.
 *
 * It sat beside the age before, which put it behind a horizontal scroll on any
 * panel narrow enough to need one -- the attribution was there but unreachable
 * without dragging the table sideways. First column costs no width worth
 * speaking of and is visible whatever the panel is doing.
 *
 * Nothing is rendered when the row predates attribution or the scout's account
 * is gone: a placeholder face would imply we know and don't.
 */
function ScoutCell({ byCharId, byName }: {
  byCharId?: number | string | null;
  byName?: string | null;
}) {
  return (
    <td className="sig-td--scout">
      {byCharId != null && (
        <img
          className="sig-td__scout"
          src={charPortrait(byCharId, 32)}
          alt=""
          loading="lazy"
          data-tooltip={byName ?? String(byCharId)}
        />
      )}
    </td>
  );
}

function ElapsedCell({ iso, className }: {
  iso: string | undefined;
  className?: string;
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
      <span>{text}</span>
    </td>
  );
}

export function SignaturePane({ systemId, mergeAnoms = false }: { systemId: string; mergeAnoms?: boolean }) {
  const [uiLayout] = useUiLayout();
  const openSettingsAt = useMapStore((s) => s.openSettingsAt);
  const { t } = useTranslation();
  const sigTypeLabel = (type: SigType) =>
    type === 'unknown' ? t('sigType.unknown') : SIG_TYPE_LABELS[type];
  // A Drifter hole says so in its Group, from the scanned name, so it still
  // reads as one after the jump turns its leads-to into a system name.
  const rowTypeLabel = (sig: Signature, type: SigType) =>
    type === 'wormhole' && isDrifterHole(sig) ? t('signatures.drifterHole') : sigTypeLabel(type);
  const activeMapId     = useMapStore((s) => s.activeMapId);
  // Narrow slices instead of the whole `map`: the pane only reads systems +
  // connections, so it no longer re-renders on unrelated map mutations (rename,
  // saved routes, updatedAt bumps, share-flag changes, ...).
  const mapSystems      = useMapStore((s) => s.map.systems);
  const mapConnections  = useMapStore((s) => s.map.connections);
  const currentSystemId = useMapStore((s) => s.currentSystemId);
  const setSystemSigTypes = useMapStore((s) => s.setSystemSigTypes);
  const setSystemScan     = useMapStore((s) => s.setSystemScan);
  const setSystemWhSigs = useMapStore((s) => s.setSystemWhSigs);
  const canEdit         = useCanEditContent();

  const systemStatics = useMemo(
    () => mapSystems.find((sys) => sys.id === systemId)?.statics ?? [],
    [mapSystems, systemId],
  );

  // This system's class, for seeding a hand-added ghost site's tier.
  const systemClass = useMemo(
    () => mapSystems.find((sys) => sys.id === systemId)?.systemClass ?? 'unknown',
    [mapSystems, systemId],
  );

  // This system's EVE id, for the stargate-adjacency filter below.
  const currentEveId = useMemo(
    () => mapSystems.find((m) => m.id === systemId)?.eveSystemId ?? null,
    [mapSystems, systemId],
  );
  // Bumps once this system's stargate neighbours load, so connectedSystems
  // re-filters against them (the adjacency check reads a cache warmed async).
  const [adjReady, setAdjReady] = useState(0);
  useEffect(() => {
    if (currentEveId == null) return;
    let cancelled = false;
    loadStargateNeighbors(currentEveId).then(() => { if (!cancelled) setAdjReady((v) => v + 1); });
    return () => { cancelled = true; };
  }, [currentEveId]);

  const connectedSystems = useMemo(() => {
    const conns = mapConnections.filter(
      (c) => c.sourceId === systemId || c.targetId === systemId,
    );
    return conns.flatMap((c) => {
      const otherId = c.sourceId === systemId ? c.targetId : c.sourceId;
      const sys = mapSystems.find((m) => m.id === otherId);
      if (!sys) return [];
      // A wormhole never leads to a stargate-adjacent system, so drop gate
      // connections and any system we know is a stargate neighbour. Non-adjacent
      // (manually drawn / wormhole) connections still show; unknown adjacency is
      // kept rather than hidden.
      const adjacent = c.connectionType === 'gate'
        || (currentEveId != null && sys.eveSystemId != null
            && isKnownStargateAdjacent(currentEveId, sys.eveSystemId));
      if (adjacent) return [];
      return [{ id: sys.id, name: sys.name, systemClass: sys.systemClass }];
    });
  // adjReady bumps when neighbours load so the filter applies post-fetch.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapConnections, mapSystems, systemId, currentEveId, adjReady]);

  const [sigs, setSigs]               = useState<Signature[]>([]);
  const [selected, setSelected]       = useState<Set<string>>(new Set());
  const [pendingAction, setPendingAction] = useState<{ message: string; fn: () => void; confirmLabel?: string; showDontAskAgain?: boolean; onDontAskAgain?: () => void } | null>(null);
  // Default sort is by Sig ID ascending so freshly-pasted rows slot into
  // alphabetical position. User clicks on column headers override this.
  const [sortCol, setSortCol]         = useState<SortCol | null>('sigId');
  const [sortDir, setSortDir]         = useState<'asc' | 'desc'>('asc');
  // Multi-select type filter. Empty = show all; otherwise show only the
  // selected sig types. A view-only filter, so it isn't persisted.
  const [typeFilter, setTypeFilter]   = useState<Set<SigFilterKey>>(new Set());

  const toggleTypeFilter = (type: SigFilterKey) => {
    setTypeFilter((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  };
  // Persist column widths so a user-tuned layout follows them from one
  // system to the next (and across reloads). Stored under a single
  // ui_settings key — drag-resize re-saves on every mousemove tick, but
  // useUserSetting debounces the server PATCH by 500ms so the burst
  // collapses to one round-trip.
  const [savedColWidths, setColWidths] = useUserSetting<Partial<Record<ColKey, number>>>(
    'nexum.sigPane.colWidths',
    {},
  );
  // Merge with defaults at read time so a later-added column gracefully
  // picks up its default width without invalidating the saved layout. The
  // leads-to column is clamped to LEADSTO_MIN_WIDTH so a saved-narrow layout
  // can't reintroduce the picker/copy-button overlap.
  // Widths are saved at 100% text size and scaled by the user's font scale
  // here, so a larger font widens the columns with it instead of the text
  // spilling under the next column (the ID slid under the Group picker at 130%).
  const uiZoom = useMapStore((s) => s.uiZoom);
  // Show the Group column as the probe scanner's icons instead of words.
  const [typeIcons, setTypeIcons] = useUserSetting<boolean>('nexum.sigPane.typeIcons', false);
  const colWidths = useMemo(() => {
    const merged = { ...DEFAULT_WIDTHS, ...savedColWidths } as Record<ColKey, number>;
    merged.leadsto = Math.max(LEADSTO_MIN_WIDTH, merged.leadsto);
    merged.whstate = Math.max(WHSTATE_MIN_WIDTH, merged.whstate);
    if (typeIcons) merged.type = TYPE_ICON_WIDTH;
    for (const k of Object.keys(merged) as ColKey[]) merged[k] = Math.round(merged[k] * uiZoom);
    return merged;
  }, [savedColWidths, uiZoom, typeIcons]);

  // Hidden columns, persisted per user (shared across every Signature pane).
  const [hiddenColsArr, setHiddenColsArr] = useUserSetting<ColKey[]>('nexum.sigPane.hiddenCols', []);
  const hiddenCols = useMemo(() => new Set(hiddenColsArr), [hiddenColsArr]);
  const isColVisible = useCallback((c: ColKey) => !hiddenCols.has(c), [hiddenCols]);
  // What the table actually draws: the user's choice, narrowed to the columns
  // the listed types use. Those are the filtered types while a type filter is
  // on, otherwise the types of the sigs in the list, so a system holding only
  // relic and data sites drops Type / State / Leads to the same way filtering to
  // them does. Re-evaluated with every paste or group change. Unknown sigs
  // don't count: they have nothing to put in those columns until their group is
  // set, and the columns come back once it is. An empty list keeps every column.
  const listedTypes = useMemo((): Set<SigType> | null => {
    // Anomalies use none of the narrowed columns, so they don't count.
    if (typeFilter.size > 0) {
      return new Set([...typeFilter].filter((k) => k !== 'anomaly').map((k) => (k === 'drifter' ? 'wormhole' : k as SigType)));
    }
    if (sigs.length === 0) return null;
    return new Set(sigs.map((s) => s.sigType).filter((ty) => ty !== 'unknown'));
  }, [typeFilter, sigs]);
  const isColShown = useCallback((c: ColKey) => {
    if (!isColVisible(c)) return false;
    const only = COL_SIG_TYPES[c];
    return !only || !listedTypes || only.some((ty) => listedTypes.has(ty));
  }, [isColVisible, listedTypes]);
  const toggleCol = (c: ColKey) =>
    setHiddenColsArr((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));
  // Portalled popover so the columns menu escapes the pane's overflow and stays
  // on-screen + scrollable even when the pane is short (viewport-aware maxHeight).
  const { open: colMenuOpen, setOpen: setColMenuOpen, pos: colPos, btnRef: colBtnRef, dropdownRef: colDropRef, openAt: openColMenu } = usePopover();

  const pendingUpdates = useRef<Map<string, Partial<Signature>>>(new Map());
  const debounceTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const sigsRef        = useRef<Signature[]>([]);
  useEffect(() => { sigsRef.current = sigs; }, [sigs]);
  // Which system the currently-loaded `sigs` belong to. `sigs` is state and lags
  // the `systemId` prop by a render on a system switch, so effects that pair the
  // two (e.g. the wormhole quarantine below) must not act until they agree —
  // otherwise the PREVIOUS system's sigs get evaluated against the NEW system,
  // wrongly quarantining its connections. Set only when real sigs land.
  const sigsSystemRef  = useRef<string | null>(null);

  // Feed this system's scanned wormhole-sig types into the map-wide index so the
  // watchlist can match them live — the user's own edits don't bump sigRev, so
  // the bulk loader wouldn't otherwise see them until a reload.
  useEffect(() => {
    setSystemSigTypes(systemId, sigs.filter((s) => s.whType).map((s) => s.whType.toUpperCase()));
  }, [sigs, systemId, setSystemSigTypes]);

  // Scan progress for the node badge, from the same live list. Runs on every
  // change to `sigs`, so pasting, adding a row by hand, setting a row's type and
  // deleting all move the percentage immediately — the bulk index would not see
  // any of them, for the reason above.
  useEffect(() => {
    setSystemScan(systemId, {
      total:   sigs.length,
      scanned: sigs.filter((s) => s.sigType && s.sigType !== 'unknown').length,
    });
  }, [sigs, systemId, setSystemScan]);

  // Same, for the richer wormhole-sig index that drives undived-hole pills and
  // the "undived wormhole" content filter — so scanning/pinning a hole here
  // updates its pill immediately, not on the next reload.
  useEffect(() => {
    // Don't publish the previous system's sigs under this systemId mid-switch
    // (see sigsSystemRef) — it would corrupt the map-wide wormhole index.
    if (sigsSystemRef.current !== systemId) return;
    setSystemWhSigs(systemId, sigs
      .filter((s) => s.sigType === 'wormhole')
      .map((s) => ({ id: s.id, sigId: s.sigId ?? '', whType: s.whType ?? '', leadsTo: s.whLeadsTo ?? '' })));
  }, [sigs, systemId, setSystemWhSigs]);

  // Overwrite-on-paste mode. When on (or when Shift is held during a paste),
  // a paste also deletes signatures whose ID is absent from the pasted scan —
  // for re-scanning a system after sites have despawned. Off by default so the
  // long-standing additive behaviour is preserved.
  const [overwriteOnPaste, setOverwriteOnPaste] = useUserSetting<boolean>(
    'nexum.sigPane.overwriteOnPaste',
    false,
  );
  // Shift is tracked in a ref because the `paste` ClipboardEvent carries no
  // modifier state, so Shift+Ctrl+V is detected via this.
  const shiftHeldRef = useRef(false);

  // Grace period (seconds) before an overwrite-paste actually deletes a
  // despawned sig. During it the row stays visible with a "being removed"
  // indicator so the user can note it / clear in-game bookmarks. 0 = instant.
  const [overwriteDelay, setOverwriteDelay] = useUserSetting<number>(
    'nexum.sigPane.overwriteDelay',
    OVERWRITE_DELAY_DEFAULT,
  );
  // Token format for the per-row "copy bookmark name" button. The map can set a
  // shared format so everyone on it copies holes identically; when it hasn't,
  // each user falls back to their own global format (edited in Map Options).
  // A K162 can have its own personal format (outbound holes are often named
  // differently); see wormholeBookmarkFormat for the order.
  const [userBookmarkFormat] = useUserSetting<string>('nexum.sig.bookmarkFormat', DEFAULT_BOOKMARK_FORMAT);
  const [userK162BookmarkFormat] = useUserSetting<string>(K162_BOOKMARK_FORMAT_KEY, '');
  const mapBookmarkFormat = useMapStore((s) => s.map.bookmarkFormat);
  const chainNumbering    = useMapStore((s) => !!s.map.chainNumbering);
  // This system's number still waits on which hole was jumped to get here
  // (utils/chainNumber.ts useChainWait): its holes show "?" to answer that.
  const chainWait         = useChainWait((s) => s.waits[systemId]);
  const chainReask        = chainWait && chainWait.mapId === activeMapId
    ? () => { void maybeConfirmWhJump(chainWait); } : null;
  const awaitingNumber    = useMapStore((s) => {
    const here = s.map.systems.find((x) => x.id === systemId);
    return !!here && !here.isHome && !here.chainLabel;
  });
  // Same map-overrides-personal resolution for the relic/data/gas SITE format.
  const [userSiteBookmarkFormat] = useUserSetting<string>('nexum.sig.siteBookmarkFormat', DEFAULT_SITE_BOOKMARK_FORMAT);
  const mapSiteBookmarkFormat = useMapStore((s) => s.map.siteBookmarkFormat);
  const siteBookmarkFormat = mapSiteBookmarkFormat && mapSiteBookmarkFormat.trim()
    ? mapSiteBookmarkFormat
    : userSiteBookmarkFormat;
  // Full wormhole catalog — needed so size/mass tokens resolve for every WH
  // type (the static map only covers k-space statics).
  const whTypes = useWormholeTypes();

  // Class of every system on the map, by name. A solved hole's leads-to IS a
  // system name, so this is what keeps {dest_type} filled after the jump.
  const classBySystemName = useMemo(() => {
    const m = new Map<string, string>();
    for (const sys of mapSystems) {
      // 'unknown' is the placeholder-node class (an unmapped destination) — as
      // a bookmark it would read worse than leaving the token empty.
      if (sys.name && sys.systemClass && sys.systemClass !== 'unknown') {
        m.set(sys.name.trim().toUpperCase(), sys.systemClass);
      }
    }
    return m;
  }, [mapSystems]);
  // The class a sig's leads-to points at: a class token picked by hand ("C5"),
  // or, once the hole is jumped and leads-to holds the system's name, that
  // system's class. Lets a K162 show where it goes in the Type column.
  const leadsToClass = useCallback((leadsTo: string | null | undefined): string | null => {
    const v = (leadsTo ?? '').trim();
    if (!v) return null;
    const byName = classBySystemName.get(v.toUpperCase());
    if (byName) return byName;
    // 'unknown' is a real leads-to value (not scanned yet), not a class.
    return Object.keys(CLASS_COLORS).find((c) => c !== 'unknown' && c.toUpperCase() === v.toUpperCase()) ?? null;
  }, [classBySystemName]);
  // Same keying, for {leads_to}: a jumped hole names its system by alias.
  const aliasBySystemName = useMemo(() => {
    const m = new Map<string, string>();
    for (const sys of mapSystems) {
      const alias = sys.alias?.trim();
      if (sys.name && alias) m.set(sys.name.trim().toUpperCase(), alias);
    }
    return m;
  }, [mapSystems]);

  // L+1: what a wormhole row's bookmark button shows. The number of where the
  // hole leads when it's a step further from home; else a number reserved on
  // the hole before the jump; else +1 to reserve one (utils/chainNumber.ts).
  const chainDestOf = useCallback((sig: Signature) => {
    const leadsTo = (sig.whLeadsTo ?? '').trim().toUpperCase();
    return leadsTo ? mapSystems.find((x) => x.name?.trim().toUpperCase() === leadsTo) : undefined;
  }, [mapSystems]);
  const chainStateOf = useCallback((sig: Signature): SigChainState => {
    const leadsTo = (sig.whLeadsTo ?? '').trim().toUpperCase();
    return sigChainState(sig, mapSystems.find((x) => x.id === systemId),
      leadsTo ? mapSystems.find((x) => x.name?.trim().toUpperCase() === leadsTo) : undefined, chainNumbering);
  }, [mapSystems, systemId, chainNumbering]);

  const copyBookmark = useCallback((sig: Signature) => {
    const format = withChain(
      wormholeBookmarkFormat(sig, mapBookmarkFormat, userBookmarkFormat, userK162BookmarkFormat), chainNumbering);
    const state = chainStateOf(sig);
    const chain = state.kind === 'number' ? state.label : '';
    // {size} follows the size picker: the connection's once jumped, else the sig's.
    const sized = { ...sig, whSize: effectiveWhSize(sig, connectionForSig(sig.id, mapConnections)) };
    const name = formatBookmarkName(format, sized, whTypes, Date.now(),
      (n) => classBySystemName.get(n.trim().toUpperCase()) ?? null,
      (n) => aliasBySystemName.get(n.trim().toUpperCase()) ?? null, chain,
      bookmarkSystemName(mapSystems.find((x) => x.id === systemId)));
    if (!name) return;
    navigator.clipboard.writeText(name)
      .then(() => toast.success(t('signatures.bookmarkCopied', { name })))
      .catch(() => toast.error(t('signatures.bookmarkCopyFailed')));
  }, [mapBookmarkFormat, userBookmarkFormat, userK162BookmarkFormat, whTypes, classBySystemName, aliasBySystemName, t,
      chainNumbering, chainStateOf, mapConnections, mapSystems, systemId]);

  // Put reserved numbers on the rows now; everyone else gets them by sig.changed.
  const applyReserved = useCallback((reserved: { id: string; chainLabel: string | null }[]) => {
    const by = new Map(reserved.map((r) => [r.id, r.chainLabel]));
    setSigs((prev) => prev.map((s) => (by.has(s.id) ? { ...s, chainLabel: by.get(s.id) ?? null } : s)));
  }, []);

  // +1: reserve the next number on this hole, then copy its bookmark with it.
  const reserveAndCopy = useCallback(async (sig: Signature) => {
    if (!activeMapId) return;
    try {
      const reserved = await reserveChainNumbers(activeMapId, systemId, [sig.id]);
      const mine = reserved.find((r) => r.id === sig.id);
      if (!mine) { toast.error(t('signatures.chainReserveFailed')); return; }
      applyReserved(reserved);
      copyBookmark({ ...sig, chainLabel: mine.chainLabel });
    } catch {
      toast.error(t('signatures.chainReserveFailed'));
    }
  }, [activeMapId, systemId, applyReserved, copyBookmark, t]);

  // Right-click a reserved number: give it back (the number isn't reused).
  const clearReserved = useCallback(async (sig: Signature) => {
    if (!activeMapId) return;
    try {
      await clearChainReservation(activeMapId, systemId, sig.id);
      applyReserved([{ id: sig.id, chainLabel: null }]);
      toast.success(t('signatures.chainCleared', { label: sig.chainLabel ?? '' }));
    } catch {
      toast.error(t('signatures.chainClearFailed'));
    }
  }, [activeMapId, systemId, applyReserved, t]);

  // Once the hole leads to a numbered system the number is the system's:
  // right-click clears it (kept for Restore, as on the map), double-click
  // changes it (the map's Set chain number).
  const clearDestNumber = useCallback(async (sig: Signature) => {
    const dest = chainDestOf(sig);
    if (!activeMapId || !dest?.chainLabel) return;
    try {
      const n = await clearChainNumbers(activeMapId, [dest.id]);
      toast.success(t('chainNumber.cleared', { count: n }));
    } catch {
      toast.error(t('signatures.chainClearFailed'));
    }
  }, [activeMapId, chainDestOf, t]);
  const saveDestNumber = useCallback(async (sig: Signature, value: string) => {
    const dest = chainDestOf(sig);
    const label = value.trim();
    if (!activeMapId || !dest || !label || label === dest.chainLabel) return;
    if (!CHAIN_LABEL_RE.test(label)) { toast.error(t('chainNumber.invalid')); return; }
    try {
      await api(`/api/maps/${activeMapId}/systems/${dest.id}`, { method: 'PATCH', body: JSON.stringify({ chainLabel: label }) });
      useMapStore.getState().applyRemote({ type: 'system.update', id: dest.id, updates: { chainLabel: label } });
      toast.success(t('signatures.chainChanged', { label }));
    } catch (err) {
      const key = !(err instanceof ApiError) || err.status !== 409 ? 'chainNumber.saveFailed'
        : err.code === 'chain_label_beneath_own' ? 'chainNumber.beneathOwn' : 'chainNumber.inUse';
      toast.error(t(key, { label, from: dest.chainLabel ?? '' }));
    }
  }, [activeMapId, chainDestOf, t]);

  // Double-click a reserved number: type another in its place (right-click
  // still gives it back). The row's id while its number is being edited.
  const [chainEdit, setChainEdit] = useState<{ id: string; value: string } | null>(null);
  const saveChainEdit = useCallback(async (sig: Signature, value: string) => {
    setChainEdit(null);
    const label = value.trim();
    if (!activeMapId || !label || label === sig.chainLabel) return;
    try {
      await setChainReservation(activeMapId, systemId, sig.id, label);
      applyReserved([{ id: sig.id, chainLabel: label }]);
      toast.success(t('signatures.chainChanged', { label }));
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      toast.error(code === 'inUse' ? t('signatures.chainInUse', { label })
        : code === 'notChild' || code === 'badLabel' ? t('signatures.chainNotChild', { label })
        : code === 'notReserved' ? t('signatures.chainJumped')
        : t('signatures.chainChangeFailed'));
    }
  }, [activeMapId, systemId, applyReserved, t]);
  const copySiteBookmark = useCallback((sig: Signature) => {
    const name = formatSiteBookmarkName(siteBookmarkFormat, sig, Date.now(),
      bookmarkSystemName(mapSystems.find((x) => x.id === systemId)));
    if (!name) return;
    navigator.clipboard.writeText(name)
      .then(() => toast.success(t('signatures.bookmarkCopied', { name })))
      .catch(() => toast.error(t('signatures.bookmarkCopyFailed')));
  }, [siteBookmarkFormat, t, mapSystems, systemId]);

  // Sigs currently drawn with the pending-removal indicator. The timers that
  // actually delete them live in the removal queue — unmounting this pane (or
  // switching system) must not cancel a deletion the user has already asked
  // for, which is what used to leave despawned sigs behind.
  const [removing, setRemoving] = useState<Set<string>>(new Set());

  // Follow the queue: drop the row when its removal lands, and keep the
  // indicator in step when another pane instance schedules or cancels one.
  useEffect(() => subscribeSigRemovals((e) => {
    if (e.systemId !== systemId) return;
    if (e.kind === 'removed') {
      setSigs((prev) => prev.filter((s) => s.id !== e.sigRowId));
      setSelected((prev) => { const next = new Set(prev); next.delete(e.sigRowId); return next; });
      // A sig backing a wormhole vanishing means the hole collapsed: sever the
      // connection but keep it on the map.
      // When a paste removed it, that paste's Ctrl+Z mends the link too.
      if (e.sig && backsALink(e.sig)) {
        const sig = e.sig;
        adoptRemovalSideEffects(e.sigRowId, () => reevaluateConnectionsForSystem(
          systemId, sigsRef.current.filter((s) => s.id !== e.sigRowId), sig, true));
      }
    }
    setRemoving((prev) => {
      const next = new Set(prev);
      if (e.kind === 'scheduled') next.add(e.sigRowId); else next.delete(e.sigRowId);
      return next;
    });
  }), [systemId]);

  // Track whether Shift is physically held — the `paste` ClipboardEvent itself
  // carries no modifier state, so Shift+Ctrl+V is detected via this ref.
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

  const { isShareMode } = useShareMode();

  // Sum of all column widths (plus the fixed checkbox / actions columns when
  // present). Applied as the table's min-width so a narrow pane scrolls
  // horizontally inside .sig-table-wrap instead of table-layout:fixed
  // squeezing every column down — which is what clipped the leads-to name and
  // spilled the copy button over the next column.
  const tableMinWidth = useMemo(
    () => (Object.entries(colWidths) as Array<[ColKey, number]>)
      .reduce((a, [k, w]) => a + (isColShown(k) ? w : 0), 0) + (isShareMode ? 0 : 24 + 28),
    [colWidths, isShareMode, isColShown],
  );

  // Name (or Notes when Name is hidden) takes any width the pane has beyond
  // the other columns'. Its <col> gets no width (the table's min-width still
  // covers its own), so every other column stays exactly the width it was set
  // to: a drag then starts from what's on screen, and the Group column doesn't
  // double in icon mode. See utils/columnResize.
  const filler: ColKey | null = isColShown('name') ? 'name' : isColShown('notes') ? 'notes' : null;
  const colW = (c: ColKey) => (c === filler ? undefined : colWidths[c]);

  // Bumped when another client changes this system's sigs (live sync).
  const sigRev = useMapStore((s) => s.sigRev[systemId] ?? 0);

  useEffect(() => {
    if (!activeMapId) return;
    // Pending overwrite-removals are NOT cancelled here. They live in the
    // module-level queue with the map + system they belong to, so switching
    // system just changes which of them this pane draws — it no longer abandons
    // deletions the user has already asked for (which is what left despawned
    // sigs behind: clearing bookmarks means hopping the chain).
    // Deliberate: clears this pane's own state when the record it shows changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRemoving(pendingRemovalIds(systemId));
    setSigs([]);
    setSelected(new Set());

    // Share viewers have the sigs already embedded in the per-system store
    // payload (SharedMapView populates them on hydrate). The /api/maps/...
    // route would 22P02-crash on the placeholder "shared" mapId and isn't
    // exposed via optionalAuth anyway, so skip the fetch entirely.
    if (isShareMode) {
      const sys = useMapStore.getState().map.systems.find((s) => s.id === systemId);
      const embedded = (sys as { signatures?: Signature[] } | undefined)?.signatures ?? [];
      setSigs(embedded);
      sigsSystemRef.current = systemId;
      return;
    }

    // A system just created by a jump may not have committed server-side yet;
    // wait for its create POST before fetching, or the GET 404s ("Failed to
    // load signatures"). Existing systems resolve to null and fetch at once.
    let cancelled = false;
    const fetchSigs = () => {
      if (cancelled) return;
      api<Signature[]>(`/api/maps/${activeMapId}/systems/${systemId}/signatures`)
        .then((data) => { if (!cancelled) { setSigs(data); sigsSystemRef.current = systemId; } })
        .catch(() => { if (!cancelled) toast.error(i18n.t('signatures.loadFailed')); });
    };
    const pending = awaitSystemCreate(systemId);
    if (pending) void pending.then(fetchSigs); else fetchSigs();
    return () => { cancelled = true; };
  }, [activeMapId, systemId, isShareMode]);

  // Live sync: when a remote client changes this system's sigs, re-fetch in
  // place (no clear/flicker, keeps selection). Guarded so it doesn't fire on
  // the initial mount (rev starts at 0).
  useEffect(() => {
    if (!activeMapId || isShareMode || sigRev === 0) return;
    api<Signature[]>(`/api/maps/${activeMapId}/systems/${systemId}/signatures`)
      .then((data) => { setSigs(withDrafts(data, sigsRef.current)); sigsSystemRef.current = systemId; })
      .catch(() => {});
  }, [sigRev, activeMapId, systemId, isShareMode]);

  // Mass/life belong to the hole, so they go on the CONNECTION once one backs
  // the sig — that's what keeps this sig, the one on the far side and the map
  // edge showing the same thing. Until then they stage on the signature.
  const setWhState = (
    sig: Signature,
    patch: { massStatus?: MassStatus | ''; timeStatus?: TimeStatus | ''; whSize?: ConnectionSize | '' },
  ) => {
    const conn = connectionForSig(sig.id, mapConnections);
    if (conn) {
      const { updateConnection } = useMapStore.getState();
      updateConnection(conn.id, {
        // The connection spells "nothing noted" as stable/fresh; the sig cell
        // spells it blank. Translate rather than storing a third vocabulary.
        ...(patch.massStatus !== undefined ? { massStatus: patch.massStatus || 'stable' } : {}),
        // A hole's life is tracked as an EXPIRY; timeStatus is derived from it.
        // Setting the bucket on its own is recomputed away within seconds, which
        // is why marking EOL used to come back as "< 1 day".
        ...(patch.timeStatus !== undefined ? lifePatch(patch.timeStatus, conn, whTypes) : {}),
        // A connection always has a size; unknown goes back to the default.
        ...(patch.whSize !== undefined ? { size: patch.whSize || 'large' } : {}),
      });
      return;
    }
    updateSig(sig.id, patch as Partial<Signature>);
  };

  // Save a draft once it holds something. Edits made while the create is in
  // flight land on the draft row and are sent on to the saved row afterwards.
  const savingDrafts = useRef<Set<string>>(new Set());
  const saveDraft = async (draftId: string) => {
    const draft = sigsRef.current.find((s) => s.id === draftId);
    if (!draft || !activeMapId || isContentlessSig(draft) || savingDrafts.current.has(draftId)) return;
    savingDrafts.current.add(draftId);
    const sent = Object.fromEntries(DRAFT_FIELDS.map((k) => [k, draft[k]])) as Pick<Signature, typeof DRAFT_FIELDS[number]>;
    try {
      const saved = await api<Signature>(
        `/api/maps/${activeMapId}/systems/${systemId}/signatures`,
        { method: 'POST', body: JSON.stringify(sent) },
      );
      const now = sigsRef.current.find((s) => s.id === draftId);
      // A typed id that already exists lands on that row server-side, so the
      // draft folds into it rather than showing twice.
      setSigs((prev) => prev.some((s) => s.id === saved.id)
        ? prev.filter((s) => s.id !== draftId)
        : prev.map((s) => (s.id === draftId ? { ...saved } : s)));
      setSelected((prev) => {
        if (!prev.has(draftId)) return prev;
        const next = new Set(prev); next.delete(draftId); next.add(saved.id); return next;
      });
      // Carry over later edits, and run the wormhole fields through updateSig
      // so connections are matched as they would be for any other edit.
      const follow: Partial<Signature> = {};
      for (const k of DRAFT_FIELDS) {
        const v = now?.[k] ?? sent[k];
        if (v !== saved[k] || ((k === 'whType' || k === 'whLeadsTo') && v)) (follow as Record<string, string>)[k] = v;
      }
      if (Object.keys(follow).length) updateSig(saved.id, follow);
    } catch {
      toast.error(t('signatures.saveFailed'));
    } finally {
      savingDrafts.current.delete(draftId);
    }
  };

  // quiet: a fill worked out from the map, not a pilot's edit -- no K162 alert.
  const updateSig = (id: string, updates: Partial<Signature>, quiet = false) => {
    if (isDraft(id)) {
      setSigs((prev) => prev.map((s) => (s.id === id ? { ...s, ...updates } : s)));
      clearTimeout(debounceTimers.current.get(id));
      debounceTimers.current.set(id, setTimeout(() => { void saveDraft(id); }, 500));
      return;
    }
    const existing = sigsRef.current.find((s) => s.id === id);
    const withTs = { ...updates, updatedAt: new Date().toISOString() };
    setSigs((prev) => prev.map((s) => s.id === id ? { ...s, ...withTs } : s));

    // Inbound K162 alert: fire once when a sig's whType transitions INTO K162
    // (anything else, including blank, → K162). Strong intel signal that
    // something just connected to this system from outside the chain.
    if (
      !quiet &&
      'whType' in updates &&
      updates.whType?.toUpperCase() === 'K162' &&
      existing?.whType?.toUpperCase() !== 'K162'
    ) {
      const sysForAlert = mapSystems.find((s) => s.id === systemId);
      alertInboundK162(sysForAlert ? systemDisplayName(sysForAlert) : 'unknown system');
    }

    // Re-evaluate connections whenever whType or whLeadsTo changes — either
    // to fill / upgrade the connection, or to clear it if this edit removed
    // the only backing sig.
    if ('whType' in updates || 'whLeadsTo' in updates) {
      const nextSigs = sigsRef.current.map((s) => (s.id === id ? { ...s, ...updates } : s));
      // Clearing the staged copy once a connection has taken it over keeps a
      // single source of truth; without it the sig would quietly disagree with
      // the connection the moment either side changed.
      reevaluateConnectionsForSystem(systemId, nextSigs, existing, false, (sigRowId) =>
        updateSig(sigRowId, { massStatus: '', timeStatus: '', whSize: '' }));
    }

    pendingUpdates.current.set(id, { ...(pendingUpdates.current.get(id) ?? {}), ...updates });
    clearTimeout(debounceTimers.current.get(id));
    debounceTimers.current.set(id, setTimeout(async () => {
      const payload = pendingUpdates.current.get(id);
      if (!payload || !activeMapId) return;
      pendingUpdates.current.delete(id);
      const url = `/api/maps/${activeMapId}/systems/${systemId}/signatures/${id}`;
      const reload = () => api<Signature[]>(`/api/maps/${activeMapId}/systems/${systemId}/signatures`)
        .then((data) => { if (sigsSystemRef.current === systemId) setSigs(withDrafts(data, sigsRef.current)); })
        .catch(() => {});
      api(url, { method: 'PATCH', body: JSON.stringify(payload) }).catch((err) => {
        if (!(err instanceof ApiError && err.code === 'duplicate_sig')) {
          toast.error(t('signatures.saveFailed'));
          return;
        }
        // Another row in this system already has that scan id. Keep whatever
        // else was edited alongside it, then re-fetch so the id cell shows what
        // the server actually holds.
        toast.error(t('signatures.duplicateId', { id: payload.sigId ?? '' }));
        const rest = { ...payload };
        delete rest.sigId;
        const retry = Object.keys(rest).length
          ? api(url, { method: 'PATCH', body: JSON.stringify(rest) })
          : Promise.resolve();
        void retry.catch(() => toast.error(t('signatures.saveFailed'))).finally(reload);
      });
    }, 500));
  };

  // Annotate K162 (return-side) wormhole sigs with the real source type. The
  // scanned sig on this side only ever reads "K162"; the shared connection,
  // however, has already resolved to the originating code (e.g. B449) via
  // whAutoDetect. Drop that into the sig's notes so the source hole is visible
  // from the K162 system without clicking the connection line. Only fills an
  // empty notes field (never clobbers a user-typed one) and matches the sig to
  // its connection by leads-to, so a system with several holes fills the right
  // row.
  useEffect(() => {
    if (!canEdit || isShareMode) return;
    for (const sig of sigs) {
      if (sig.notes) continue;
      if (sig.sigType !== 'wormhole') continue;
      if (sig.whType?.toUpperCase() !== 'K162') continue;
      const leads = sig.whLeadsTo?.toUpperCase();
      if (!leads) continue;
      let source: string | null = null;
      for (const conn of mapConnections) {
        if (conn.connectionType !== 'standard') continue;
        const otherId =
          conn.sourceId === systemId ? conn.targetId :
          conn.targetId === systemId ? conn.sourceId : null;
        if (!otherId) continue;
        const other = mapSystems.find((s) => s.id === otherId);
        if (!other) continue;
        const oc = other.systemClass.toUpperCase();
        const on = (other.name ?? '').toUpperCase();
        if (leads !== oc && leads !== on) continue;
        const t = conn.type?.toUpperCase();
        if (t && t !== 'K162') { source = conn.type; break; }
      }
      if (source) updateSig(sig.id, { notes: source });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sigs, mapConnections, mapSystems, systemId, canEdit, isShareMode]);

  // A hole's type and leads-to, where its row has none, from the link it backs
  // on the map (utils/whSigFill.ts). The link can know them when the row
  // doesn't -- typed on the link, the K162 end of a hole typed at the other,
  // a jump -- and the map then said "B735" while the row, and everything read
  // from the rows (copy, export), stayed blank. Blanks only.
  const whSigsBySystem = useMapStore((s) => s.whSigsBySystem);
  useEffect(() => {
    if (!canEdit || isShareMode) return;
    const hereSys = mapSystems.find((s) => s.id === systemId);
    if (!hereSys) return;
    const here = { id: hereSys.id, name: hereSys.name ?? '', systemClass: hereSys.systemClass };
    const systems = new Map(mapSystems.map((s) => [s.id, { id: s.id, name: s.name ?? '', systemClass: s.systemClass }]));
    const mine = sigs.filter((s) => !isDraft(s.id) && s.sigType === 'wormhole')
      .map((s) => ({ id: s.id, whType: s.whType ?? '', leadsTo: s.whLeadsTo ?? '' }));
    const bySystem = { ...whSigsBySystem, [systemId]: mine };
    for (const s of mine) {
      const fill = linkFill(s, here, systems, mapConnections, bySystem, whTypes);
      if (fill.whType || fill.whLeadsTo) updateSig(s.id, fill, true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sigs, mapConnections, mapSystems, whSigsBySystem, whTypes, systemId, canEdit, isShareMode]);

  // Quarantine orphaned wormhole links. A live wormhole always shows as a sig
  // on BOTH ends, so if this system has been scanned (has sigs) yet carries no
  // wormhole signature at all, any established (typed) wormhole connection it
  // has must have collapsed — flag it broken. Catches holes whose sigs were
  // removed by any path, not just a delete that precisely matched the type.
  // 'unknown' sigs (unresolved scans) count as possible wormholes so a
  // mid-scan system isn't quarantined prematurely; typeless / freshly-tracked
  // connections (no conn.type) are left alone.
  useEffect(() => {
    if (!canEdit || isShareMode || sigs.length === 0) return;
    // Only act once `sigs` are the loaded set for THIS system — otherwise the
    // previous system's sigs (mid system-switch) would quarantine this system's
    // connections. This guard is the fix for connections going "broken" for no
    // reason just by navigating the chain.
    if (sigsSystemRef.current !== systemId) return;
    const hasWh = sigs.some((s) => s.sigType === 'wormhole' || s.sigType === 'unknown' || !!s.whType);
    if (hasWh) return;
    const { map: m, updateConnection } = useMapStore.getState();
    for (const conn of m.connections) {
      if (conn.connectionType !== 'standard' || conn.broken || !conn.type) continue;
      if (conn.sourceId !== systemId && conn.targetId !== systemId) continue;
      updateConnection(conn.id, { broken: true });
    }
  }, [sigs, systemId, canEdit, isShareMode]);

  // A wormhole link that turns up after its signature was typed (scan, then
  // jump) used to keep no type and the default Large size until someone opened
  // the connection panel, so an XL hole showed as Large on the map. Match this
  // system's typed sigs against its links whenever a link is added or the sigs
  // load: the same fill a sig edit does, which also sets the size from the
  // type. Only empty / K162 types are filled; anything typed by hand is kept.
  const linkKey = useMemo(
    () => mapConnections
      .filter((c) => c.connectionType === 'standard' && (c.sourceId === systemId || c.targetId === systemId))
      .map((c) => `${c.id}:${c.type ?? ''}`)
      .join(','),
    [mapConnections, systemId],
  );
  useEffect(() => {
    if (!canEdit || isShareMode || sigs.length === 0 || !linkKey) return;
    if (sigsSystemRef.current !== systemId) return;
    reevaluateConnectionsForSystem(systemId, sigs, undefined, false);
  }, [linkKey, sigs, systemId, canEdit, isShareMode]);

  // Drop any pending overwrite-removal timer/indicator for this id (the row is
  // being deleted now, whether by the timer firing or a manual delete).
  const clearRemoval = (id: string) => {
    cancelSigRemoval(id);
    setRemoving((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev); next.delete(id); return next;
    });
  };

  const deleteSig = (id: string) => {
    if (isDraft(id)) {
      clearTimeout(debounceTimers.current.get(id));
      setSigs((prev) => prev.filter((s) => s.id !== id));
      setSelected((prev) => { const next = new Set(prev); next.delete(id); return next; });
      return;
    }
    if (!activeMapId) return;
    clearRemoval(id);
    const deleted = sigsRef.current.find((s) => s.id === id);
    setSigs((prev) => prev.filter((s) => s.id !== id));
    setSelected((prev) => { const next = new Set(prev); next.delete(id); return next; });

    // If the deleted sig was backing a connection, quarantine it — the hole
    // collapsed, so the connection is severed (broken) but kept on the map.
    if (deleted && backsALink(deleted)) {
      const nextSigs = sigsRef.current.filter((s) => s.id !== id);
      reevaluateConnectionsForSystem(systemId, nextSigs, deleted, true);
    }

    api(`/api/maps/${activeMapId}/systems/${systemId}/signatures/${id}`, { method: 'DELETE' })
      .catch(() => toast.error(t('signatures.deleteFailed')));
  };

  // Mark a despawned sig for removal after `delaySec`, keeping it visible with
  // the indicator meanwhile. delaySec <= 0 deletes immediately. Reschedules
  // cleanly if the sig was already pending. The timer lives in the removal
  // queue, not this component, so navigating away doesn't drop the deletion —
  // the pane's own subscription (below) drops the row when it lands.
  const scheduleRemoval = (id: string, delaySec: number) => {
    if (!activeMapId) return;
    const sig = sigsRef.current.find((s) => s.id === id);
    if (!sig) return;
    if (delaySec > 0) setRemoving((prev) => { const next = new Set(prev); next.add(id); return next; });
    scheduleSigRemoval(activeMapId, systemId, sig, delaySec);
  };

  const processPaste = useCallback(async (pastedRows: ParsedSig[], overwrite: boolean, delaySec: number) => {
    if (!activeMapId) return;
    const parsed = forScannedSystem(pastedRows, systemClass);
    // An empty draft was an "Add signature" click, most likely to focus the
    // pane for this paste; drop it rather than leave a blank row behind.
    for (const s of sigsRef.current) if (isDraft(s.id) && isContentlessSig(s)) deleteSig(s.id);
    const existing = sigsRef.current.filter((s) => !isDraft(s.id));
    const toUpdate: { id: string; updates: Partial<Signature> }[] = [];
    const toCreate: ParsedSig[] = [];
    // What this paste does, so Ctrl+Z can put it back (utils/sigPasteUndo).
    const record: SigPasteRecord = { mapId: activeMapId, systemId, created: [], updated: [], removed: [], at: Date.now() };

    for (const p of parsed) {
      const match = existing.find((s) => s.sigId.toUpperCase() === p.sigId.toUpperCase());
      if (match) {
        const updates = pasteUpdatesFor(match, p);
        toUpdate.push({ id: match.id, updates });
        const prev = previousValues(match, updates);
        if (Object.keys(prev).length) record.updated.push({ id: match.id, prev });
      } else {
        toCreate.push(p);
      }
    }

    // In overwrite mode, remove scanned sigs that are no longer in the paste
    // (despawned since the last scan). Rather than deleting outright they're
    // flagged for removal and deleted after `delaySec`, so the user gets a
    // visible indicator and time to clear in-game bookmarks. A sig that
    // reappears in this paste has any pending removal cancelled. Rows still
    // present keep their age, type, and connection links; blank/manually-added
    // rows (no sig ID) are left alone. Default (additive) mode is untouched.
    if (overwrite) {
      const pastedIds = new Set(parsed.map((p) => p.sigId));
      for (const s of existing) {
        if (!s.sigId) {
          // Blank-ID rows are usually in-progress manual entries — leave them
          // be. A truly empty one (an unfilled "Add signature" click) is just
          // litter, so sweep it as part of the clear-down.
          if (isContentlessSig(s)) scheduleRemoval(s.id, delaySec);
          continue;
        }
        if (pastedIds.has(s.sigId)) clearRemoval(s.id);
        else {
          // One already waiting belongs to an earlier paste's undo.
          if (!isSigRemovalPending(s.id)) record.removed.push(s);
          scheduleRemoval(s.id, delaySec);
        }
      }
      // The scan also clears this system on the maps that sync with this one,
      // which otherwise keep sigs that despawned long ago. Server-side, and
      // only when sync is on; best-effort -- the next paste tries again.
      if (pastedIds.size > 0) {
        api(`/api/maps/${activeMapId}/systems/${systemId}/signatures/scan`, {
          method: 'POST', body: JSON.stringify({ sigIds: [...pastedIds] }),
        }).catch(() => { /* best-effort */ });
      }
    }

    // A K162 a paste fills in (a Drifter hub's exits) is the scanner's name
    // read, not a new hole someone spotted: no inbound K162 alert.
    for (const { id, updates } of toUpdate) updateSig(id, updates, !!updates.whType);

    // Everything this paste lists is still there: restart its "not seen for
    // N days" clock (Map controls > Remove old signatures), changed or not.
    // Best-effort, like the scan call above.
    const seenIds = toUpdate.length ? parsed.map((p) => p.sigId).filter(Boolean) : [];
    // The scan age view (utils/scanAge.ts) counts this paste straight away.
    if (parsed.length) useMapStore.getState().markScanned(systemId);
    if (seenIds.length) {
      api(`/api/maps/${activeMapId}/systems/${systemId}/signatures/seen`, {
        method: 'POST', body: JSON.stringify({ sigIds: seenIds }),
      }).catch(() => { /* best-effort */ });
    }

    // Fire all creates in parallel, gather the successes, then do ONE setSigs
    // that includes the new rows and re-sorts. The previous version sorted
    // before the per-sig setSigs callbacks had flushed, so newly-created
    // entries weren't being sorted at all.
    const results = await Promise.all(
      toCreate.map((p) =>
        api<Signature>(
          `/api/maps/${activeMapId}/systems/${systemId}/signatures`,
          { method: 'POST', body: JSON.stringify({
            sigId: p.sigId, sigType: p.sigType, name: p.name, whLeadsTo: p.whLeadsTo, whType: p.whType,
            ...(p.sigType === 'wormhole' ? PASTED_WH_STATE : {}),
          }) },
        ).catch(() => null),
      ),
    );
    const created = results.filter((s): s is Signature => s !== null);
    // A create that didn't reach the server (a deploy restarting it, say) must
    // say so: the pilot would otherwise take the missing rows as despawned.
    if (created.length < results.length) toast.error(t('signatures.saveFailed'));
    // A create that landed on a row someone else added meanwhile (the server
    // merges on scan id) isn't this paste's to take back.
    const before = new Set(sigsRef.current.map((s) => s.id));
    record.created = created.filter((c) => !before.has(c.id)).map((c) => c.id);

    if (pasteChanged(record)) {
      const step = pushSigPasteUndo(record);
      // Marking sigs for removal is the part that hurts when the scan was the
      // wrong one: say so, with the way back.
      if (record.removed.length) {
        toast.show(t('signatures.pasteMarked', { count: record.removed.length }), {
          kind: 'info', ttlMs: 8000,
          actions: [{ label: t('signatures.undoPaste'), onClick: () => { void undoStep(step); } }],
        });
      }
    }

    // A create for an id someone else added meanwhile comes back as THAT row
    // (the server merges on scan id), which the live refresh may already have
    // put in the list -- so merge by row id rather than appending.
    setSigs((prev) => {
      const byId = new Map(prev.map((s) => [s.id, s]));
      for (const c of created) byId.set(c.id, { ...byId.get(c.id), ...c });
      return [...byId.values()].sort((a, b) => a.sigId.localeCompare(b.sigId));
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMapId, systemId, systemClass]);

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
      const parsed = parseSigClipboard(text);
      if (parsed.length === 0) return;

      e.preventDefault();

      // Overwrite when the mode is toggled on OR Shift is held for this paste.
      const overwrite = overwriteOnPaste || shiftHeldRef.current;
      const delaySec = overwriteDelay;

      // Warn if the character is in a different system than the one being edited
      if (currentSystemId && currentSystemId !== systemId) {
        const cur = mapSystems.find((s) => s.id === currentSystemId);
        const sel = mapSystems.find((s) => s.id === systemId);
        const currentName  = cur ? systemDisplayName(cur) : 'unknown';
        const selectedName = sel ? systemDisplayName(sel) : 'unknown';
        setPendingAction({
          message: t('signatures.pasteDifferentSystem', { current: currentName, selected: selectedName }),
          fn: () => processPaste(parsed, overwrite, delaySec),
          confirmLabel: t('actions.ok'),
          showDontAskAgain: false,
        });
        return;
      }

      // The tracked character being here doesn't mean the scan is from here:
      // a scan copied just after a jump (before the map has seen it), or by
      // another character, lands on this system. Not one scan id in common
      // with a system that has a few is the tell.
      const scanned = sigsSystemRef.current === systemId
        ? sigsRef.current.filter((s) => !isDraft(s.id) && s.sigId) : [];
      if (readUserSetting<boolean>(CONFIRM_SIG_MISMATCH_KEY, true)
          && looksLikeOtherSystem(scanned, parsed.map((p) => p.sigId))) {
        const sel = mapSystems.find((s) => s.id === systemId);
        setPendingAction({
          message: t('signatures.pasteMismatch', { system: sel ? systemDisplayName(sel) : 'unknown' }),
          fn: () => processPaste(parsed, overwrite, delaySec),
          confirmLabel: t('signatures.pasteAnyway'),
          // Its own setting, switched back on in Map Controls > Confirmations.
          showDontAskAgain: true,
          onDontAskAgain: () => writeUserSetting(CONFIRM_SIG_MISMATCH_KEY, false),
        });
        return;
      }

      processPaste(parsed, overwrite, delaySec);
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [activeMapId, systemId, currentSystemId, mapSystems, processPaste, overwriteOnPaste, overwriteDelay, t]);

  const addSig = () => {
    if (!activeMapId) return;
    const now = new Date().toISOString();
    setSigs((prev) => [...prev, {
      id: DRAFT_PREFIX + crypto.randomUUID(), sigId: '', sigType: 'unknown', name: '', notes: '',
      whType: '', whLeadsTo: '', ghostType: '', massStatus: '', timeStatus: '',
      createdAt: now, updatedAt: now,
    }]);
  };

  // Anomalies as rows of this table: handed over by the unseen anomaly pane
  // (utils/mergedAnoms), which still loads, syncs and takes their pastes.
  const mergedAnoms = useMergedAnoms((st) => (mergeAnoms && st.cur?.systemId === systemId ? st.cur : null));
  const anoms = mergedAnoms?.anoms ?? EMPTY_ANOMS;
  const visibleAnoms = typeFilter.size ? (typeFilter.has('anomaly') ? anoms : EMPTY_ANOMS) : anoms;
  const [selAnoms, setSelAnoms] = useState<Set<string>>(new Set());
  useEffect(() => {
    // Deliberate: a new system starts with nothing ticked.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelAnoms(new Set());
  }, [systemId]);
  const toggleAnomSelect = (id: string) => setSelAnoms((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const confirm = (message: string, action: () => void) => {
    if (shouldSkipConfirm()) { action(); return; }
    setPendingAction({ message, fn: action });
  };

  const deleteSelected = () => {
    const anomIds = [...selAnoms];
    confirm(
      anomIds.length
        ? t('signatures.deleteBothConfirm', { sigs: selected.size, anoms: anomIds.length })
        : t('signatures.deleteSelectedConfirm', { count: selected.size }),
      () => {
        for (const id of selected) deleteSig(id);
        for (const id of anomIds) mergedAnoms?.remove(id);
        setSelAnoms(new Set());
      },
    );
  };

  // Bulk-assign a sig type to every selected row.
  const setSelectedType = (type: SigType) => {
    for (const id of selected) updateSig(id, { sigType: type });
  };

  // Holes that can still take a reserved number (drafts aren't saved yet).
  const unnumbered = useMemo(
    () => sigs.filter((s) => !isDraft(s.id) && chainStateOf(s).kind === 'reserve'),
    [sigs, chainStateOf]);

  // Number all: every hole without a number, statics first, then by sig ID.
  const numberAll = async () => {
    if (!activeMapId || !unnumbered.length) return;
    try {
      const order = numberAllOrder(unnumbered, systemStatics).map((s) => s.id);
      const reserved = await reserveChainNumbers(activeMapId, systemId, order);
      applyReserved(reserved);
      const fresh = reserved.filter((r) => order.includes(r.id)).length;
      toast.success(t('signatures.chainNumberedAll', { count: fresh }));
    } catch {
      toast.error(t('signatures.chainReserveFailed'));
    }
  };

  const deleteAll = () => {
    const anomIds = anoms.map((a) => a.id);
    confirm(
      anomIds.length
        ? t('signatures.deleteBothConfirm', { sigs: sigsRef.current.length, anoms: anomIds.length })
        : t('signatures.deleteAllConfirm', { count: sigsRef.current.length }),
      () => {
        for (const sig of sigsRef.current) deleteSig(sig.id);
        for (const id of anomIds) mergedAnoms?.remove(id);
        setSelAnoms(new Set());
      },
    );
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const allChecked = sigs.length + anoms.length > 0 && selected.size === sigs.length && selAnoms.size === anoms.length;
  const someChecked = selected.size + selAnoms.size > 0 && !allChecked;
  const toggleAll = () => {
    setSelected(allChecked ? new Set() : new Set(sigs.map((s) => s.id)));
    setSelAnoms(allChecked ? new Set() : new Set(anoms.map((a) => a.id)));
  };

  const handleSort = (col: SortCol) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  };

  const hasDrifterHoles = sigs.some(isDrifterHole);

  const sortedSigs = useMemo(() => {
    const base = typeFilter.size ? sigs.filter((s) => typeFilter.has(sigFilterKey(s))) : sigs;
    if (!sortCol) return base;
    return [...base].sort((a, b) => {
      const av = sigSortKey(a, sortCol).toLowerCase();
      const bv = sigSortKey(b, sortCol).toLowerCase();
      const cmp = av.localeCompare(bv);
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [sigs, sortCol, sortDir, typeFilter]);

  // The table's rows: the signatures, and any anomalies sorted in with them
  // on a column they share (else after them, by ID).
  const rows = useMemo<TableRow[]>(() => {
    const out: TableRow[] = sortedSigs.map((sig) => ({ kind: 'sig', sig }));
    if (!visibleAnoms.length) return out;
    const key = sortCol ? ANOM_SORT_KEY[sortCol] : undefined;
    if (!sortCol || !key) {
      const byId = [...visibleAnoms].sort((a, b) => a.anomId.localeCompare(b.anomId));
      return [...out, ...byId.map((anom): TableRow => ({ kind: 'anom', anom }))];
    }
    const k = (r: TableRow) => (r.kind === 'sig' ? sigSortKey(r.sig, sortCol) : (r.anom[key] ?? '')).toLowerCase();
    return [...out, ...visibleAnoms.map((anom): TableRow => ({ kind: 'anom', anom }))].sort((a, b) => {
      const cmp = k(a).localeCompare(k(b));
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [sortedSigs, visibleAnoms, sortCol, sortDir]);

  // A drag on a header's right edge (see utils/columnResize for which column
  // it resizes). Widths are saved at 100% text size.
  const resizer = (at: ColKey) => {
    const target = edgeTarget(RESIZE_ORDER.filter(isColShown), filler, at);
    if (!target) return null;
    return (
      <div
        className="sig-th__resize"
        onMouseDown={(e) => {
          const th = e.currentTarget.closest('th');
          const el = target.sign === 1 ? th : th?.nextElementSibling;
          if (!el) return;
          dragColumn(e, el, target.sign, (px) =>
            setColWidths((prev) => ({ ...prev, [target.col]: Math.round(px / uiZoom) })));
        }}
      />
    );
  };

  const sortInd = (col: SortCol) =>
    sortCol === col ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';

  // An anomaly as a row of this table: ID, its kind in the Group column, name,
  // notes and times; the signature-only cells stay empty.
  const anomLabel = (at: AnomType) => t('signatures.anomGroup', { type: t(`anomType.${at}`) });
  const anomRow = (a: Anomaly) => {
    const m = mergedAnoms;
    const gone = m?.removing.has(a.id) ?? false;
    return (
      <tr
        key={`anom-${a.id}`}
        className={`sig-row--anom${selAnoms.has(a.id) ? ' sig-row--selected' : ''}${gone ? ' sig-row--removing' : ''}`}
        style={gone && overwriteDelay > 0 ? { animationDuration: `${overwriteDelay}s` } : undefined}
      >
        <ScoutCell byCharId={a.createdByCharId} byName={a.createdByName} />
        {!isShareMode && (
          <td>
            <input type="checkbox" className="sig-checkbox" checked={selAnoms.has(a.id)} onChange={() => toggleAnomSelect(a.id)} />
          </td>
        )}
        <td>
          <input
            className="sig-input sig-input--id"
            value={a.anomId}
            onChange={(e) => m?.update(a.id, { anomId: e.target.value.toUpperCase() })}
            placeholder="ABC-123"
            maxLength={7}
            spellCheck={false}
            readOnly={!canEdit}
          />
        </td>
        <td>
          <Select
            className="sig-type-select"
            value={a.anomType}
            onChange={(v) => m?.update(a.id, { anomType: v as AnomType })}
            options={ANOM_TYPES.map((at) => ({
              value: at,
              text:  t(`anomType.${at}`),
              label: <span className={`sig-select--type-${at}`}>{t(`anomType.${at}`)}</span>,
            }))}
          />
        </td>
        {isColShown('whtype')  && <td className="sig-td--wh" />}
        {isColShown('whstate') && <td className="sig-td--whstate" />}
        {isColShown('leadsto') && <td className="sig-td--wh" />}
        {/* Anomaly rows are marked here, where a signature has its bookmark
            button: the Group column shows just the kind ("Combat"). */}
        {!isShareMode && (
          <td className="sig-td--bookmark sig-td--anom" data-tooltip={anomLabel(a.anomType)}>
            <SparkleIcon size={14} weight="fill" aria-label={anomLabel(a.anomType)} />
          </td>
        )}
        {isColShown('name') && (
          <td>
            <input
              className="sig-input"
              value={a.name}
              onChange={(e) => m?.update(a.id, { name: e.target.value })}
              placeholder={t('signatures.namePlaceholder')}
              readOnly={!canEdit}
            />
          </td>
        )}
        {isColShown('safe')  && <td />}
        {isColShown('level') && <td className="sig-td--level" />}
        {isColShown('notes') && (
          <td className="sig-notes-cell">
            <NotesEditor value={a.notes} onChange={(v) => m?.update(a.id, { notes: v })} compact readOnly={!canEdit} />
          </td>
        )}
        {isColShown('created') && <ElapsedCell iso={a.createdAt} className="sig-td--time" />}
        {isColShown('updated') && <ElapsedCell iso={a.updatedAt} className="sig-td--time sig-td--updated" />}
        {!isShareMode && (
          <td className="sig-cell--actions">
            {canEdit && gone ? (
              <button className="icon-btn" onClick={() => m?.keep(a.id)} title={t('signatures.keepSig')}>
                <ArrowCounterClockwiseIcon size={12} weight="bold" />
              </button>
            ) : canEdit && (
              <button className="icon-btn icon-btn--danger" onClick={() => m?.remove(a.id)} title={t('actions.delete')}>
                <XIcon size={12} weight="bold" />
              </button>
            )}
          </td>
        )}
      </tr>
    );
  };

  return (
    <>
    {pendingAction && (
      <ConfirmModal
        message={pendingAction.message}
        onConfirm={() => { pendingAction.fn(); setPendingAction(null); }}
        onCancel={() => setPendingAction(null)}
        confirmLabel={pendingAction.confirmLabel}
        showDontAskAgain={pendingAction.showDontAskAgain}
        onDontAskAgain={pendingAction.onDontAskAgain}
      />
    )}
    <div className="sig-pane" data-tour="signatures">
      {!isShareMode && sigs.length === 0 && (
        <p className="sig-pane__hint">{t('signatures.pasteHint')}</p>
      )}
      {/* Filters and actions share ONE row. This pane is tall and vertical space
          is the scarce resource here, so the two no longer take a line each.
          The filter is placed on the left with CSS `order` rather than by
          moving the markup, which keeps the tab order (actions first) intact. */}
      <div className="sig-pane__controls">
      {canEdit && !isShareMode && (
        <div className="sig-pane__toolbar">
          <button className="sig-toolbar-btn" onClick={addSig} title={t('signatures.addSignature')}>{t('signatures.addSignature')}</button>
          {unnumbered.length > 0 && (
            <button className="sig-toolbar-btn" onClick={() => void numberAll()} data-tooltip={t('signatures.chainNumberAllHint')} data-tour="numberall">
              {t('signatures.chainNumberAll')}
            </button>
          )}
          <label
            className={`sig-overwrite-toggle${overwriteOnPaste ? ' sig-overwrite-toggle--active' : ''}`}
            data-tooltip={t('signatures.overwriteTooltip')}
          >
            <input
              type="checkbox"
              className="map-sidebar__toggle-input"
              checked={overwriteOnPaste}
              onChange={(e) => setOverwriteOnPaste(e.target.checked)}
            />
            <span>{t('signatures.overwriteToggle')}</span>
          </label>
          <Select
            value={String(overwriteDelay)}
            onChange={(v) => setOverwriteDelay(Number(v))}
            ariaLabel={t('signatures.removeDelayLabel')}
            title={t('signatures.removeDelayTooltip')}
            options={OVERWRITE_DELAY_OPTIONS.map((s) => ({
              value: String(s),
              label: s === 0 ? t('signatures.removeDelayInstant') : formatDelay(s),
            }))}
          />
          {selected.size > 0 && (
            <>
              <Select
                value=""
                onChange={(v) => { if (v) setSelectedType(v as SigType); }}
                ariaLabel={t('signatures.setTypeAria')}
                placeholder={t('signatures.setType', { count: selected.size })}
                showCheck={false}
                options={SIG_TYPE_OPTIONS.map((type) => ({
                  value: type,
                  text:  t(`sigType.${type}`),
                  label: <span className={`sig-select--type-${type}`}>{t(`sigType.${type}`)}</span>,
                }))}
              />
            </>
          )}
          {selected.size + selAnoms.size > 0 && (
            <button className="sig-toolbar-btn sig-toolbar-btn--danger" onClick={deleteSelected}>
              {t('signatures.deleteSelected', { count: selected.size + selAnoms.size })}
            </button>
          )}
          {sigs.length + anoms.length > 0 && (
            <button className="sig-toolbar-btn sig-toolbar-btn--danger" onClick={deleteAll}>
              {t('signatures.deleteAll')}
            </button>
          )}
          {/* New layout: this panel's settings, one click away. */}
          {uiLayout === 'new' && (
            <button type="button" className="sig-toolbar-btn sig-toolbar-btn--gear" onClick={() => openSettingsAt('sigBookmarks')}
              data-tooltip={t('settingsUi.sigSettings')} aria-label={t('settingsUi.sigSettings')}>
              <GearIcon size={14} weight="regular" />
            </button>
          )}
        </div>
      )}

      {sigs.length + anoms.length > 0 && (
        <div className="sig-pane__filter" role="group" aria-label={t('signatures.filterLabel')}>
          {SIG_TYPE_FILTER_ORDER.map((type) => (
            <button
              key={type}
              type="button"
              className={`sig-filter-chip sig-filter-chip--${type}${typeFilter.has(type) ? ' sig-filter-chip--active' : ''}`}
              aria-pressed={typeFilter.has(type)}
              onClick={() => toggleTypeFilter(type)}
            >
              {t(`sigType.${type}`)}
            </button>
          )).flatMap((chip, i) => (
            SIG_TYPE_FILTER_ORDER[i] === 'wormhole' && hasDrifterHoles
              ? [chip, (
                <button
                  key="drifter"
                  type="button"
                  className={`sig-filter-chip sig-filter-chip--wormhole${typeFilter.has('drifter') ? ' sig-filter-chip--active' : ''}`}
                  aria-pressed={typeFilter.has('drifter')}
                  data-tooltip={t('signatures.drifterChipHint')}
                  onClick={() => toggleTypeFilter('drifter')}
                >
                  {t('signatures.drifterHoles')}
                </button>
              )]
              : [chip]
          ))}
          {anoms.length > 0 && (
            <button
              type="button"
              className={`sig-filter-chip sig-filter-chip--combat${typeFilter.has('anomaly') ? ' sig-filter-chip--active' : ''}`}
              aria-pressed={typeFilter.has('anomaly')}
              onClick={() => toggleTypeFilter('anomaly')}
            >
              {t('panel.anomalies')}
            </button>
          )}
          {typeFilter.size > 0 && (
            <button type="button" className="sig-filter-clear" onClick={() => setTypeFilter(new Set())}>
              {t('signatures.filterClear')}
            </button>
          )}
          {/* Deliberately "shown of total" while a filter is on: a bare number
              next to active filter chips reads as the system's signature count
              and would understate it. No plural form, so it behaves the same in
              languages that have none. */}
          <span
            className="sig-pane__count"
            title={typeFilter.size > 0 ? t('signatures.countFilteredHint') : t('signatures.countHint')}
          >
            {typeFilter.size > 0
              ? t('signatures.countFiltered', { shown: sortedSigs.length + visibleAnoms.length, total: sigs.length + anoms.length })
              : anoms.length
                ? t('signatures.countWithAnoms', { sigs: sigs.length, anoms: anoms.length })
                : t('signatures.countTotal', { count: sigs.length })}
          </span>
          <div className="sig-col-menu">
            <button
              ref={colBtnRef}
              type="button"
              className={`icon-btn sig-col-menu__btn${hiddenCols.size > 0 ? ' sig-col-menu__btn--active' : ''}`}
              onClick={() => (colMenuOpen ? setColMenuOpen(false) : openColMenu())}
              aria-expanded={colMenuOpen}
              aria-label={t('signatures.columns')}
              data-tooltip={t('signatures.columns')}
            >
              <ColumnsIcon size={14} weight="regular" />
            </button>
            {colMenuOpen && createPortal(
              <div
                ref={colDropRef}
                className="sig-col-menu__pop"
                role="menu"
                style={{
                  position: 'fixed',
                  top: colPos.top,
                  left: Math.max(8, Math.min(colPos.left, window.innerWidth - 180)),
                  right: 'auto',
                  maxHeight: colPos.maxHeight,
                  overflowY: 'auto',
                }}
              >
                <div className="sig-col-menu__title">{t('signatures.columns')}</div>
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
                <div className="sig-col-menu__sep" />
                <label className="sig-col-menu__item">
                  <input
                    type="checkbox"
                    checked={typeIcons}
                    onChange={() => setTypeIcons(!typeIcons)}
                  />
                  <span>{t('signatures.groupIcons')}</span>
                </label>
              </div>,
              document.body,
            )}
          </div>
        </div>
      )}
      </div>

      {sigs.length + anoms.length === 0 ? (
        <div className={`sig-pane__empty${isShareMode ? ' sig-pane__empty--shared' : ''}`}>
          {isShareMode ? t('signatures.emptyShared') : t('signatures.empty')}
        </div>
      ) : rows.length === 0 ? (
        <div className="sig-pane__empty">{t('signatures.noMatchFilter')}</div>
      ) : (
        <div className="sig-table-wrap">
        <table className="sig-table" style={{ minWidth: tableMinWidth }}>
          <colgroup>
            {/* In share mode the checkbox and per-row delete cells are
                gone, so their <col> entries must drop too — otherwise
                table-layout:fixed maps them onto the wrong cells and
                the ID column inherits the 24px checkbox width. */}
            <col className="sig-col--scout" />
            {!isShareMode && <col className="sig-col--check" />}
            <col style={{ width: colWidths.id }} />
            <col style={{ width: colWidths.type }} />
            {isColShown('whtype')  && <col style={{ width: colWidths.whtype }} className="sig-col--whtype" />}
            {isColShown('whstate') && <col style={{ width: colWidths.whstate }} />}
            {isColShown('leadsto') && <col style={{ width: colWidths.leadsto }} />}
            {!isShareMode && <col className="sig-col--bookmark" />}
            {isColShown('name')    && <col style={{ width: colW('name') }} />}
            {isColShown('safe')    && <col style={{ width: colWidths.safe }} />}
            {isColShown('level')   && <col style={{ width: colWidths.level }} />}
            {isColShown('notes')   && <col style={{ width: colW('notes') }} />}
            {isColShown('created') && <col style={{ width: colWidths.created }} />}
            {isColShown('updated') && <col style={{ width: colWidths.updated }} />}
            {!isShareMode && <col className="sig-col--actions" />}
          </colgroup>
          <thead>
            <tr>
              <th className="sig-th sig-th--scout" />
              {!isShareMode && (
                <th>
                  <input
                    type="checkbox"
                    className="sig-checkbox"
                    checked={allChecked}
                    ref={(el) => { if (el) el.indeterminate = someChecked; }}
                    onChange={toggleAll}
                  />
                </th>
              )}
              <th className="sig-th sig-th--sortable" onClick={() => handleSort('sigId')}>
                {t('signatures.colId')}{sortInd('sigId')}
                {resizer('id')}
              </th>
              <th className="sig-th sig-th--sortable" onClick={() => handleSort('sigType')}
                data-tooltip={typeIcons ? t('signatures.colType') : undefined}>
                {/* The word doesn't fit over an icon-wide column. */}
                {!typeIcons && t('signatures.colType')}{sortInd('sigType')}
                {!typeIcons && resizer('type')}
              </th>
              {isColShown('whtype') && (
                <th className="sig-th sig-th--sortable" onClick={() => handleSort('whType')}>
                  {t('signatures.colWh')}{sortInd('whType')}
                  {resizer('whtype')}
                </th>
              )}
              {isColShown('whstate') && (
                <th className="sig-th" title={t('signatures.colWhStateHint')}>
                  {t('signatures.colWhState')}
                  {resizer('whstate')}
                </th>
              )}
              {isColShown('leadsto') && (
                <th className="sig-th sig-th--sortable" onClick={() => handleSort('whLeadsTo')}>
                  {t('signatures.colLeadsTo')}{sortInd('whLeadsTo')}
                  {resizer('leadsto')}
                </th>
              )}
              {/* Bookmark column — no title; the copy button aligns for every row. */}
              {!isShareMode && <th className="sig-th" />}
              {isColShown('name') && (
                <th className="sig-th sig-th--sortable" onClick={() => handleSort('name')}>
                  {t('signatures.colName')}{sortInd('name')}
                  {resizer('name')}
                </th>
              )}
              {isColShown('safe') && (
                <th className="sig-th" title={t('signatures.safeHint')}>
                  {t('signatures.colSafe')}
                  {resizer('safe')}
                </th>
              )}
              {isColShown('level') && (
                <th className="sig-th" title={t('signatures.levelHint')}>
                  {t('signatures.colLevel')}
                  {resizer('level')}
                </th>
              )}
              {isColShown('notes') && (
                <th className="sig-th">
                  {t('signatures.colNotes')}
                  {resizer('notes')}
                </th>
              )}
              {isColShown('created') && (
                <th className="sig-th sig-th--sortable sig-th--time" onClick={() => handleSort('createdAt')}>
                  {t('signatures.colAge')}{sortInd('createdAt')}
                  {resizer('created')}
                </th>
              )}
              {isColShown('updated') && (
                <th className="sig-th sig-th--sortable sig-th--time" onClick={() => handleSort('updatedAt')}>
                  {t('signatures.colUpdated')}{sortInd('updatedAt')}
                  {resizer('updated')}
                </th>
              )}
              {!isShareMode && <th className="sig-cell--actions" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              if (row.kind === 'anom') return anomRow(row.anom);
              const sig = row.sig;
              return (
              <tr
                key={sig.id}
                className={`${selected.has(sig.id) ? 'sig-row--selected' : ''} ${sig.sigType === 'unknown' ? 'sig-row--unknown' : ''} ${whAgeRowClass(sig.sigType, sig.whType, sig.createdAt, tickNow, whTypes)} ${removing.has(sig.id) ? 'sig-row--removing' : ''}`}
                style={removing.has(sig.id) && overwriteDelay > 0 ? { animationDuration: `${overwriteDelay}s` } : undefined}
              >
                <ScoutCell byCharId={sig.createdByCharId} byName={sig.createdByName} />
                {!isShareMode && (
                  <td>
                    <input
                      type="checkbox"
                      className="sig-checkbox"
                      checked={selected.has(sig.id)}
                      onChange={() => toggleSelect(sig.id)}
                    />
                  </td>
                )}
                <td>
                  {isShareMode ? (
                    <span className="sig-text sig-text--id">{sig.sigId}</span>
                  ) : (
                    <input
                      className="sig-input sig-input--id"
                      value={sig.sigId}
                      onChange={(e) => updateSig(sig.id, { sigId: e.target.value.toUpperCase() })}
                      placeholder="ABC-123"
                      maxLength={7}
                      spellCheck={false}
                    />
                  )}
                </td>
                <td>
                  {isShareMode ? (
                    <span className={`sig-text sig-text--type sig-select--type-${sig.sigType}`}
                      data-tooltip={typeIcons ? rowTypeLabel(sig, sig.sigType) : undefined}>
                      {typeIcons ? <SigTypeIcon type={sig.sigType} /> : rowTypeLabel(sig, sig.sigType)}
                    </span>
                  ) : (
                    <Select
                      className={`sig-type-select${typeIcons ? ' sig-type-select--icons' : ''}`}
                      title={typeIcons ? rowTypeLabel(sig, sig.sigType) : undefined}
                      value={sig.sigType}
                      onChange={(v) => {
                        const sigType = v as SigType;
                        // Flagging a row as a ghost site by hand: seed the tier
                        // from the space we're in, which is what decides it. A
                        // name that already carries a tier (a pasted scan) is
                        // left to derive from the name instead.
                        const seed = sigType === 'ghost' && !sig.ghostType && !ghostTier('ghost', sig.name)
                          ? defaultGhostTier(systemClass)
                          : '';
                        updateSig(sig.id, { sigType, ...(seed ? { ghostType: seed } : {}) });
                      }}
                      options={SIG_TYPE_OPTIONS.map((st) => ({
                        value: st,
                        text:  rowTypeLabel(sig, st),
                        // Reuse the existing per-type colour classes so the value
                        // stays tinted by type in the trigger and the list. The
                        // list always shows icon + word; the trigger shows only
                        // the word, or only the icon in icon mode (CSS).
                        label: (
                          <span className={`sig-type-opt sig-select--type-${st}`}>
                            <SigTypeIcon type={st} />
                            <span className="sig-type-opt__text">{rowTypeLabel(sig, st)}</span>
                          </span>
                        ),
                      }))}
                    />
                  )}
                </td>
                {/* The specific type within the row's group: a wormhole's
                    code, a ghost site's tier. Groups with no meaningful
                    sub-type leave it blank. */}
                {isColShown('whtype') && (
                  <td className="sig-td--wh">
                    {sig.sigType === 'wormhole' && (
                      isShareMode
                        ? <span className="sig-text">{sig.whType || ''}</span>
                        : <WormholeTypePicker
                            value={sig.whType}
                            statics={systemStatics}
                            leadsToClass={leadsToClass(sig.whLeadsTo)}
                            onChange={(whType) => {
                              const whLeadsTo = leadsToForTypeChange(sig.whType, whType, sig.whLeadsTo, whTypes);
                              updateSig(sig.id, { whType, ...(whLeadsTo !== undefined ? { whLeadsTo } : {}) });
                            }}
                          />
                    )}
                    {sig.sigType === 'ghost' && (
                      <GhostTypeCell
                        sig={sig}
                        isShareMode={isShareMode}
                        onChange={(ghostType) => updateSig(sig.id, { ghostType })}
                      />
                    )}
                  </td>
                )}
                {isColShown('whstate') && (
                  <td className="sig-td--whstate">
                    <WhStateCell
                      sig={sig}
                      conn={connectionForSig(sig.id, mapConnections)}
                      whTypes={whTypes}
                      isShareMode={isShareMode}
                      onChange={(patch) => setWhState(sig, patch)}
                    />
                  </td>
                )}
                {isColShown('leadsto') && (
                  <td className="sig-td--wh">
                    {sig.sigType === 'wormhole' && (
                      isShareMode
                        ? <span className="sig-text">{sig.whLeadsTo || ''}</span>
                        : <LeadsToDropdown
                            value={sig.whLeadsTo}
                            connectedSystems={connectedSystems}
                            onChange={(leadsTo) => {
                              // A type that can't lead there was a wrong pick: clear it.
                              const clash = typeClashesWithLeadsTo(sig.whType, leadsTo, leadsToClass(leadsTo), whTypes);
                              updateSig(sig.id, { whLeadsTo: leadsTo, ...(clash ? { whType: '' } : {}) });
                            }}
                          />
                    )}
                  </td>
                )}
                {/* Dedicated bookmark column so the button aligns for every sig
                    type: wormholes use the WH format, all other sigs the site
                    format. */}
                {!isShareMode && (() => {
                  // L+1 on: a wormhole row shows its chain number, or +1 to
                  // reserve one before anyone jumps it.
                  const chain = sig.sigType === 'wormhole' ? chainStateOf(sig) : { kind: 'none' as const };
                  if (sig.sigType === 'wormhole' && chainNumbering && chainReask && awaitingNumber && canEdit) {
                    return (
                      <td className="sig-td--bookmark">
                        <button
                          className="icon-btn sig-chain-btn sig-chain-btn--reserve"
                          onClick={chainReask}
                          data-tooltip={t('signatures.chainWhichHole')}
                        >?</button>
                      </td>
                    );
                  }
                  if (chain.kind === 'reserve' && canEdit && !isDraft(sig.id)) {
                    return (
                      <td className="sig-td--bookmark">
                        <button
                          className="icon-btn sig-chain-btn sig-chain-btn--reserve"
                          onClick={() => void reserveAndCopy(sig)}
                          data-tooltip={t('signatures.chainReserve')}
                        >+1</button>
                      </td>
                    );
                  }
                  if (chain.kind === 'number') {
                    // Reserved: the hole's own number. Else the system's it leads to.
                    const clearable = canEdit && (chain.reserved || !!chainDestOf(sig)?.chainLabel);
                    if (clearable && chainEdit?.id === sig.id) {
                      return (
                        <td className="sig-td--bookmark">
                          <input
                            className="sig-chain-input"
                            value={chainEdit.value}
                            inputMode="decimal"
                            maxLength={40}
                            autoFocus
                            onFocus={(e) => e.currentTarget.select()}
                            onChange={(e) => setChainEdit({ id: sig.id, value: e.target.value.replace(/[^0-9.]/g, '') })}
                            onKeyDown={(e) => {
                              // Both leave the box; leaving it saves, unless Esc.
                              if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
                              else if (e.key === 'Escape') {
                                e.preventDefault(); e.stopPropagation();
                                e.currentTarget.dataset.cancel = '1';
                                e.currentTarget.blur();
                              }
                            }}
                            onBlur={(e) => {
                              if (e.currentTarget.dataset.cancel) setChainEdit(null);
                              else if (chain.reserved) void saveChainEdit(sig, e.currentTarget.value);
                              else { setChainEdit(null); void saveDestNumber(sig, e.currentTarget.value); }
                            }}
                            aria-label={t('signatures.chainEditLabel')}
                          />
                        </td>
                      );
                    }
                    return (
                      <td className="sig-td--bookmark">
                        <button
                          className="icon-btn sig-chain-btn"
                          // The second click of a double-click doesn't copy again.
                          onClick={(e) => { if (e.detail < 2) copyBookmark(sig); }}
                          onDoubleClick={clearable ? () => setChainEdit({ id: sig.id, value: chain.label }) : undefined}
                          onContextMenu={clearable ? (e) => { e.preventDefault(); void (chain.reserved ? clearReserved(sig) : clearDestNumber(sig)); } : undefined}
                          data-tooltip={t(!clearable ? 'signatures.chainNumbered' : chain.reserved ? 'signatures.chainReservedClear' : 'signatures.chainSystemClear', { label: chain.label })}
                        >{chain.label}</button>
                      </td>
                    );
                  }
                  return (
                    <td className="sig-td--bookmark">
                      <button
                        className="icon-btn"
                        onClick={() => (sig.sigType === 'wormhole' ? copyBookmark(sig) : copySiteBookmark(sig))}
                        title={t('signatures.copyBookmark')}
                      ><CopyIcon size={20} weight="bold" /></button>
                    </td>
                  );
                })()}
                {isColShown('name') && (
                  <td>
                    {isShareMode ? (
                      <span className="sig-text">{sig.name}</span>
                    ) : (
                      <input
                        className="sig-input"
                        value={sig.name}
                        onChange={(e) => updateSig(sig.id, { name: e.target.value })}
                        placeholder={t('signatures.namePlaceholder')}
                      />
                    )}
                  </td>
                )}
                {isColShown('safe') && <SafeCell sig={sig} />}
                {isColShown('level') && (
                  <LevelCell
                    sig={sig}
                    systemClass={systemClass}
                    readOnly={!canEdit || isShareMode}
                    onChange={(scanLevel) => updateSig(sig.id, { scanLevel })}
                  />
                )}
                {isColShown('notes') && (
                  <td className="sig-notes-cell">
                    <NotesEditor
                      value={sig.notes}
                      onChange={(v) => updateSig(sig.id, { notes: v })}
                      compact
                      readOnly={!canEdit || isShareMode}
                    />
                  </td>
                )}
                {isColShown('created') && (
                  <ElapsedCell
                    iso={sig.createdAt}
                    className={`sig-td--time${
                      isSigStale(sig.sigType, sig.whType, sig.createdAt, tickNow)
                        ? ' sig-td--age-stale'
                        : ''
                    }`}
                  />
                )}
                {isColShown('updated') && (
                  <ElapsedCell iso={sig.updatedAt} className="sig-td--time sig-td--updated" />
                )}
                {!isShareMode && (
                  <td className="sig-cell--actions">
                    {canEdit && removing.has(sig.id) ? (
                      // Marked for removal by an overwrite paste: keep this one.
                      <button
                        className="icon-btn"
                        onClick={() => clearRemoval(sig.id)}
                        title={t('signatures.keepSig')}
                      ><ArrowCounterClockwiseIcon size={12} weight="bold" /></button>
                    ) : canEdit && (
                      <button
                        className="icon-btn icon-btn--danger"
                        onClick={() => deleteSig(sig.id)}
                        title={t('actions.delete')}
                      ><XIcon size={12} weight="bold" /></button>
                    )}
                  </td>
                )}
              </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      )}
    </div>
    </>
  );
}
