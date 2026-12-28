import { describe, it, expect, beforeEach } from 'vitest';
import { useMapStore } from '../store/mapStore';
import { writeUserSetting } from '../hooks/useUserSetting';
import { followPilotJump, FOLLOW_ANY_JUMP } from './followJumps';

const sys = (id: string, eveSystemId: number) => ({ id, eveSystemId, name: id } as never);

describe('followPilotJump', () => {
  beforeEach(() => {
    useMapStore.setState((s) => ({ map: { ...s.map, systems: [sys('a', 31000001), sys('b', 31000002)] } }));
    useMapStore.getState().selectSystem('a');
    writeUserSetting(FOLLOW_ANY_JUMP, true);
  });

  it("selects the pilot's new system, as a jump", () => {
    followPilotJump(31000001, 31000002);
    expect(useMapStore.getState().selectedSystemId).toBe('b');
    expect(useMapStore.getState().selectViaJump).toBe(true);
  });

  it('leaves the selection when off, off the map, or not a move', () => {
    followPilotJump(31000001, 31000009);
    followPilotJump(31000002, 31000002);
    expect(useMapStore.getState().selectedSystemId).toBe('a');
    writeUserSetting(FOLLOW_ANY_JUMP, false);
    followPilotJump(31000001, 31000002);
    expect(useMapStore.getState().selectedSystemId).toBe('a');
  });

  it("doesn't pull the selection away while you type", () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    followPilotJump(31000001, 31000002);
    expect(useMapStore.getState().selectedSystemId).toBe('a');
    input.remove();
  });
});
