import { memo } from 'react';
import { isWebbed, webShape } from '../../utils/seasonal';

// A cobweb in a top corner of whatever it's put in (a system on the map, a
// card on the homepage), for Halloween: about one in three get one, each its
// own size and corner, and on some a spider hangs from it. Picked from `id`
// so it's the same every time. The parent must be positioned.

// One web, drawn once: threads out from the corner, and rings across them
// that sag towards the corner between each pair.
const SPOKES = [0, 22.5, 45, 67.5, 90].map((deg) => (deg * Math.PI) / 180);
const at = (r: number, a: number) => `${(r * Math.cos(a)).toFixed(1)} ${(r * Math.sin(a)).toFixed(1)}`;
const WEB_PATH = [
  ...SPOKES.map((a) => `M0 0L${at(100, a)}`),
  ...[30, 58, 86].map((r) => {
    let d = `M${at(r, SPOKES[0])}`;
    for (let i = 1; i < SPOKES.length; i++) {
      d += `Q${at(r * 0.82, (SPOKES[i - 1] + SPOKES[i]) / 2)} ${at(r, SPOKES[i])}`;
    }
    return d;
  }),
].join('');

export const Cobweb = memo(function Cobweb({ id }: { id: string }) {
  if (!isWebbed(id)) return null;
  const w = webShape(id);
  const style = { '--web-size': `${w.size}px`, '--web-drop': `${w.drop}px` } as React.CSSProperties;
  return (
    <span className={`cobweb cobweb--${w.corner}`} aria-hidden style={style}>
      <svg viewBox="-2 -2 104 104"><path d={WEB_PATH} /></svg>
      {w.spider && <i className="cobweb__spider" />}
    </span>
  );
});
