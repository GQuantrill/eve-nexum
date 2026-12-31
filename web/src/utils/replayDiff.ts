import type { ReplayFrame } from '../store/replayStore';

// What a replay frame shows: its systems and links, with the ones new since
// the frame before marked "added", and the ones the frame before had but this
// one hasn't drawn as "gone" ghosts (in their last place), so a step shows
// what changed rather than things popping in and out.

export type ReplayState = 'same' | 'added' | 'gone';

export interface ReplaySystemView {
  id: string; name: string; alias: string | null; cls: string; x: number; y: number; home: boolean; state: ReplayState;
}
export interface ReplayLinkView {
  id: string; from: string; to: string; kind: string; mass: string | null; life: string | null; broken: boolean; state: ReplayState;
}
export interface ReplayView {
  systems: ReplaySystemView[];
  links: ReplayLinkView[];
  added: number;
  gone: number;
}

const linkKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export function replayView(frame: ReplayFrame, prev: ReplayFrame | null): ReplayView {
  const prevSys = new Set(prev?.s.map((s) => s[0]) ?? []);
  const prevLinks = new Set(prev?.c.map((c) => linkKey(c[0], c[1])) ?? []);
  const here = new Set(frame.s.map((s) => s[0]));
  const hereLinks = new Set(frame.c.map((c) => linkKey(c[0], c[1])));
  const systems: ReplaySystemView[] = frame.s.map(([id, , name, alias, cls, x, y, home]) => ({
    id, name, alias, cls, x, y, home, state: prev && !prevSys.has(id) ? 'added' : 'same',
  }));
  let gone = 0;
  for (const [id, , name, alias, cls, x, y, home] of prev?.s ?? []) {
    if (here.has(id)) continue;
    systems.push({ id, name, alias, cls, x, y, home, state: 'gone' });
    gone++;
  }
  const links: ReplayLinkView[] = frame.c.map(([from, to, kind, mass, life, , , broken]) => ({
    id: linkKey(from, to), from, to, kind, mass, life, broken,
    state: prev && !prevLinks.has(linkKey(from, to)) ? 'added' : 'same',
  }));
  const drawn = new Set(systems.map((s) => s.id));
  for (const [from, to, kind, mass, life, , , broken] of prev?.c ?? []) {
    const k = linkKey(from, to);
    if (hereLinks.has(k) || !drawn.has(from) || !drawn.has(to)) continue;
    links.push({ id: k, from, to, kind, mass, life, broken, state: 'gone' });
  }
  return { systems, links, added: systems.filter((s) => s.state === 'added').length, gone };
}
