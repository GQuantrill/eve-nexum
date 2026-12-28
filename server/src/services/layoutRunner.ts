/**
 * Runs the Tidy and Untangle layouts in a worker thread. They are seconds of
 * pure maths on a big map, and on the server's main thread every other
 * request, live update and kill feed waited behind them.
 *
 * One worker per job (startup is a few tens of ms, next to a layout that
 * takes seconds), at most MAX_RUNNING at once and MAX_QUEUED waiting (past
 * that: LayoutBusyError), one per map and one per pilot at a time (a second
 * ask while one is queued or running: LayoutBusyError too), and a job not done within
 * JOB_TIMEOUT_MS of being asked for, waiting included, is dropped or stopped. Where no worker can start
 * (tests run the TypeScript source) the job runs on this thread as before.
 */
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { computeLayout, type LayoutJob, type LayoutResult } from './layoutJobs.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('layout');

const MAX_RUNNING = 2;
const MAX_QUEUED = 8;
const JOB_TIMEOUT_MS = 60_000;

// The worker sits beside this file: layoutWorker.js when built, and the .ts
// source under tsx (which passes its loader on to workers).
const workerUrl = path.join(__dirname, `layoutWorker${path.extname(__filename) === '.ts' ? '.ts' : '.js'}`);

/** Off unless the worker file can actually run here (it can't under vitest). */
let workersUsable = !process.env.VITEST;

let running = 0;
const queue: Array<() => void> = [];
/** Maps and pilots ("map:<id>", "user:<id>") with a layout queued or running. */
const busy = new Set<string>();

export class LayoutTimeoutError extends Error {}
export class LayoutBusyError extends Error {}

function slot<T>(keys: string[], deadline: number, run: () => Promise<T>): Promise<T> {
  if (keys.some((k) => busy.has(k))) return Promise.reject(new LayoutBusyError('layout already under way'));
  if (running >= MAX_RUNNING && queue.length >= MAX_QUEUED) return Promise.reject(new LayoutBusyError('layout queue full'));
  for (const k of keys) busy.add(k);
  const release = () => { for (const k of keys) busy.delete(k); };
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      // Waited past its deadline: dropped without running.
      if (Date.now() >= deadline) {
        release();
        reject(new LayoutTimeoutError('layout timed out'));
        queue.shift()?.();
        return;
      }
      running++;
      run().then(resolve, reject).finally(() => { running--; release(); queue.shift()?.(); });
    };
    if (running < MAX_RUNNING) start(); else queue.push(start);
  });
}

function inWorker(job: LayoutJob, deadline: number): Promise<LayoutResult> {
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
    const timer = setTimeout(() => done(() => reject(new LayoutTimeoutError('layout timed out'))), Math.max(0, deadline - Date.now()));
    worker.once('message', (msg: { ok: boolean; result?: LayoutResult; error?: string }) => {
      done(() => (msg.ok && msg.result ? resolve(msg.result) : reject(new Error(msg.error ?? 'layout failed'))));
    });
    worker.once('error', (err) => done(() => reject(Object.assign(err, { workerFailed: true }))));
    worker.once('exit', (code) => done(() => reject(Object.assign(new Error(`layout worker exited (${code})`), { workerFailed: true }))));
  });
}

/**
 * Lay out a map: in a worker thread where one can run, else on this thread.
 * Ids are lower-cased: Postgres takes a UUID in either case as the same map.
 */
export function runLayout(mapId: string, userId: string | number | null, job: LayoutJob): Promise<LayoutResult> {
  const deadline = Date.now() + JOB_TIMEOUT_MS;
  const keys = [`map:${mapId.toLowerCase()}`];
  if (userId != null) keys.push(`user:${String(userId).toLowerCase()}`);
  return slot(keys, deadline, async () => {
    if (workersUsable) {
      try {
        return await inWorker(job, deadline);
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
