import { describe, it, expect } from 'vitest';
import { flowerLayout, type LayoutSystem } from './flowerLayout';

const S = 100; // step
const sys = (id: string, x: number, y: number, extra: Partial<LayoutSystem> = {}): LayoutSystem =>
  ({ id, position: { x, y }, ...extra });
const at = (out: Map<string, { x: number; y: number }>, systems: LayoutSystem[], id: string) =>
  out.get(id) ?? systems.find((s) => s.id === id)!.position;

describe('flowerLayout', () => {
  it('lays a chain out as a tree: home fixed, a column per hop, parents level with their branches', () => {
    // home -> a, b ; a -> c, d   (scattered to start with)
    const systems = [
      sys('home', 0, 0, { isHome: true }), sys('a', 700, -300), sys('b', 50, 900),
      sys('c', -400, 200), sys('d', 300, 300),
    ];
    const conns = [
      { sourceId: 'home', targetId: 'a' }, { sourceId: 'home', targetId: 'b' },
      { sourceId: 'a', targetId: 'c' }, { sourceId: 'a', targetId: 'd' },
    ];
    const out = flowerLayout(systems, conns, { direction: 'east', stepX: S, stepY: S });
    const p = (id: string) => at(out, systems, id);
    expect(p('home')).toEqual({ x: 0, y: 0 });
    expect(p('a').x).toBe(S);
    expect(p('b').x).toBe(S);
    expect(p('c').x).toBe(2 * S);
    expect(p('d').x).toBe(2 * S);
    // a sits level with the middle of c and d; nothing overlaps.
    expect(p('a').y).toBe((p('c').y + p('d').y) / 2);
    const spots = systems.map((s) => `${p(s.id).x},${p(s.id).y}`);
    expect(new Set(spots).size).toBe(systems.length);
  });

  it('packs branches: a bushy branch one column out does not push its siblings down', () => {
    // home -> a, b ; a -> four leaves. b only needs to clear a (same column),
    // not a's leaves (the next column out).
    const systems = [
      sys('home', 0, 0, { isHome: true }), sys('a', 100, 0), sys('b', 100, 100),
      sys('a1', 200, 0), sys('a2', 200, 100), sys('a3', 200, 200), sys('a4', 200, 300),
    ];
    const conns = [
      { sourceId: 'home', targetId: 'a' }, { sourceId: 'home', targetId: 'b' },
      ...['a1', 'a2', 'a3', 'a4'].map((t) => ({ sourceId: 'a', targetId: t })),
    ];
    const out = flowerLayout(systems, conns, { direction: 'east', stepX: S, stepY: S });
    const p = (id: string) => at(out, systems, id);
    expect(p('b').y - p('a').y).toBe(S);
    // Same column never closer than a row; leaves stay a row apart.
    expect(p('a2').y - p('a1').y).toBe(S);
    const spots = systems.map((s) => `${p(s.id).x},${p(s.id).y}`);
    expect(new Set(spots).size).toBe(systems.length);
  });

  it('never moves a locked system, and steps around it', () => {
    const systems = [sys('home', 0, 0, { isHome: true }), sys('lock', S, 0, { locked: true }), sys('a', 500, 500)];
    const out = flowerLayout(systems, [{ sourceId: 'home', targetId: 'a' }], { direction: 'east', stepX: S, stepY: S });
    expect(out.has('lock')).toBe(false);
    expect(out.get('a')).not.toEqual({ x: S, y: 0 });
  });

  it('grows a locked system\'s branches from where the locked system is', () => {
    // home -> a -> LOCK (far away, locked) -> b -> c. b and c belong beside
    // LOCK, not in home's columns.
    const systems = [
      sys('home', 0, 0, { isHome: true }), sys('a', 100, 0),
      sys('lock', 10 * S, 5 * S, { locked: true }), sys('b', 0, 900), sys('c', 30, 950),
    ];
    const out = flowerLayout(systems, [
      { sourceId: 'home', targetId: 'a' }, { sourceId: 'a', targetId: 'lock' },
      { sourceId: 'lock', targetId: 'b' }, { sourceId: 'b', targetId: 'c' },
    ], { direction: 'east', stepX: S, stepY: S });
    const p = (id: string) => at(out, systems, id);
    expect(out.has('lock')).toBe(false);
    expect(p('b')).toEqual({ x: 11 * S, y: 5 * S });
    expect(p('c')).toEqual({ x: 12 * S, y: 5 * S });
    expect(p('a')).toEqual({ x: S, y: 0 });
  });

  it('roots a chain with no home at its locked system', () => {
    const systems = [sys('x', 0, 0), sys('lock', 4 * S, 2 * S, { locked: true }), sys('y', 50, 50)];
    const out = flowerLayout(systems, [
      { sourceId: 'x', targetId: 'lock' }, { sourceId: 'lock', targetId: 'y' },
    ], { direction: 'east', stepX: S, stepY: S });
    const p = (id: string) => at(out, systems, id);
    // Both hang one column out from the locked system, a row apart.
    expect(p('x').x).toBe(5 * S);
    expect(p('y').x).toBe(5 * S);
    expect(Math.abs(p('x').y - p('y').y)).toBe(S);
  });

  it('grows the other way for west', () => {
    const systems = [sys('home', 0, 0, { isHome: true }), sys('a', 300, 300)];
    const out = flowerLayout(systems, [{ sourceId: 'home', targetId: 'a' }], { direction: 'west', stepX: S, stepY: S });
    expect(out.get('a')).toEqual({ x: -S, y: 0 });
  });

  it('puts a separate chain below the first, not on top of it', () => {
    const systems = [sys('home', 0, 0, { isHome: true }), sys('a', 10, 10), sys('x', 5, 5), sys('y', 6, 6)];
    const out = flowerLayout(systems, [
      { sourceId: 'home', targetId: 'a' }, { sourceId: 'x', targetId: 'y' },
    ], { direction: 'east', stepX: S, stepY: S });
    const p = (id: string) => at(out, systems, id);
    expect(Math.min(p('x').y, p('y').y)).toBeGreaterThan(Math.max(p('home').y, p('a').y));
  });
});
