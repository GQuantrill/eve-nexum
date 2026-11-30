import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { streamMapEvents, closeStreamsForUser } from './mapStream.js';

function open(userId: number) {
  const req = Object.assign(new EventEmitter(), { session: {}, apiAuth: undefined }) as unknown as Request;
  let ended = false;
  const res = {
    set: () => res, flushHeaders: () => {}, write: () => true,
    end: () => { ended = true; (req as unknown as EventEmitter).emit('close'); },
  } as unknown as Response;
  streamMapEvents(req, res, '00000000-0000-0000-0000-000000000001', userId);
  return { isEnded: () => ended };
}

describe('live map streams', () => {
  it('are closed when the user loses access', () => {
    // Access is checked when a stream opens; a blocked user kept receiving edits.
    const a = open(501), b = open(501), other = open(502);
    expect(closeStreamsForUser(501)).toBe(2);
    expect(a.isEnded() && b.isEnded()).toBe(true);
    expect(other.isEnded()).toBe(false);
    expect(closeStreamsForUser(501)).toBe(0);
    closeStreamsForUser(502);
  });

  it('are capped per user, oldest closed first', () => {
    const streams = Array.from({ length: 21 }, () => open(503));
    expect(streams[0].isEnded()).toBe(true);
    expect(streams.slice(1).every((s) => !s.isEnded())).toBe(true);
    expect(closeStreamsForUser(503)).toBe(20);
  });
});
