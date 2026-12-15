import { describe, it, expect } from 'vitest';
import { formatBookmarkName, formatSiteBookmarkName, bookmarkSystemName, DEFAULT_BOOKMARK_FORMAT, wormholeBookmarkFormat } from './signatureBookmark';
import type { Signature } from '../types';

const sig = (over: Partial<Signature> = {}): Signature => ({
  id: 'row-1', sigId: 'ABC-123', sigType: 'wormhole',
  whType: null, whLeadsTo: null, name: '', notes: '', createdAt: null,
  ...over,
} as Signature);

// A C2 hole and a frigate hole, enough for the dest/size tokens.
const WH_TYPES = {
  D364: { dest: 'c2', maxJumpMass: 300_000_000, totalMass: 1_000_000_000 },
  E175: { dest: 'c4', maxJumpMass: 62_000_000,  totalMass: 750_000_000 },
} as never;

describe('formatBookmarkName {dest_type}', () => {
  it('takes the class from the wormhole type when it has one', () => {
    expect(formatBookmarkName('{dest_type}', sig({ whType: 'D364' }), WH_TYPES)).toBe('C2');
  });

  it('falls back to the leads-to while it is still a band', () => {
    // A K162 has no destination of its own, so the band it was scanned as is
    // all anyone knows.
    expect(formatBookmarkName('{dest_type}', sig({ whType: 'K162', whLeadsTo: 'C1-C3' }), WH_TYPES)).toBe('C1-C3');
  });

  it('resolves the system class once the hole has been jumped', () => {
    // The reported bug: after jumping, leads-to becomes a real system and the
    // token used to empty out — losing the class exactly when it is known.
    const jumped = sig({ whType: 'K162', whLeadsTo: 'J110555' });
    expect(formatBookmarkName('{dest_type}', jumped, WH_TYPES)).toBe('');
    expect(formatBookmarkName('{dest_type}', jumped, WH_TYPES, Date.now(), () => 'C3')).toBe('C3');
  });

  it('matches the system name regardless of case or padding', () => {
    const lookup = (n: string) => (n === 'J110555' ? 'C3' : null);
    const jumped = sig({ whType: 'K162', whLeadsTo: '  j110555 ' });
    expect(formatBookmarkName('{dest_type}', jumped, WH_TYPES,
      Date.now(), (n) => lookup(n.trim().toUpperCase()))).toBe('C3');
  });

  it('leaves the token empty when the destination is off the map', () => {
    expect(formatBookmarkName('{dest_type}', sig({ whType: 'K162', whLeadsTo: 'J999999' }),
      WH_TYPES, Date.now(), () => null)).toBe('');
  });

  it('never overrides a type that states its own destination', () => {
    // D364 goes to C2 whatever system sits on the far side.
    expect(formatBookmarkName('{dest_type}', sig({ whType: 'D364', whLeadsTo: 'J110555' }),
      WH_TYPES, Date.now(), () => 'C5')).toBe('C2');
  });

  it('keeps the whole default format tidy either side of a jump', () => {
    const before = sig({ whType: 'K162', whLeadsTo: 'C1-C3' });
    const after  = sig({ whType: 'K162', whLeadsTo: 'J110555' });
    expect(formatBookmarkName(DEFAULT_BOOKMARK_FORMAT, before, WH_TYPES)).toBe('ABC-123 C1-C3');
    expect(formatBookmarkName(DEFAULT_BOOKMARK_FORMAT, after, WH_TYPES, Date.now(), () => 'C3'))
      .toBe('ABC-123 C3');
  });
});

describe('formatBookmarkName {leads_to}', () => {
  const jumped = sig({ whType: 'K162', whLeadsTo: 'J110555' });

  it('names a pinned system by its alias when it has one', () => {
    expect(formatBookmarkName('{sig} {leads_to}', jumped, WH_TYPES, Date.now(), undefined,
      (n) => (n === 'J110555' ? 'Home' : null))).toBe('ABC-123 Home');
  });

  it('falls back to the system name when there is no alias', () => {
    expect(formatBookmarkName('{leads_to}', jumped, WH_TYPES, Date.now(), undefined, () => null)).toBe('J110555');
    expect(formatBookmarkName('{leads_to}', jumped, WH_TYPES, Date.now(), undefined, () => '  ')).toBe('J110555');
  });

  it('still looks the class up by the real name', () => {
    const classOf = (n: string) => (n === 'J110555' ? 'C3' : null);
    expect(formatBookmarkName('{dest_type} {leads_to}', jumped, WH_TYPES, Date.now(), classOf, () => 'Home'))
      .toBe('C3 Home');
  });
});

describe('wormholeBookmarkFormat', () => {
  const WH = '{sig} {dest_type}';
  const OUT = 'OUT {sig_letters}';

  it('gives a K162 the K162 format when one is set', () => {
    expect(wormholeBookmarkFormat({ whType: 'K162' }, null, WH, OUT)).toBe(OUT);
    expect(wormholeBookmarkFormat({ whType: ' k162 ' }, '', WH, OUT)).toBe(OUT);
  });

  it('leaves every other hole on the wormhole format', () => {
    expect(wormholeBookmarkFormat({ whType: 'D382' }, null, WH, OUT)).toBe(WH);
    expect(wormholeBookmarkFormat({ whType: '' }, null, WH, OUT)).toBe(WH);
  });

  it('falls back to the wormhole format when the K162 format is empty', () => {
    expect(wormholeBookmarkFormat({ whType: 'K162' }, null, WH, '')).toBe(WH);
    expect(wormholeBookmarkFormat({ whType: 'K162' }, null, WH, '   ')).toBe(WH);
    expect(wormholeBookmarkFormat({ whType: 'K162' }, null, WH, undefined)).toBe(WH);
  });

  it("lets a map's shared format win for every hole, K162s included", () => {
    expect(wormholeBookmarkFormat({ whType: 'K162' }, 'MAP {sig}', WH, OUT)).toBe('MAP {sig}');
    expect(wormholeBookmarkFormat({ whType: 'K162' }, '  ', WH, OUT)).toBe(OUT);
  });
});

describe('{system}: the system the signature is in', () => {
  const sig = { id: '1', sigId: 'ABC-123', sigType: 'wormhole', whType: 'D382', whLeadsTo: 'C2', name: 'Unstable Wormhole' } as unknown as Signature;
  it('fills the wormhole format the way the request asked for', () => {
    expect(formatBookmarkName('{system} - WH {type} - {sig} ({dest_type}) [{leads_to}]', sig, {}, Date.now(), undefined, undefined, '', 'J123456'))
      .toBe('J123456 - WH D382 - ABC-123 (C2) [C2]');
  });
  it('fills the site format too', () => {
    const site = { ...sig, sigType: 'relic', name: 'Forgotten Frontier Quarantine Outpost' } as Signature;
    expect(formatSiteBookmarkName('{system} - {type} - {sig} {name}', site, Date.now(), 'Home'))
      .toBe('Home - Relic - ABC-123 Forgotten Frontier Quarantine Outpost');
  });
  it('names a system by its alias when it has one, else its name', () => {
    expect(bookmarkSystemName({ name: 'J123456', alias: ' Home ' })).toBe('Home');
    expect(bookmarkSystemName({ name: 'J123456', alias: '' })).toBe('J123456');
    expect(bookmarkSystemName(undefined)).toBe('');
  });
});
