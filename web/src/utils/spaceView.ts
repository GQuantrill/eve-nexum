// Map view: everything, or J-space or K-space alone. Purely what this pilot
// sees, for this session: the rest fades back (nothing moves or is hidden), and
// a link fades only when both its ends do, so the exits between the two stay
// lit.

export type SpaceView = 'all' | 'j' | 'k';
export const SPACE_VIEWS: SpaceView[] = ['all', 'j', 'k'];

// New Eden proper, Pochven included: it is reached by filament and gate, not
// mapped as a chain.
const KSPACE = new Set(['HS', 'LS', 'NS', 'Pochven']);

/** Whether a system of this class shows (rather than fades) in this view. */
export function inSpaceView(systemClass: string | null | undefined, view: SpaceView): boolean {
  if (view === 'all') return true;
  const k = !!systemClass && KSPACE.has(systemClass);
  return view === 'k' ? k : !k;
}
