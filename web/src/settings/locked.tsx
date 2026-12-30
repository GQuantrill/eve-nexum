import type { ReactNode } from 'react';
import { LockedContext } from './lockedContext';

/** A map setting shown read-only: every control inside is disabled (a
 *  disabled fieldset). See lockedContext.ts. */
export function Locked({ children }: { children: ReactNode }) {
  return (
    <LockedContext.Provider value={true}>
      <fieldset className="settings-locked" disabled>{children}</fieldset>
    </LockedContext.Provider>
  );
}
