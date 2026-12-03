import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../api/client', () => ({ api: vi.fn().mockResolvedValue({}), apiUrl: (p: string) => p }));
vi.mock('../store/pendingQueue', async (importActual) => {
  const actual = await importActual<typeof import('../store/pendingQueue')>();
  return { ...actual, enqueue: vi.fn(), flushQueue: vi.fn() };
});
vi.mock('../hooks/useWormholeTypes', () => ({
  useWormholeTypes: () => ({}),
  wormholeTypesSnapshot: () => ({ C008: { maxJumpMass: 5_000_000 } }),
}));

import { useMapStore } from '../store/mapStore';
import { reevaluateConnectionsForSystem } from './whAutoDetect';

const sys = (id: string, name: string, systemClass: string) =>
  ({ id, name, systemClass, eveSystemId: 1, position: { x: 0, y: 0 } } as never);

const sig = (id: string, whType: string, whLeadsTo: string) =>
  ({ id, sigId: id, sigType: 'wormhole', name: '', notes: '', whType, whLeadsTo,
     ghostType: '', massStatus: '', timeStatus: '' } as never);

/** The reported shape: a C1 with two holes that both lead to the same C5. */
function seedTwoHolesToOneSystem() {
  useMapStore.setState((s) => ({
    activeMapId: 'm1',
    map: {
      ...s.map, id: 'm1',
      systems: [sys('home', 'J111111', 'C1'), sys('far', 'J222222', 'C5')],
      connections: [{
        id: 'c1', sourceId: 'home', targetId: 'far', sourceHandle: null, targetHandle: null,
        type: null, connectionType: 'standard', massStatus: null, timeStatus: null,
        size: 'large', massUsed: 0, eolAt: null, sourceSignatureId: null,
        targetSignatureId: null, broken: false, flagIcon: null, flagNote: null,
        flagBlink: false, flagColor: null, createdAt: new Date().toISOString(),
      }] as never,
    },
  }));
}
const connType = () => useMapStore.getState().map.connections[0].type;

describe('two holes leading to the same system', () => {
  // Both back the link, so the tie-break alone cannot tell them apart.
  const sigs = [sig('K-1', 'K162', 'J222222'), sig('C-1', 'C008', 'J222222')];

  beforeEach(() => { seedTwoHolesToOneSystem(); });

  it('uses the hole the pilot said they jumped, even when it is the K162', () => {
    // The bug: the pilot picks the K162 in the "which one did you jump?"
    // prompt and the map labels the link C008 anyway.
    reevaluateConnectionsForSystem('home', sigs, undefined, false, undefined, 'K-1');
    expect(connType()).toBe('K162');
  });

  it('uses the picked hole when that is the typed one', () => {
    reevaluateConnectionsForSystem('home', sigs, undefined, false, undefined, 'C-1');
    expect(connType()).toBe('C008');
  });

  it('still prefers the typed hole when nobody has picked', () => {
    // Unchanged for every other caller: with no answer to go on, a named type
    // tells you more than a K162.
    reevaluateConnectionsForSystem('home', sigs, undefined, false);
    expect(connType()).toBe('C008');
  });

  it('ignores a pick that does not back this link', () => {
    reevaluateConnectionsForSystem('home', sigs, undefined, false, undefined, 'not-here');
    expect(connType()).toBe('C008');
  });
});

describe('deleting a sig severs the hole it backed', () => {
  // The eve-scout copy's shape: the far system holds a K162 leading to Thera,
  // Thera holds the Q063 leading back, and the link is labelled Q063.
  function seedTheraLink(overrides: Record<string, unknown> = {}) {
    useMapStore.setState((s) => ({
      activeMapId: 'm1',
      map: {
        ...s.map, id: 'm1',
        systems: [
          sys('far', 'Jita', 'HS'), sys('thera', 'Thera', 'Thera'), sys('ams', 'Amarr', 'HS'),
        ],
        connections: [{
          id: 'c1', sourceId: 'far', targetId: 'thera', sourceHandle: null, targetHandle: null,
          type: 'Q063', connectionType: 'standard', massStatus: null, timeStatus: null,
          size: 'large', massUsed: 0, eolAt: null, sourceSignatureId: null,
          targetSignatureId: null, broken: false, flagIcon: null, flagNote: null,
          flagBlink: false, flagColor: null, createdAt: new Date().toISOString(),
          ...overrides,
        }] as never,
      },
    }));
  }
  const broken = () => useMapStore.getState().map.connections[0].broken;

  it('breaks the link when the K162 end is deleted', () => {
    // The bug: the K162 never equals the Q063 label, so this did nothing.
    seedTheraLink();
    reevaluateConnectionsForSystem('far', [], sig('K-1', 'K162', 'Thera'), true);
    expect(broken()).toBe(true);
  });

  it('breaks the link when the typed end is deleted', () => {
    seedTheraLink();
    reevaluateConnectionsForSystem('thera', [], sig('Q-1', 'Q063', 'Jita'), true);
    expect(broken()).toBe(true);
  });

  it('does not let a hole to the same CLASS stand in for the deleted one', () => {
    // Thera full of "HS" exits: none of them is the hole to Jita.
    seedTheraLink();
    const left = [sig('B-1', 'B735', 'HS')];
    reevaluateConnectionsForSystem('thera', left, sig('Q-1', 'Q063', 'Jita'), true);
    expect(broken()).toBe(true);
  });

  it('keeps the link while another sig still leads to that exact system', () => {
    seedTheraLink();
    const left = [sig('Q-2', 'Q063', 'Jita')];
    reevaluateConnectionsForSystem('thera', left, sig('Q-1', 'Q063', 'Jita'), true);
    expect(broken()).toBe(false);
  });

  it('breaks the link a sig was linked to, even with no destination filled in', () => {
    seedTheraLink({ sourceSignatureId: 'K-1' });
    reevaluateConnectionsForSystem('far', [], sig('K-1', 'K162', ''), true);
    expect(broken()).toBe(true);
  });

  it('leaves a link to a different system alone', () => {
    seedTheraLink();
    reevaluateConnectionsForSystem('far', [], sig('K-9', 'K162', 'Amarr'), true);
    expect(broken()).toBe(false);
  });

  // Jumped first, scanned after: the link is untyped and not tied to the sig.
  it('breaks an untyped link when the only hole leading to its class goes', () => {
    seedTheraLink({ type: null });
    reevaluateConnectionsForSystem('far', [], sig('K-1', 'K162', 'Thera'), true);
    expect(broken()).toBe(true);
  });

  it('keeps an untyped link while another sig still leads to that class', () => {
    seedTheraLink({ type: null });
    const left = [sig('K-2', 'K162', 'Thera')];
    reevaluateConnectionsForSystem('far', left, sig('K-1', 'K162', 'Thera'), true);
    expect(broken()).toBe(false);
  });

  it('keeps an untyped link while a sig with no type yet still leads to that class', () => {
    seedTheraLink({ type: null });
    const left = [sig('X-1', '', 'Thera')];
    reevaluateConnectionsForSystem('far', left, sig('K-1', 'K162', 'Thera'), true);
    expect(broken()).toBe(false);
  });

  it('does not break an untyped link on an edit', () => {
    seedTheraLink({ type: null });
    reevaluateConnectionsForSystem('far', [], sig('K-1', 'K162', 'Thera'), false);
    expect(broken()).toBe(false);
  });

  it('breaks the link of a hole pinned by name with no type filled in', () => {
    // Jumped before it was scanned: the pilot said which sig, so it leads to
    // Thera, but nobody typed its code. It vanishing must still cut the link.
    seedTheraLink();
    reevaluateConnectionsForSystem('far', [], sig('X-1', '', 'Thera'), true);
    expect(broken()).toBe(true);
  });

  it('keeps it while another sig, typed or not, is pinned to that system', () => {
    seedTheraLink();
    reevaluateConnectionsForSystem('far', [sig('X-2', '', 'Thera')], sig('X-1', '', 'Thera'), true);
    expect(broken()).toBe(false);
  });

  it('only clears, never breaks, on an edit', () => {
    seedTheraLink();
    reevaluateConnectionsForSystem('far', [], sig('K-1', 'K162', 'Thera'), false);
    expect(broken()).toBe(false);
  });
});

describe('linking the backing sig', () => {
  const HOUR = 3_600_000;
  function seed(connAgeH: number) {
    useMapStore.setState((s) => ({
      activeMapId: 'm1',
      map: {
        ...s.map, id: 'm1',
        systems: [sys('home', 'J111111', 'C2'), sys('far', 'J222222', 'C5')],
        connections: [{
          id: 'c1', sourceId: 'home', targetId: 'far', sourceHandle: null, targetHandle: null,
          type: 'H296', connectionType: 'standard', massStatus: null, timeStatus: null,
          size: 'large', massUsed: 0, eolAt: null, sourceSignatureId: null,
          targetSignatureId: null, broken: false, flagIcon: null, flagNote: null,
          flagBlink: false, flagColor: null, createdAt: new Date(Date.now() - connAgeH * HOUR).toISOString(),
        }] as never,
      },
    }));
  }
  const datedSig = (id: string, leadsTo: string, ageH: number) =>
    ({ ...(sig(id, 'H296', leadsTo) as object), createdAt: new Date(Date.now() - ageH * HOUR).toISOString() }) as never;
  const backing = () => useMapStore.getState().map.connections[0].sourceSignatureId;

  it('does not link a sig that only leads to the class, however it was scanned', () => {
    // Picking a type fills in the class by itself; that isn't saying where the
    // hole goes, so it must not take this link's state.
    seed(1);
    reevaluateConnectionsForSystem('home', [datedSig('s1', 'C5', 2)], undefined, false);
    expect(backing()).toBeNull();
    seed(0);
    reevaluateConnectionsForSystem('home', [datedSig('s1', 'C5', 0)], undefined, false);
    expect(backing()).toBeNull();
  });

  it("does not tie yesterday's link to today's new hole of the same class", () => {
    // Overwrite paste: the new H296 -> C5 is a different hole. Linking it kept
    // the old link alive, so it never scissored.
    seed(20);
    reevaluateConnectionsForSystem('home', [datedSig('s1', 'C5', 0)], undefined, false);
    expect(backing()).toBeNull();
  });

  it('links a sig pinned to the far system by name, whenever it was scanned', () => {
    seed(20);
    reevaluateConnectionsForSystem('home', [datedSig('s1', 'J222222', 0)], undefined, false);
    expect(backing()).toBe('s1');
  });
});

describe('a size noted on the sig before the jump', () => {
  it('goes to the connection when the sig is linked, and the sig copy is cleared', () => {
    seedTwoHolesToOneSystem();
    const consumed: string[] = [];
    const noted = { ...(sig('S-1', 'K162', 'J222222') as object), whSize: 'medium' } as never;
    reevaluateConnectionsForSystem('home', [noted], undefined, false, (id) => consumed.push(id));
    const c = useMapStore.getState().map.connections[0];
    expect(c.sourceSignatureId).toBe('S-1');
    expect(c.size).toBe('medium');
    expect(consumed).toEqual(['S-1']);
  });
});

describe('a scanned hole hands its state to the link when jumped', () => {
  // Scout reads size, mass and life off the hole, then jumps it: the link
  // (and so the exit sig on the far side) should show the same hole state.
  function seedFresh(conn: Record<string, unknown> = {}) {
    useMapStore.setState((s) => ({
      activeMapId: 'm1',
      map: {
        ...s.map, id: 'm1',
        systems: [sys('home', 'J111111', 'C1'), sys('far', 'J222222', 'C5')],
        connections: [{
          id: 'c1', sourceId: 'home', targetId: 'far', sourceHandle: null, targetHandle: null,
          type: null, connectionType: 'standard', massStatus: 'stable', timeStatus: 'fresh',
          size: 'large', massUsed: 0, eolAt: null, lifetimeExpiresAt: null, sourceSignatureId: null,
          targetSignatureId: null, broken: false, flagIcon: null, flagNote: null,
          flagBlink: false, flagColor: null, createdAt: new Date().toISOString(),
          ...conn,
        }] as never,
      },
    }));
  }
  const link = () => useMapStore.getState().map.connections[0];
  const scanned = (over: Record<string, unknown>) =>
    ({ ...(sig('ABC-123', 'C008', 'J222222') as object), createdAt: new Date(Date.now() - 60_000).toISOString(), ...over } as never);

  it('carries mass over a new link\'s default "stable", and the size', () => {
    seedFresh();
    reevaluateConnectionsForSystem('home', [scanned({ massStatus: 'destabilized', whSize: 'medium' })], undefined, false);
    expect(link().sourceSignatureId).toBe('ABC-123');
    expect(link().massStatus).toBe('destabilized');
    expect(link().size).toBe('medium');
  });

  it('carries a sooner life over the type\'s estimated expiry', () => {
    const typeLife = new Date(Date.now() + 16 * 3_600_000).toISOString();
    seedFresh({ lifetimeExpiresAt: typeLife });
    reevaluateConnectionsForSystem('home', [scanned({ timeStatus: 'lessThan4h' })], undefined, false);
    expect(Date.parse(link().lifetimeExpiresAt as string)).toBeLessThan(Date.now() + 4 * 3_600_000);
  });

  it('waits for leads-to to name the system before taking or giving state', () => {
    seedFresh({ massStatus: 'critical' });
    // Type picked, leads-to only the class it filled in: not linked, no state.
    reevaluateConnectionsForSystem('home', [scanned({ whLeadsTo: 'C5', massStatus: 'destabilized' })], undefined, false);
    expect(link().sourceSignatureId).toBeNull();
    // Leads-to set to the system: now it's that hole.
    reevaluateConnectionsForSystem('home', [scanned({ massStatus: 'destabilized' })], undefined, false);
    expect(link().sourceSignatureId).toBe('ABC-123');
  });

  it('does not overwrite a reading already on the link', () => {
    seedFresh({ massStatus: 'critical' });
    reevaluateConnectionsForSystem('home', [scanned({ massStatus: 'moreThan50' })], undefined, false);
    expect(link().massStatus).toBe('critical');
  });
});

describe('both ends share the hole state, and follow leads-to', () => {
  function seedTwoLinks() {
    const base = { sourceHandle: null, targetHandle: null, type: null, connectionType: 'standard',
      timeStatus: 'fresh', size: 'large', massUsed: 0, eolAt: null, lifetimeExpiresAt: null,
      targetSignatureId: null, broken: false, flagIcon: null, flagNote: null, flagBlink: false,
      flagColor: null, createdAt: new Date().toISOString() };
    useMapStore.setState((s) => ({
      activeMapId: 'm1',
      map: {
        ...s.map, id: 'm1',
        systems: [sys('home', 'J111111', 'C1'), sys('a', 'J222222', 'C5'), sys('b', 'J333333', 'C5')],
        connections: [
          { ...base, id: 'ca', sourceId: 'home', targetId: 'a', massStatus: 'critical', sourceSignatureId: null },
          { ...base, id: 'cb', sourceId: 'home', targetId: 'b', massStatus: 'destabilized', sourceSignatureId: null },
        ] as never,
      },
    }));
  }
  const conn = (id: string) => useMapStore.getState().map.connections.find((c) => c.id === id)!;

  it('ties a hole named by leads-to even before its type is known', () => {
    seedTwoLinks();
    const s = { ...(sig('XYZ-1', '', 'J222222') as object) } as never;
    reevaluateConnectionsForSystem('home', [s], undefined, false);
    expect(conn('ca').sourceSignatureId).toBe('XYZ-1');
  });

  it('moves the tie when leads-to is changed to another system', () => {
    seedTwoLinks();
    reevaluateConnectionsForSystem('home', [sig('XYZ-1', 'H296', 'J222222')], undefined, false);
    expect(conn('ca').sourceSignatureId).toBe('XYZ-1');

    reevaluateConnectionsForSystem('home', [sig('XYZ-1', 'H296', 'J333333')], sig('XYZ-1', 'H296', 'J222222'), false);
    expect(conn('ca').sourceSignatureId).toBeNull();
    expect(conn('cb').sourceSignatureId).toBe('XYZ-1');
  });

  it('keeps the tie when leads-to is only cleared or set to a class', () => {
    seedTwoLinks();
    reevaluateConnectionsForSystem('home', [sig('XYZ-1', 'H296', 'J222222')], undefined, false);
    reevaluateConnectionsForSystem('home', [sig('XYZ-1', 'H296', 'C5')], sig('XYZ-1', 'H296', 'J222222'), false);
    expect(conn('ca').sourceSignatureId).toBe('XYZ-1');
  });
});
