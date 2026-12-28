import { geographicLayout, type GeoSystem, type GeoConnection } from './geographicLayout.js';
import { untangleLayout, type LayoutSystem, type LayoutConnection } from './untangleLayout.js';

export type LayoutJob =
  | { kind: 'geographic'; systems: GeoSystem[]; connections: GeoConnection[]; onlyIds: string[] | null }
  | { kind: 'untangle'; systems: LayoutSystem[]; connections: LayoutConnection[] };

export interface Pt { id: string; x: number; y: number }
export interface LayoutResult { placed: Map<string, Pt>; movable: Pt[] }

/** Run a layout job here, on whichever thread calls it. */
export function computeLayout(job: LayoutJob): LayoutResult {
  return job.kind === 'geographic'
    ? geographicLayout(job.systems, job.connections, job.onlyIds)
    : untangleLayout(job.systems, job.connections);
}
