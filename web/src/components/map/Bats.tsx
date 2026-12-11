import { useEffect, useRef } from 'react';

// Bats flitting behind the map, or over the homepage (`page`), for Halloween
// (utils/seasonal.ts). The same layer as the snow (Snowfall.tsx): one canvas
// under the systems, screen-fixed, never catching the pointer, drawn only
// while the tab is visible, and not at all for a pilot who asks for less
// motion.

interface Bat { x: number; y: number; vx: number; size: number; phase: number; flap: number; bob: number; alpha: number }

/** About one bat per this many square pixels, a few at least, capped. */
const AREA_PER_BAT = 70_000;
const MIN_BATS = 4;
const MAX_BATS = 14;

function makeBat(w: number, h: number, anywhere: boolean): Bat {
  const size = 7 + Math.random() * 9;
  const right = Math.random() < 0.5;
  return {
    x: anywhere ? Math.random() * w : right ? -size * 2 : w + size * 2,
    y: Math.random() * h,
    // Bigger bats are nearer: they fly faster and show brighter.
    vx: (right ? 1 : -1) * (18 + size * 4 + Math.random() * 20),
    size,
    phase: Math.random() * Math.PI * 2,
    flap: 9 + Math.random() * 6,
    bob: 6 + Math.random() * 14,
    alpha: 0.3 + (size / 16) * 0.35,
  };
}

/** One bat, centred on the origin, wings at `lift` (-1 down to 1 up). */
function drawBat(ctx: CanvasRenderingContext2D, s: number, lift: number) {
  const tipY = -lift * s * 0.55;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    const x = (v: number) => side * v;
    ctx.moveTo(0, -s * 0.12);
    // The top edge, out to the tip, then the scalloped trailing edge back.
    ctx.quadraticCurveTo(x(s * 0.5), tipY - s * 0.35, x(s), tipY);
    ctx.quadraticCurveTo(x(s * 0.82), tipY * 0.4 + s * 0.12, x(s * 0.68), tipY * 0.35 + s * 0.18);
    ctx.quadraticCurveTo(x(s * 0.55), tipY * 0.2 + s * 0.05, x(s * 0.4), s * 0.22);
    ctx.quadraticCurveTo(x(s * 0.28), s * 0.08, x(s * 0.14), s * 0.24);
    ctx.lineTo(0, s * 0.1);
  }
  ctx.fill();
  // Body and ears.
  ctx.beginPath();
  ctx.ellipse(0, s * 0.06, s * 0.13, s * 0.26, 0, 0, Math.PI * 2);
  ctx.moveTo(-s * 0.1, -s * 0.12); ctx.lineTo(-s * 0.08, -s * 0.32); ctx.lineTo(-s * 0.02, -s * 0.16);
  ctx.moveTo(s * 0.1, -s * 0.12);  ctx.lineTo(s * 0.08, -s * 0.32);  ctx.lineTo(s * 0.02, -s * 0.16);
  ctx.fill();
}

export function Bats({ page = false }: { page?: boolean }) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    let bats: Bat[] = [];
    let w = 0, h = 0, dpr = 1;
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const want = Math.min(MAX_BATS, Math.max(MIN_BATS, Math.round((w * h) / AREA_PER_BAT)));
      while (bats.length < want) bats.push(makeBat(w, h, true));
      bats = bats.slice(0, want);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    let raf = 0, last = performance.now();
    const frame = (now: number) => {
      // A long gap (tab in the background) isn't a flight of many seconds.
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#b69ad8';
      for (const b of bats) {
        b.x += b.vx * dt;
        b.phase += dt;
        const y = b.y + Math.sin(b.phase * 1.3) * b.bob;
        if (b.x < -b.size * 3 || b.x > w + b.size * 3) Object.assign(b, makeBat(w, h, false));
        ctx.globalAlpha = b.alpha;
        ctx.save();
        ctx.translate(b.x, y);
        drawBat(ctx, b.size, Math.sin(b.phase * b.flap));
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(frame);
    };
    const start = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };
    const stop = () => { cancelAnimationFrame(raf); raf = 0; };
    const onVisibility = () => (document.hidden ? stop() : start());
    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) start();

    return () => {
      stop();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return <canvas ref={ref} className={`map-snowfall${page ? ' map-snowfall--page' : ''}`} aria-hidden="true" />;
}
