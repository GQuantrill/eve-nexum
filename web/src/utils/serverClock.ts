// The server's clock, as seen from here. Timers that several pilots watch at
// once (the roll plan's polarization clocks) run on it, so a pilot whose own
// clock is a minute out still sees the same countdown as everyone else.
//
// Every API answer carries a Date header: the server's time, to the second,
// at some moment between sending the request and getting the answer. The
// middle of that window, plus half a second for the cut-off fraction, gives
// one reading of the difference; the median of the last few smooths out slow
// answers.

const KEEP = 9;
const readings: number[] = [];
let offset = 0;

export function noteServerDate(dateHeader: string | null, sentAt: number, receivedAt: number): void {
  if (!dateHeader) return;
  const server = Date.parse(dateHeader);
  if (Number.isNaN(server) || receivedAt < sentAt || receivedAt - sentAt > 10_000) return;
  readings.push(server + 500 - (sentAt + receivedAt) / 2);
  if (readings.length > KEEP) readings.shift();
  const sorted = [...readings].sort((a, b) => a - b);
  offset = Math.round(sorted[Math.floor(sorted.length / 2)]);
}

/** Now, on the server's clock (ms). */
export function serverNow(): number {
  return Date.now() + offset;
}

/** For tests. */
export function resetServerClock(): void {
  readings.length = 0;
  offset = 0;
}
