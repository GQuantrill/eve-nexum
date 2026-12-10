import { useEffect, useRef } from 'react';

// Snow falling behind the map, or over the homepage (`page`: fixed to the
// window) (utils/seasonal.ts). One canvas under the systems and links (or the
// page's cards), screen-fixed (it doesn't pan or zoom with the map), never
// catching the pointer. Drawn only while the tab is visible, and not at all for
// a pilot who asks for less motion.

interface Flake { x: number; y: number; r: number; vy: number; drift: number; phase: number; alpha: number }

/** About one flake per this many square pixels, capped. */
const AREA_PER_FLAKE = 9_000;
const MAX_FLAKES = 220;

function makeFlake(w: number, h: number, anywhere: boolean): Flake {
  const r = 0.8 + Math.random() * 2.2;
  return {
    x: Math.random() * w,
    y: anywhere ? Math.random() * h : -r * 2,
    r,
    // Bigger flakes are nearer: they fall faster and show brighter.
    vy: 12 + r * 14 + Math.random() * 8,
    drift: 6 + Math.random() * 14,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.25 + (r / 3) * 0.45,
  };
}

export function Snowfall({ page = false }: { page?: boolean }) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    let flakes: Flake[] = [];
    let w = 0, h = 0, dpr = 1;
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const want = Math.min(MAX_FLAKES, Math.round((w * h) / AREA_PER_FLAKE));
      while (flakes.length < want) flakes.push(makeFlake(w, h, true));
      flakes = flakes.slice(0, want);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    let raf = 0, last = performance.now();
    const frame = (now: number) => {
      // A long gap (tab in the background) isn't a fall of many seconds.
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#ffffff';
      for (const f of flakes) {
        f.y += f.vy * dt;
        f.phase += dt * 0.8;
        const x = f.x + Math.sin(f.phase) * f.drift;
        if (f.y - f.r > h) Object.assign(f, makeFlake(w, h, false));
        ctx.globalAlpha = f.alpha;
        ctx.beginPath();
        ctx.arc(x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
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
