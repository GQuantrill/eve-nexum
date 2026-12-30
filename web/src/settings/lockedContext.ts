// Map settings a pilot can't change. The classic sidebar leaves them out; the
// new Map settings window shows them read-only (ShowLockedContext) with the
// reason at the top, so pilots can see why the map behaves as it does.
import { createContext, useContext } from 'react';

/** Set by the new Map settings window: show map settings you can't change. */
export const ShowLockedContext = createContext(false);
/** Inside a locked setting (Locked): parts that act straight away (clear,
 *  restore) stay out. */
export const LockedContext = createContext(false);

export const useShowLocked = () => useContext(ShowLockedContext);
export const useLocked = () => useContext(LockedContext);
