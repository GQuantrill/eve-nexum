import { create } from 'zustand';

// Which system the Intel modal is open for, if any. A store so the system
// panel and the map's right-click menu can both open the one modal MapCanvas
// mounts.
interface IntelState {
  target: { eveSystemId: number; name: string } | null;
  open:   (eveSystemId: number, name: string) => void;
  close:  () => void;
}

export const useIntelStore = create<IntelState>((set) => ({
  target: null,
  open:   (eveSystemId, name) => set({ target: { eveSystemId, name } }),
  close:  () => set({ target: null }),
}));
