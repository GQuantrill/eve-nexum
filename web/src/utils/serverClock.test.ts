import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { noteServerDate, serverNow, resetServerClock } from './serverClock';

describe('serverClock', () => {
  beforeEach(() => { resetServerClock(); vi.useFakeTimers(); vi.setSystemTime(1_000_000_000_000); });
  afterEach(() => vi.useRealTimers());

  it('runs on the local clock until a server answer is seen', () => {
    expect(serverNow()).toBe(1_000_000_000_000);
  });

  it('follows the server when the local clock is out', () => {
    const local = Date.now();
    // The server says it is 60s later (to the second), answering in 200ms.
    noteServerDate(new Date(local + 60_000).toUTCString(), local - 200, local);
    expect(Math.abs(serverNow() - (local + 60_000))).toBeLessThan(1_000);
  });

  it('takes the middle reading, so one slow answer does not throw it', () => {
    const local = Date.now();
    for (let i = 0; i < 4; i++) noteServerDate(new Date(local + 30_000).toUTCString(), local - 100, local);
    noteServerDate(new Date(local + 300_000).toUTCString(), local - 100, local);
    expect(Math.abs(serverNow() - (local + 30_000))).toBeLessThan(1_000);
  });

  it('ignores missing or bad dates and very slow answers', () => {
    const local = Date.now();
    noteServerDate(null, local, local);
    noteServerDate('soon', local, local);
    noteServerDate(new Date(local + 60_000).toUTCString(), local - 20_000, local);
    expect(serverNow()).toBe(local);
  });
});
