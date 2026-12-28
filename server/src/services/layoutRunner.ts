/**
 * Runs the Tidy and Untangle layouts in a worker thread. They are seconds of
 * pure maths on a big map, and on the server's main thread every other
 * request, live update and kill feed waited behind them.
 *
 * One worker per job (startup is a few tens of ms, next to a layout that
 * takes seconds), at most MAX_RUNNING at once with the rest queued, and a
 * job that runs past JOB_TIMEOUT_MS is stopped. Where no worker can start
 * (tests run the TypeScript source) the job runs on this thread as before.
 */
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { computeLayout, type LayoutJob, type LayoutResult } from './layoutJobs.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('layout');

const MAX_RUNNING = 2;
const JOB_TIMEOUT_MS = 60_000;

// The worker sits beside this file: layoutWorker.js when built, and the .ts
// source under tsx (which passes its loader on to workers).
const workerUrl = path.join(__dirname, `layoutWorker${path.extname(__filename) === '.ts' ? '.ts' : '.js'}`);

/** Off unless the worker file can actually run here (it can't under vitest). */
let workersUsable = !process.env.VITEST;

let running = 0;
const queue: Array<() => void> = [];

function slot<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      run().then(resolve, reject).finally(() => { running--; queue.shift()?.(); });
    };
    if (running < MAX_RUNNING) start(); else queue.push(start);
  });
}

export class LayoutTimeoutError extends Error {}

function inWorker(job: LayoutJob): Promise<LayoutResult> {
  return new Promise<LayoutResult>((resolve, reject) => {
    let settled = false;
    const worker = new Worker(workerUrl, { workerData: job });
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      void worker.terminate();
    };
    const timer = setTimeout(() => done(() => reject(new LayoutTimeoutError('layout timed out'))), JOB_TIMEOUT_MS);
    worker.once('message', (msg: { ok: boolean; result?: LayoutResult; error?: string }) => {
      done(() => (msg.ok && msg.result ? resolve(msg.result) : reject(new Error(msg.error ?? 'layout failed'))));
    });
    worker.once('error', (err) => done(() => reject(Object.assign(err, { workerFailed: true }))));
    worker.once('exit', (code) => done(() => reject(Object.assign(new Error(`layout worker exited (${code})`), { workerFailed: true }))));
  });
}

/** Lay out a map: in a worker thread where one can run, else on this thread. */
export function runLayout(job: LayoutJob): Promise<LayoutResult> {
  return slot(async () => {
    if (workersUsable) {
      try {
        return await inWorker(job);
      } catch (err) {
        if (!(err as { workerFailed?: boolean }).workerFailed) throw err;
        // The worker itself couldn't run (not the layout failing): use this
        // thread from now on, and say so once.
        workersUsable = false;
        log.warn('layout worker unavailable, laying out on the main thread:', (err as Error).message);
      }
    }
    return computeLayout(job);
  });
}
