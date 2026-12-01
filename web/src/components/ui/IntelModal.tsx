import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { XIcon, ArrowSquareOutIcon } from '../../icons';
import { api } from '../../api/client';
import { abbreviateValue } from '../../i18n/format';
import { useIntelStore } from '../../store/intelStore';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import styles from './IntelModal.module.css';

const EVE_IMG = 'https://images.evetech.net';
const ZKB = 'https://zkillboard.com';

type Zone = 'eu' | 'us' | 'au';
interface Named { id: number; name: string | null }
interface Pilot {
  characterId: number | null; characterName: string | null;
  corporationId: number | null; corporationName: string | null;
  allianceId: number | null; allianceName: string | null;
}
export interface SystemIntel {
  analysed: number;
  npcPct: number;
  soloPct: number;
  profile: 'pvp' | 'pve' | 'none';
  hours: number[];
  hoursKills: number;
  hoursDays: number;
  zone: { zone: Zone; counts: Record<Zone, number> } | null;
  residents: Array<{ corporation: Named; alliance: Named | null; structuresLost: number; shipsLost: number; kills: number; days: number }>;
  fleet: Array<{ typeId: number; name: string | null; group: string | null; pilots: number }>;
  top: { characters: Array<Named & { kills: number }>; corporations: Array<Named & { kills: number }>; alliances: Array<Named & { kills: number }> };
  kills: Array<{
    killmailId: number; time: string; shipTypeId: number; shipName: string | null;
    victim: Pilot; finalBlow: Pilot | null; attackers: number;
    value: number; solo: boolean; npc: boolean;
  }>;
}

type Tab = 'analysis' | 'kills' | 'top';

/**
 * Intel on one system, read from its newest killmails: who lives there, what
 * they fly, when it's busy and who does the killing. The server builds it on
 * first open and keeps it for an hour.
 */
export function IntelModal() {
  const target = useIntelStore((s) => s.target);
  const close = useIntelStore((s) => s.close);
  if (!target) return null;
  return <Intel key={target.eveSystemId} eveSystemId={target.eveSystemId} name={target.name} onClose={close} />;
}

function Intel({ eveSystemId, name, onClose }: { eveSystemId: number; name: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('analysis');
  const [state, setState] = useState<{ data: SystemIntel | null; failed: boolean }>({ data: null, failed: false });
  useEscapeClose(onClose);

  useEffect(() => {
    let live = true;
    api<SystemIntel>(`/api/killboard/${eveSystemId}/intel`)
      .then((data) => { if (live) setState({ data, failed: false }); })
      .catch(() => { if (live) setState({ data: null, failed: true }); });
    return () => { live = false; };
  }, [eveSystemId]);

  const { data, failed } = state;
  const title = t('intel.title', { system: name });

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${styles.modal}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal__header">
          <h2 className="modal__title">{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('actions.close')}>
            <XIcon size={14} weight="bold" />
          </button>
        </div>
        <div className="settings-modal__tabs" role="tablist">
          {(['analysis', 'kills', 'top'] as Tab[]).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              className={`settings-modal__tab${tab === k ? ' settings-modal__tab--active' : ''}`}
              onClick={() => setTab(k)}
            >
              {k === 'analysis' ? t('intel.tabAnalysis') : k === 'kills' ? t('intel.tabKills', { n: data?.kills.length ?? 0 }) : t('intel.tabTop')}
            </button>
          ))}
        </div>
        <div className={`modal__body ${styles.body}`}>
          {!data && !failed && <div className="sig-pane__empty">{t('intel.loading')}</div>}
          {failed && <div className="sig-pane__empty">{t('intel.failed')}</div>}
          {data && data.analysed === 0 && data.hoursKills === 0 && <div className="sig-pane__empty">{t('intel.noKills')}</div>}
          {data && (data.analysed > 0 || data.hoursKills > 0) && (
            tab === 'analysis' ? <Analysis d={data} />
              : tab === 'kills' ? <Kills d={data} />
                : <Top d={data} />
          )}
        </div>
        <div className={styles.footer}>
          {data && data.analysed > 0 && <span className={styles.basis}>{t('intel.basis', { n: data.analysed })}</span>}
          <a className="btn btn--ghost" href={`${ZKB}/system/${eveSystemId}/`} target="_blank" rel="noreferrer">
            <ArrowSquareOutIcon size={14} weight="regular" /> {t('intel.zkill')}
          </a>
        </div>
      </div>
    </div>
  );
}

function Analysis({ d }: { d: SystemIntel }) {
  const { t } = useTranslation();
  const max = Math.max(1, ...d.hours);
  const zoneName = (z: Zone) => t(`intel.zone_${z}`);
  return (
    <div className={styles.analysis}>
      <div className={styles.col}>
        {d.analysed > 0 && (
          <section>
            <h3 className={styles.h}>{t('intel.profileTitle')}</h3>
            <div className={styles.badgeLine}>
              <span className={`${styles.badge} ${d.profile === 'pve' ? styles.badgePve : styles.badgePvp}`}>
                {d.profile === 'pve' ? t('intel.profilePve') : t('intel.profilePvp')}
              </span>
              <span>{t('intel.profileLine', { npc: d.npcPct, solo: d.soloPct, n: d.analysed })}</span>
            </div>
          </section>
        )}
        <section>
          <h3 className={styles.h}>{t('intel.zoneTitle')}</h3>
          {d.zone ? (
            <div className={styles.badgeLine}>
              <span className={`${styles.badge} ${styles.badgeZone}`}>{zoneName(d.zone.zone)}</span>
              <span>{t('intel.zoneLine', { eu: d.zone.counts.eu, au: d.zone.counts.au, us: d.zone.counts.us })}</span>
            </div>
          ) : <div className={styles.muted}>{t('intel.zoneNone')}</div>}
        </section>
        {d.hoursKills > 0 && (
          <section>
            <h3 className={styles.h}>{t('intel.hoursTitle')}</h3>
            <div className={styles.muted}>
              {d.hoursDays > 0 ? t('intel.hoursNote', { n: d.hoursKills, days: d.hoursDays }) : t('intel.hoursNoteKills', { n: d.hoursKills })}
            </div>
            <div className={styles.chart} role="img" aria-label={t('intel.hoursTitle')}>
              {d.hours.map((n, h) => (
                <div key={h} className={styles.barCol} title={`${String(h).padStart(2, '0')}:00 - ${n}`}>
                  <span className={styles.bar} style={{ height: `${(n / max) * 100}%` }} />
                  <span className={styles.barLabel}>{String(h).padStart(2, '0')}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
      <div className={styles.col}>
        {d.analysed > 0 && (
          <section>
            <h3 className={styles.h} title={t('intel.residentsHelp')}>{t('intel.residentsTitle')}</h3>
            {d.residents.length === 0 ? <div className={styles.muted}>{t('intel.residentsNone')}</div> : (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>{t('intel.colCorp')}</th>
                    <th className={styles.num}>{t('intel.colStructures')}</th>
                    <th className={styles.num}>{t('intel.colShips')}</th>
                    <th className={styles.num}>{t('intel.colKills')}</th>
                    <th className={styles.num}>{t('intel.colDays')}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.residents.map((r) => (
                    <tr key={r.corporation.id}>
                      <td>
                        <a href={`${ZKB}/corporation/${r.corporation.id}/`} target="_blank" rel="noreferrer">{r.corporation.name ?? r.corporation.id}</a>
                        {r.alliance && <div className={styles.sub}>{r.alliance.name ?? r.alliance.id}</div>}
                      </td>
                      <td className={styles.num}>{r.structuresLost}</td>
                      <td className={styles.num}>{r.shipsLost}</td>
                      <td className={styles.num}>{r.kills}</td>
                      <td className={styles.num}>{r.days}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        )}
        {d.residents.length > 0 && (
          <section>
            <h3 className={styles.h}>{t('intel.fleetTitle')}</h3>
            {d.fleet.length === 0 ? <div className={styles.muted}>{t('intel.fleetNone')}</div> : (
              <table className={styles.table}>
                <thead>
                  <tr><th>{t('intel.colHull')}</th><th>{t('intel.colGroup')}</th><th className={styles.num}>{t('intel.colPilots')}</th></tr>
                </thead>
                <tbody>
                  {d.fleet.map((f) => (
                    <tr key={f.typeId}>
                      <td>
                        <span className={styles.ship}>
                          <img src={`${EVE_IMG}/types/${f.typeId}/icon?size=32`} alt="" loading="lazy" />
                          {f.name ?? f.typeId}
                        </span>
                      </td>
                      <td>{f.group ?? ''}</td>
                      <td className={styles.num}>{f.pilots}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

function who(p: Pilot | null): { main: string; sub: string } {
  if (!p) return { main: '', sub: '' };
  const corp = p.corporationName ?? '';
  const alli = p.allianceName ?? '';
  return p.characterName
    ? { main: p.characterName, sub: [corp, alli].filter(Boolean).join(' / ') }
    : { main: corp, sub: alli };
}

function Kills({ d }: { d: SystemIntel }) {
  const { t } = useTranslation();
  if (d.kills.length === 0) return <div className="sig-pane__empty">{t('intel.noKills')}</div>;
  return (
    <table className={`${styles.table} ${styles.kills}`}>
      <thead>
        <tr>
          <th>{t('intel.colDate')}</th>
          <th>{t('intel.colShip')}</th>
          <th>{t('intel.colVictim')}</th>
          <th className={styles.num}>{t('intel.colAttackers')}</th>
          <th>{t('intel.colFinalBlow')}</th>
          <th className={styles.num}>{t('intel.colValue')}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {d.kills.map((k) => {
          const v = who(k.victim);
          const f = who(k.finalBlow);
          return (
            <tr key={k.killmailId}>
              <td className={styles.date}>{k.time.slice(0, 10)}<br />{k.time.slice(11, 16)}</td>
              <td>
                <span className={styles.ship}>
                  <img src={`${EVE_IMG}/types/${k.shipTypeId}/icon?size=32`} alt="" loading="lazy" />
                  {k.shipName ?? k.shipTypeId}
                </span>
              </td>
              <td>{v.main}{v.sub && <div className={styles.sub}>{v.sub}</div>}</td>
              <td className={styles.num}>{k.attackers}</td>
              <td>{f.main}{f.sub && <div className={styles.sub}>{f.sub}</div>}</td>
              <td className={styles.num}>{abbreviateValue(k.value)}</td>
              <td className={styles.tags}>
                {k.solo && <span className={`${styles.tag} ${styles.tagSolo}`}>{t('intel.tagSolo')}</span>}
                {k.npc && <span className={`${styles.tag} ${styles.tagNpc}`}>{t('intel.tagNpc')}</span>}
                <a href={`${ZKB}/kill/${k.killmailId}/`} target="_blank" rel="noreferrer" title={t('intel.viewKill')} aria-label={t('intel.viewKill')}>
                  <ArrowSquareOutIcon size={14} weight="regular" />
                </a>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Top({ d }: { d: SystemIntel }) {
  const { t } = useTranslation();
  const lists: Array<[string, Array<Named & { kills: number }>, string]> = [
    [t('intel.topCharacters'), d.top.characters, 'character'],
    [t('intel.topCorporations'), d.top.corporations, 'corporation'],
    [t('intel.topAlliances'), d.top.alliances, 'alliance'],
  ];
  return (
    <div className={styles.top}>
      {lists.map(([title, rows, kind]) => (
        <section key={kind}>
          <h3 className={styles.h}>{title}</h3>
          {rows.length === 0 ? <div className={styles.muted}>{t('intel.topNone')}</div> : (
            <table className={styles.table}>
              <thead><tr><th>#</th><th>{t('intel.colName')}</th><th className={styles.num}>{t('intel.colKills')}</th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id}>
                    <td>{i + 1}</td>
                    <td><a href={`${ZKB}/${kind}/${r.id}/`} target="_blank" rel="noreferrer">{r.name ?? r.id}</a></td>
                    <td className={styles.num}>{r.kills}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}
    </div>
  );
}
