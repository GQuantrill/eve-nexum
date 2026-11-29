import { Worker } from 'node:worker_threads';
import { createLogger } from '../utils/logger.js';

const log = createLogger('watchdog');

// How long the server may go without running its heartbeat before it counts
// as hung. Real work never holds the thread this long (the freeze detector
// sees 1-2s at worst); a minute is a loop that will not end.
const HANG_MS = 60_000;
const POLL_MS = 5_000;
const BEAT_MS = 1_000;
/** Exit code for a hang, so it stands out in `docker compose ps`. */
export const HANG_EXIT_CODE = 70;

/**
 * Runs in its own thread, so it keeps going while the main thread is stuck.
 * The main thread bumps a shared counter; when the counter stops moving, the
 * watchdog pauses the main thread through the in-process inspector (no port
 * is opened), logs where it is stuck, and has it exit so Docker's restart
 * policy brings the server back. process.exit runs on the main thread, which
 * works even as PID 1, where a signal from inside the container would be
 * ignored. Writes go straight to stderr: a worker's console goes through the
 * main thread, which is the thread that is stuck.
 */
export const WATCHDOG_SOURCE = `
const fs = require('node:fs');
const inspector = require('node:inspector');
const { workerData } = require('node:worker_threads');
const beat = new Int32Array(workerData.buf);
const say = (s) => { try { fs.writeSync(2, '[watchdog] ' + s + '\\n'); } catch {} };
let last = Atomics.load(beat, 0), since = Date.now(), fired = false;
setInterval(() => {
  const now = Atomics.load(beat, 0);
  if (now !== last) { last = now; since = Date.now(); return; }
  if (fired || Date.now() - since < workerData.hangMs) return;
  fired = true;
  say('server hung for ' + Math.round((Date.now() - since) / 1000) + 's; capturing where, then restarting');
  const session = new inspector.Session();
  session.connectToMainThread();
  const exit = 'process.exit(' + workerData.code + ')';
  session.on('Debugger.paused', (m) => {
    const frames = m.params.callFrames;
    say('stuck in:\\n' + frames.slice(0, 15).map((c) =>
      '    at ' + (c.functionName || '<anonymous>') + ' (' + (c.url || '?') + ':' +
      (c.location.lineNumber + 1) + ':' + (c.location.columnNumber + 1) + ')').join('\\n'));
    session.post('Debugger.evaluateOnCallFrame', { callFrameId: frames[0].callFrameId, expression: exit });
  });
  session.post('Debugger.enable', () => session.post('Debugger.pause'));
  // The pause never landed. Killing works unless the server is PID 1.
  setTimeout(() => { say('could not pause the server; killing it'); process.kill(process.pid, 'SIGKILL'); }, 10000).unref();
}, workerData.pollMs);
`;

/**
 * Restarts the server when it hangs for a minute, after logging the stack it
 * was stuck in. Only useful under a restart policy (Docker's unless-stopped);
 * without one the server stops instead of hanging, which is no worse.
 */
export function startHangWatchdog(opts: { hangMs?: number; pollMs?: number } = {}): void {
  const buf = new SharedArrayBuffer(4);
  const beat = new Int32Array(buf);
  setInterval(() => Atomics.add(beat, 0, 1), BEAT_MS).unref();
  try {
    const worker = new Worker(WATCHDOG_SOURCE, {
      eval: true,
      workerData: { buf, hangMs: opts.hangMs ?? HANG_MS, pollMs: opts.pollMs ?? POLL_MS, code: HANG_EXIT_CODE },
    });
    worker.on('error', (err) => log.warn('watchdog stopped:', err));
    worker.unref();
  } catch (err) {
    log.warn('watchdog not started:', err);
  }
}
