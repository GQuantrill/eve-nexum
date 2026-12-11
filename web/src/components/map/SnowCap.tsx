import { memo } from 'react';
import { isSnowy, snowShape } from '../../utils/seasonal';

// A layer of snow along the top of whatever it's put in (a system on the map,
// a card on the homepage): about one in three get one, each its own shape
// (some with icicles),
// picked from `id` so it's the same every time. Shown only in season
// (seasonal.css, under <html data-season>). The parent must be positioned.
export const SnowCap = memo(function SnowCap({ id }: { id: string }) {
  if (!isSnowy(id)) return null;
  const c = snowShape(id);
  const style = {
    '--snow-depth': `${c.depth}px`, '--snow-scallop': `${c.scallop}px`,
    '--snow-l1': `${c.lump1}%`, '--snow-l1r': `${c.lump1r}px`,
    '--snow-l2': `${c.lump2}%`, '--snow-l2r': `${c.lump2r}px`,
    '--snow-left': `${c.left}px`, '--snow-right': `${c.right}px`,
  } as React.CSSProperties;
  return (
    <span className="snow-cap" aria-hidden style={style}>
      <i /><i />
      {c.icicles.map((ic, n) => (
        <b key={n} style={{ left: `${ic.at}%`, '--ice-len': `${ic.len}px` } as React.CSSProperties} />
      ))}
    </span>
  );
});
