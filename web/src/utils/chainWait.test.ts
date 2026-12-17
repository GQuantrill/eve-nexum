import { describe, it, expect, vi, beforeEach } from 'vitest';

// The server defers the arrival's number until the hole jumped is known.
const post = vi.fn();
vi.mock('../api/client', () => ({ api: (...a: unknown[]) => post(...a) }));

const { useMapStore } = await import('../store/mapStore');
const { requestChainNumber, noteChainWait, settleChainNumber, useChainWait } = await import('./chainNumber');

const flush = () => new Promise((r) => setTimeout(r, 0));
const jump = {
  mapId: 'm1', fromMapSystemId: 'one', toMapSystemId: 'arr',
  toEveSystemId: 31000001, toClass: 'C3', toName: 'J100001', connId: 'c1',
};
const arrLabel = () => useMapStore.getState().map.systems.find((s) => s.id === 'arr')?.chainLabel;

describe('a number waiting on which hole was jumped', () => {
  beforeEach(() => {
    post.mockReset();
    useChainWait.setState({ waits: {} });
    useMapStore.setState((s) => ({
      map: {
        ...s.map, id: 'm1', chainNumbering: true,
        systems: [{ id: 'one', chainLabel: '1' }, { id: 'arr', chainLabel: null }] as never,
        connections: [{ id: 'c1', connectionType: 'standard' }] as never,
      },
    }));
  });

  it('is remembered until answered, then numbered', async () => {
    post.mockResolvedValueOnce({ chainLabel: null, deferred: true })
      .mockResolvedValueOnce({ chainLabel: '13' });
    requestChainNumber('m1', 'one', 'arr', 'c1');
    await flush();

    noteChainWait(jump);
    expect(useChainWait.getState().waits.arr).toEqual(jump);
    expect(JSON.parse(sessionStorage.getItem('nexum.chainWait') ?? '{}').arr).toEqual(jump);

    settleChainNumber('arr'); // the pilot answered
    await flush(); await flush();
    expect(useChainWait.getState().waits.arr).toBeUndefined();
    expect(arrLabel()).toBe('13');
  });

  it('after a reload, an answer asks the server for the number directly', async () => {
    useChainWait.setState({ waits: { arr: jump } }); // restored from the session
    post.mockResolvedValueOnce({ chainLabel: '13' });
    settleChainNumber('arr');
    await flush(); await flush();
    expect(post).toHaveBeenCalledWith('/api/maps/m1/systems/arr/chain-number',
      { method: 'POST', body: JSON.stringify({ fromSystemId: 'one', settle: true }) });
    expect(useChainWait.getState().waits.arr).toBeUndefined();
    expect(arrLabel()).toBe('13');
  });

  it('is not remembered once nothing is waiting', () => {
    noteChainWait({ ...jump, toMapSystemId: 'nobody' });
    expect(useChainWait.getState().waits.nobody).toBeUndefined();
  });
});
