import { create } from 'zustand';
import type { Anomaly } from '../types';

// Signatures and anomalies in one table (Settings > System panel). The
// anomaly pane still runs, unseen, for its loading, live sync and paste; it
// hands its rows and actions over here, and the signatures table draws them
// as rows of its own.

export interface MergedAnoms {
  systemId: string;
  anoms:    Anomaly[];
  /** Rows an overwrite paste has marked for removal. */
  removing: Set<string>;
  update:   (id: string, patch: Partial<Anomaly>) => void;
  remove:   (id: string) => void;
  /** Keep a row an overwrite paste marked for removal. */
  keep:     (id: string) => void;
}

export const useMergedAnoms = create<{ cur: MergedAnoms | null }>(() => ({ cur: null }));
