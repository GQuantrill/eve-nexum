import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { WATCHDOG_SOURCE, HANG_EXIT_CODE } from './hangWatchdog.js';

// A real process: the watchdog has to stop one whose main thread never
// comes back, which can't be faked inside the test runner's own thread.
function run(body: string) {
  const script = `
    const { Worker } = require('node:worker_threads');
    const buf = new SharedArrayBuffer(4);
    const beat = new Int32Array(buf);
    setInterval(() => Atomics.add(beat, 0, 1), 20).unref();
    new Worker(${JSON.stringify(WATCHDOG_SOURCE)}, {
      eval: true, workerData: { buf, hangMs: 300, pollMs: 50, code: ${HANG_EXIT_CODE} },
    }).unref();
    ${body}
  `;
  return spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 20_000 });
}

describe('hang watchdog', () => {
  it('logs where the server is stuck and exits so it is restarted', () => {
    const r = run(`
      function spinsForever() { let x = 0; for (;;) x++; }
      setTimeout(function handleRequest() { spinsForever(); }, 100);
    `);
    expect(r.status).toBe(HANG_EXIT_CODE);
    expect(r.stderr).toContain('[watchdog] server hung');
    expect(r.stderr).toMatch(/at spinsForever[\s\S]*at handleRequest/);
  });

  it('leaves a busy but responsive server alone', () => {
    const r = run(`
      let n = 0;
      const iv = setInterval(() => { for (let i = 0; i < 1e6; i++) n += i; }, 10);
      setTimeout(() => { clearInterval(iv); process.exit(0); }, 1500);
    `);
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain('[watchdog]');
  });
});
