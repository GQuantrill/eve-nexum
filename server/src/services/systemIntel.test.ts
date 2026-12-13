import { describe, it, expect } from 'vitest';
import { analyseKills, busiestZone, hoursFromKills, isNpcCorp, type IntelKill } from './systemIntel.js';

const RES = 98_000_001;   // lives here
const ROAM = 98_000_002;  // passes through once
const NPC = 1_000_125;    // a rat corp

let id = 1;
function kill(day: string, victim: Partial<IntelKill['victim']>, attackers: IntelKill['attackers'], zkb: Partial<IntelKill['zkb']> = {}): IntelKill {
  return {
    killmail_id: id++,
    killmail_time: `${day}T12:00:00Z`,
    victim: { ship_type_id: 587, ...victim },
    attackers,
    zkb: { totalValue: 1, solo: false, npc: false, ...zkb },
  };
}

describe('analyseKills', () => {
  it('finds residents by days seen and structure losses, not one-off roams', () => {
    const kills = [
      kill('2026-11-01', { character_id: 1, corporation_id: RES }, [{ character_id: 9, corporation_id: ROAM, ship_type_id: 11, final_blow: true }]),
      kill('2026-11-01', { character_id: 2, corporation_id: RES }, [{ character_id: 9, corporation_id: ROAM, ship_type_id: 11, final_blow: true }]),
      kill('2026-11-05', { character_id: 8, corporation_id: 98_000_003 }, [{ character_id: 1, corporation_id: RES, ship_type_id: 22, final_blow: true }]),
      // A structure: no pilot on the mail.
      kill('2026-11-06', { corporation_id: 98_000_004, ship_type_id: 35832 }, [{ character_id: 3, corporation_id: RES, ship_type_id: 22, final_blow: true }]),
    ];
    const a = analyseKills(kills);
    expect(a.residents.map((r) => r.corporationId)).toEqual([RES, 98_000_004]);
    expect(a.residents[0]).toMatchObject({ shipsLost: 2, kills: 2, structuresLost: 0, days: 3 });
    expect(a.residents[1]).toMatchObject({ structuresLost: 1, shipsLost: 0 });
    // The roaming corp scored twice but on one day only.
    expect(a.residents.some((r) => r.corporationId === ROAM)).toBe(false);
  });

  it('counts resident hulls once per pilot and skips pods and non-ships', () => {
    const kills = [
      kill('2026-11-01', { character_id: 1, corporation_id: RES, ship_type_id: 670 }, [{ character_id: 2, corporation_id: RES, ship_type_id: 22, final_blow: true }]),
      kill('2026-11-02', { character_id: 1, corporation_id: RES, ship_type_id: 22 }, [{ character_id: 2, corporation_id: RES, ship_type_id: 22, final_blow: true }, { character_id: 3, corporation_id: RES, ship_type_id: 999, final_blow: false }]),
    ];
    const a = analyseKills(kills, (t) => t !== 999);
    expect(a.fleet).toEqual([{ typeId: 22, pilots: 2 }]);
  });

  it('works out NPC and solo shares and the profile', () => {
    const kills = [
      kill('2026-11-01', { character_id: 1, corporation_id: RES }, [{ corporation_id: NPC, final_blow: true }], { npc: true }),
      kill('2026-11-01', { character_id: 1, corporation_id: RES }, [{ corporation_id: NPC, final_blow: true }], { npc: true }),
      kill('2026-11-01', { character_id: 1, corporation_id: RES }, [{ character_id: 5, corporation_id: ROAM, final_blow: true }], { solo: true }),
      kill('2026-11-01', { character_id: 1, corporation_id: RES }, [{ character_id: 5, corporation_id: ROAM, final_blow: true }]),
    ];
    const a = analyseKills(kills);
    expect(a).toMatchObject({ analysed: 4, npcPct: 50, soloPct: 25, profile: 'pve' });
    expect(analyseKills(kills.slice(2)).profile).toBe('pvp');
    expect(analyseKills([]).profile).toBe('none');
  });

  it('ranks top killers by kills, once per kill however many pilots', () => {
    const k = kill('2026-11-01', { character_id: 1, corporation_id: RES }, [
      { character_id: 5, corporation_id: ROAM, alliance_id: 99_000_001, final_blow: true },
      { character_id: 6, corporation_id: ROAM, alliance_id: 99_000_001, final_blow: false },
    ]);
    const a = analyseKills([k, kill('2026-11-02', { character_id: 1, corporation_id: RES }, [{ character_id: 5, corporation_id: ROAM, final_blow: true }])]);
    expect(a.top.characters).toEqual([{ id: 5, kills: 2 }, { id: 6, kills: 1 }]);
    expect(a.top.corporations).toEqual([{ id: ROAM, kills: 2 }]);
    expect(a.top.alliances).toEqual([{ id: 99_000_001, kills: 1 }]);
  });

  it('never makes an NPC corp a resident', () => {
    expect(isNpcCorp(NPC)).toBe(true);
    expect(isNpcCorp(RES)).toBe(false);
    const kills = [
      kill('2026-11-01', { character_id: 1, corporation_id: NPC }, [{ character_id: 5, corporation_id: ROAM, final_blow: true }]),
      kill('2026-11-02', { character_id: 1, corporation_id: NPC }, [{ character_id: 5, corporation_id: ROAM, final_blow: true }]),
    ];
    expect(analyseKills(kills).residents.map((r) => r.corporationId)).toEqual([ROAM]);
  });
});

describe('busiestZone', () => {
  it('picks the window with the most kills per hour', () => {
    const h = new Array(24).fill(0);
    h[20] = 9; // EU: 9 over 9 hours
    h[2] = 8;  // US: 8 over 7 hours, busier per hour
    expect(busiestZone(h)?.zone).toBe('us');
    expect(busiestZone(h)?.counts).toEqual({ eu: 9, us: 8, au: 0 });
  });
  it('is null with no kills', () => {
    expect(busiestZone(new Array(24).fill(0))).toBeNull();
  });
});

describe('hoursFromKills', () => {
  it('buckets by UTC hour', () => {
    const h = hoursFromKills([{ killmail_time: '2026-11-01T03:59:00Z' }, { killmail_time: '2026-11-02T03:01:00Z' }]);
    expect(h[3]).toBe(2);
    expect(h.reduce((a, b) => a + b, 0)).toBe(2);
  });
});
