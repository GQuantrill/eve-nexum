/**
 * Worker thread for the map layouts (services/layoutRunner.ts starts one per
 * job). Receives one job, sends back the positions, and exits.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { computeLayout, type LayoutJob } from './layoutJobs.js';

try {
  parentPort!.postMessage({ ok: true, result: computeLayout(workerData as LayoutJob) });
} catch (err) {
  parentPort!.postMessage({ ok: false, error: (err as Error)?.message ?? String(err) });
}
