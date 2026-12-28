import { useMapStore } from '../store/mapStore';
import { readUserSetting } from '../hooks/useUserSetting';

/** Map option: whoever on the map jumps last, their new system is selected
 *  (and centred, under "Re-centre on jump"). Off by default. */
export const FOLLOW_ANY_JUMP = 'nexum.map.followAnyJump';

/** Typing in a field: don't pull the selection (and its panel) away. */
function typing(): boolean {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

/** Another pilot on the map moved from `from` to `to` (EVE system ids). With
 *  the option on, select their new system as a jump would select yours. Your
 *  own jumps are location tracking's, and a system not on the map is left. */
export function followPilotJump(from: number | null | undefined, to: number | null | undefined): void {
  if (to == null || to === from) return;
  if (!readUserSetting<boolean>(FOLLOW_ANY_JUMP, false) || typing()) return;
  const { map, selectedSystemId, selectSystem } = useMapStore.getState();
  const sys = map.systems.find((s) => s.eveSystemId === to);
  if (!sys || sys.id === selectedSystemId) return;
  selectSystem(sys.id, { fromJump: true });
}
