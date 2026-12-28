import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Select } from './Select';
import { RollFitPaste } from './RollFitPaste';
import { XIcon } from '../../icons';
import { ROLLER_PRESETS, type RollerShip } from '../../utils/rolling';
import {
  suggestNext, totalBounds, shipSides, readyAt, addPass, addObs, stepBack, clearShips, VARIANCE,
  type SharedRollPlan, type RollShip, type HoleState,
} from '../../utils/rollPlanner';
import { serverNow } from '../../utils/serverClock';

// The shared roll plan under the rolling calculator (utils/rollPlanner.ts):
// the fleet rolling the hole, the pass the planner suggests next, buttons for
// what the hole shows after each pass, and the passes flown so far. It lives
// on the connection, so everyone rolling sees the same plan, live.

const SHORT: Record<string, string> = { Battleship: 'BS', 'Battleship + Higgs': 'BS+H', HIC: 'HIC' };
const shortName = (name: string) => SHORT[name] ?? (name.length > 10 ? `${name.slice(0, 9)}.` : name);

let seq = 0;
const newId = () => `${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function nextName(base: string, ships: RollShip[]): string {
  let n = 1;
  while (ships.some((s) => s.name === `${base} ${n}`)) n++;
  return `${base} ${n}`;
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const STATES: HoleState[] = ['fresh', 'reduced', 'crit', 'closed'];

interface Props {
  plan: SharedRollPlan;
  totalMass: number;
  maxJumpMass: number;
  massUsed: number;
  roller: RollerShip;
  canEdit: boolean;
  /** Save the plan, moving the connection's mass used by kgDelta. */
  commit: (plan: SharedRollPlan, kgDelta: number) => void;
  massShort: (kg: number) => string;
}

export function RollPlanPanel({ plan, totalMass, maxJumpMass, massUsed, roller, canEdit, commit, massShort }: Props) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => serverNow());
  const [pasting, setPasting] = useState(false);

  const sides = shipSides(plan);
  const waiting = plan.ships.some((s) => readyAt(plan, s.id) > now);
  // Tick once a second while a polarization clock is running. Clocks run on
  // the server's time, so every pilot sees the same countdown.
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => setNow(serverNow()), 1000);
    return () => clearInterval(id);
  }, [waiting]);
  // A pass just flown (here or by another pilot) starts a clock: wake up.
  const lastPassAt = plan.passes[plan.passes.length - 1]?.at;
  useEffect(() => {
    if (!lastPassAt) return;
    const id = setTimeout(() => setNow(serverNow()), 0);
    return () => clearTimeout(id);
  }, [lastPassAt]);

  const bounds = totalBounds(totalMass, plan.obs);
  const next = suggestNext(plan, { totalMass, maxJumpMass, used: massUsed, now });
  const seenNow = plan.obs.filter((o) => o.used === massUsed).pop()?.state;
  const shipName = (id: string) => plan.ships.find((s) => s.id === id)?.name ?? '?';

  const shipChoices = [
    ...ROLLER_PRESETS.map((p) => ({ value: `preset:${p.name}`, label: `${p.name} (${massShort(p.coldKg)}/${massShort(p.hotKg)})` })),
    { value: 'roller', label: t('rollPlan.myRoller', { name: roller.name, cold: massShort(roller.coldKg), hot: massShort(roller.hotKg) }) },
    { value: 'fit', label: t('rollPlan.pasteFit') },
  ];
  const addFitted = (name: string, coldKg: number, hotKg: number) => {
    if (plan.ships.length >= 12) return;
    const ship: RollShip = { id: newId(), name: nextName(shortName(name), plan.ships), coldKg, hotKg };
    commit({ ...plan, ships: [...plan.ships, ship] }, 0);
    setPasting(false);
  };
  const addShip = (choice: string) => {
    if (choice === 'fit') { setPasting(true); return; }
    const base: RollerShip | undefined = choice === 'roller'
      ? roller
      : ROLLER_PRESETS.find((p) => `preset:${p.name}` === choice);
    if (!base || plan.ships.length >= 12) return;
    const ship: RollShip = { id: newId(), name: nextName(shortName(base.name), plan.ships), coldKg: base.coldKg, hotKg: base.hotKg };
    commit({ ...plan, ships: [...plan.ships, ship] }, 0);
  };
  // A ship with passes flown stays: they are part of the mass through.
  const removeShip = (id: string) =>
    commit({ ...plan, ships: plan.ships.filter((s) => s.id !== id) }, 0);
  const toggleFinisher = (id: string) =>
    commit({ ...plan, ships: plan.ships.map((s) => (s.id === id ? { ...s, expendable: !s.expendable } : s)) }, 0);

  const fly = (ship: RollShip, hot: boolean) => {
    const out = (sides.get(ship.id) ?? 'home') === 'home';
    const kg = hot ? ship.hotKg : ship.coldKg;
    commit(addPass(plan, { id: newId(), shipId: ship.id, hot, out, kg, at: new Date(serverNow()).toISOString(), usedAfter: massUsed + kg }), kg);
  };
  const see = (state: HoleState) => commit(addObs(plan, massUsed, state, new Date(serverNow()).toISOString()), 0);
  const back = () => {
    const r = stepBack(plan);
    commit(r.plan, -r.kgOff);
  };
  // The ships go; the passes and states stay, so they can still be taken back
  // (with Back a step here or Undo pass in the calculator).
  const clear = () => commit(clearShips(plan), 0);

  const busy = plan.ships.length > 0 || plan.passes.length > 0;
  // Only say the range came from the hole once a state has actually moved it.
  const narrowed = !bounds.conflict
    && (bounds.lo > totalMass * (1 - VARIANCE) + 1 || bounds.hi < totalMass * (1 + VARIANCE) - 1);
  const heat = (hot: boolean) => (hot ? t('connPanel.hot') : t('connPanel.cold'));

  return (
    <div className="mass-tracker roll-plan">
      <div className="mass-tracker__header">
        <span className="mass-tracker__label">
          {t('rollPlan.title')}{plan.passes.length ? ` (${plan.passes.length})` : ''}
        </span>
      </div>

      <div className="roll-plan__hint">{t('rollPlan.shared')}</div>

      <div className="roll-plan__ships">
        {plan.ships.map((s) => {
          const side = sides.get(s.id) ?? 'home';
          const wait = readyAt(plan, s.id) - now;
          const flown = plan.passes.some((p) => p.shipId === s.id);
          const flyTip = (hot: boolean) => t(side === 'home' ? 'rollPlan.flyOut' : 'rollPlan.flyBack',
            { ship: s.name, heat: heat(hot), mass: massShort(hot ? s.hotKg : s.coldKg) });
          return (
            <span key={s.id} className={`roll-plan__ship${s.expendable ? ' roll-plan__ship--finisher' : ''}`}>
              <span className={`roll-side__dot roll-side__dot--${side}`}
                data-tooltip={side === 'home' ? t('rollPlan.atHome') : t('rollPlan.atFar')} />
              {s.name} <span className="roll-plan__muted">{massShort(s.coldKg)}/{massShort(s.hotKg)}</span>
              {wait > 0 && (
                <span className="roll-plan__wait" data-tooltip={t('rollPlan.polarized')}>{mmss(wait)}</span>
              )}
              {canEdit && (
                <>
                  <button type="button" className="roll-plan__heat roll-plan__heat--cold"
                    disabled={s.coldKg > maxJumpMass} data-tooltip={flyTip(false)}
                    onClick={() => fly(s, false)}>{heat(false)}</button>
                  <button type="button" className="roll-plan__heat roll-plan__heat--hot"
                    disabled={s.hotKg > maxJumpMass} data-tooltip={flyTip(true)}
                    onClick={() => fly(s, true)}>{heat(true)}</button>
                  <button type="button" className={`roll-plan__fin${s.expendable ? ' roll-plan__fin--on' : ''}`}
                    aria-pressed={!!s.expendable}
                    data-tooltip={t('rollPlan.finisherTip')}
                    onClick={() => toggleFinisher(s.id)}>{t('rollPlan.finisher')}</button>
                  {!flown && (
                    <button type="button" className="roll-plan__x" aria-label={t('rollPlan.removeShip', { name: s.name })}
                      onClick={() => removeShip(s.id)}><XIcon size={10} /></button>
                  )}
                </>
              )}
            </span>
          );
        })}
        {canEdit && (
          <Select value="" placeholder={t('rollPlan.addShip')} options={shipChoices} onChange={addShip}
            ariaLabel={t('rollPlan.addShip')} showCheck={false} />
        )}
      </div>
      {canEdit && pasting && (
        <RollFitPaste massShort={massShort} onAdd={addFitted} onClose={() => setPasting(false)} />
      )}

      <div className="roll-plan__range">
        {narrowed
          ? t('rollPlan.rangeNarrowed', { lo: massShort(bounds.lo), hi: massShort(bounds.hi) })
          : t('rollPlan.range', { lo: massShort(bounds.lo), hi: massShort(bounds.hi) })}
      </div>
      {bounds.conflict && <div className="roll-guidance roll-guidance--warn">{t('rollPlan.conflict')}</div>}

      {/* The planner's next pass. */}
      {next.kind === 'pass' && (() => {
        const ship = plan.ships.find((s) => s.id === next.shipId);
        if (!ship) return null;
        const wait = next.readyAt - now;
        return (
          <div className={`roll-guidance roll-guidance--${next.finisher ? 'warn' : 'ok'} roll-plan__next`}>
            <div>
              <strong>{t('rollPlan.next')}</strong>{' '}
              {t(next.out ? 'rollPlan.nextOut' : 'rollPlan.nextBack', { ship: ship.name, heat: heat(next.hot), mass: massShort(next.kg) })}
            </div>
            <div className="roll-plan__muted">
              {next.finisher
                ? t('rollPlan.finisherGo')
                : next.closeChance >= 1
                  ? t('rollPlan.willClose')
                  : next.closeChance > 0
                    ? t('rollPlan.mayClose', { pct: Math.max(1, Math.round(next.closeChance * 100)) })
                    : t('rollPlan.cantClose')}
              {wait > 0 && <> {t('rollPlan.waitFor', { time: mmss(wait) })}</>}
            </div>
            {canEdit && (
              <button type="button" className="sys-btn" onClick={() => fly(ship, next.hot)}>
                {t('rollPlan.flown')}
              </button>
            )}
          </div>
        );
      })()}
      {next.kind === 'noShips' && <div className="roll-guidance">{t('rollPlan.noShips')}</div>}
      {next.kind === 'stop' && <div className="roll-guidance roll-guidance--warn">{t('rollPlan.stop')}</div>}
      {next.kind === 'check' && <div className="roll-guidance roll-guidance--warn">{t('rollPlan.check')}</div>}
      {next.kind === 'closed' && (
        next.stranded.length
          ? <div className="roll-guidance roll-guidance--danger">{t('rollPlan.closedStranded', { ships: next.stranded.map(shipName).join(', ') })}</div>
          : <div className="roll-guidance roll-guidance--ok">{t('rollPlan.closedHome')}</div>
      )}

      {/* What the hole shows now: each state narrows its real total. */}
      {canEdit && plan.ships.length > 0 && massUsed > 0 && next.kind !== 'closed' && (
        <div className="roll-plan__states">
          <span>{t('rollPlan.shows')}</span>
          {STATES.map((st) => (
            <button key={st} type="button"
              className={`roll-plan__state roll-plan__state--${st}${seenNow === st ? ' roll-plan__state--on' : ''}`}
              aria-pressed={seenNow === st}
              data-tooltip={t(`rollPlan.stateTip.${st}`)}
              onClick={() => see(st)}>
              {t(`rollPlan.state.${st}`)}
            </button>
          ))}
        </div>
      )}

      {plan.passes.length > 0 && (
        <ol className="roll-plan__lines">
          {plan.passes.map((p, i) => {
            const seen = plan.obs.filter((o) => o.used === p.usedAfter).pop()?.state;
            return (
              <li key={p.id} className="roll-plan__line">
                <span className="roll-plan__n">{i + 1}</span>
                {p.other && p.roller ? (
                  <>
                    <span className="roll-plan__shipname">{p.other}</span>
                    <span className={`roll-plan__heat roll-plan__heat--${p.hot ? 'hot' : 'cold'}`}>
                      {heat(p.hot)} {massShort(p.kg)}
                    </span>
                    <span className="roll-plan__dir">{p.out ? t('rollPlan.out') : t('rollPlan.back')}</span>
                  </>
                ) : p.other ? (
                  <>
                    <span className="roll-plan__shipname">{t('rollPlan.otherShip', { ship: p.other })}</span>
                    <span className="roll-plan__muted">+{massShort(p.kg)}</span>
                  </>
                ) : (
                  <>
                    <span className="roll-plan__shipname">{shipName(p.shipId)}</span>
                    <span className={`roll-plan__heat roll-plan__heat--${p.hot ? 'hot' : 'cold'}`}>
                      {heat(p.hot)} {massShort(p.kg)}
                    </span>
                    <span className="roll-plan__dir">{p.out ? t('rollPlan.out') : t('rollPlan.back')}</span>
                  </>
                )}
                <span className="roll-plan__muted">{massShort(p.usedAfter)}</span>
                {seen && <span className={`roll-plan__seen roll-plan__state--${seen}`}>{t(`rollPlan.state.${seen}`)}</span>}
              </li>
            );
          })}
        </ol>
      )}

      {canEdit && busy && (
        <div className="roll-actions">
          <button type="button" className="sys-btn" disabled={!plan.passes.length && !plan.obs.length} onClick={back}>
            {t('rollPlan.stepBack')}
          </button>
          <button type="button" className="sys-btn mass-tracker__reset" disabled={!plan.ships.length}
            data-tooltip={t('rollPlan.clearTip')} onClick={clear}>
            {t('rollPlan.clear')}
          </button>
        </div>
      )}
    </div>
  );
}
