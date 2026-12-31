import { describe, it, expect } from 'vitest';
import { replayView } from './replayDiff';
import type { ReplayFrame } from '../store/replayStore';

const sys = (id: string, x = 0): ReplayFrame['s'][number] => [id, null, id.toUpperCase(), null, 'c3', x, 0, false];
const link = (a: string, b: string): ReplayFrame['c'][number] => [a, b, 'wormhole', 'stable', 'stable', null, null, false];

describe('replayView', () => {
  it('first frame: everything as it is', () => {
    const v = replayView({ at: '', s: [sys('a'), sys('b')], c: [link('a', 'b')] }, null);
    expect(v.systems.map((s) => s.state)).toEqual(['same', 'same']);
    expect(v.added).toBe(0);
    expect(v.gone).toBe(0);
  });

  it('marks new ones and keeps gone ones as ghosts in their last place', () => {
    const prev: ReplayFrame = { at: '', s: [sys('a'), sys('b', 50)], c: [link('a', 'b')] };
    const next: ReplayFrame = { at: '', s: [sys('a'), sys('c')], c: [link('c', 'a')] };
    const v = replayView(next, prev);
    expect(Object.fromEntries(v.systems.map((s) => [s.id, s.state]))).toEqual({ a: 'same', c: 'added', b: 'gone' });
    expect(v.systems.find((s) => s.id === 'b')?.x).toBe(50);
    expect(Object.fromEntries(v.links.map((l) => [l.id, l.state]))).toEqual({ 'a|c': 'added', 'a|b': 'gone' });
    expect([v.added, v.gone]).toEqual([1, 1]);
  });

  it('a link turned round is the same link', () => {
    const v = replayView({ at: '', s: [sys('a'), sys('b')], c: [link('b', 'a')] }, { at: '', s: [sys('a'), sys('b')], c: [link('a', 'b')] });
    expect(v.links).toHaveLength(1);
    expect(v.links[0].state).toBe('same');
  });
});
