import type { Signature } from '../types';
import type { WormholeSpec } from '../hooks/useWormholeTypes';
import { whSizeClass, whSizeShort } from './wormholeSize';
import { whDestClass, isUnresolvedLeadsTo } from './whDest';

// Tokens the bookmark-name format understands. Also drives the legend shown
// next to the format setting.
export const BOOKMARK_TOKENS: { token: string; desc: string }[] = [
  { token: '{system}',      desc: 'System the signature is in (its alias if set), for sorting bookmark folders' },
  { token: '{chain}',       desc: 'Chain number of where it leads (5162), when the map numbers its chain' },
  { token: '{sig}',         desc: 'Full signature ID (ABC-123)' },
  { token: '{sig_letters}', desc: 'First 3 chars (ABC)' },
  { token: '{type}',        desc: 'Wormhole type code (D382)' },
  { token: '{dest_type}',   desc: 'Destination class (C5, HS)' },
  { token: '{leads_to}',    desc: 'Leads to — pinned system (its alias if set) or class (J110555)' },
  { token: '{size}',        desc: 'Hole size (S / M / L / XL)' },
  { token: '{mass}',        desc: 'Total mass in billions (3.0)' },
  { token: '{age}',         desc: 'Hours since first seen (2h)' },
  { token: '{name}',        desc: 'Signature name' },
  { token: '{notes}',       desc: 'Signature notes' },
];

// No {age} by default: you bookmark a hole the moment it's scanned, so a
// created-at age is always ~0h at copy time. It stays an available token for
// anyone who wants it, just not in the default.
export const DEFAULT_BOOKMARK_FORMAT = '{sig} {dest_type} {size}';

// Personal format for K162s only: many pilots name the outbound side of a hole
// differently from the holes they scan down. Empty (the default) means a K162
// uses the wormhole format like any other hole.
export const K162_BOOKMARK_FORMAT_KEY = 'nexum.sig.k162BookmarkFormat';

/**
 * The format to copy a wormhole sig's bookmark with. A map's shared format is
 * a policy for everyone on it, so it wins outright; otherwise a K162 takes the
 * pilot's K162 format when they've set one, and every other hole (or a K162
 * with no K162 format) takes their wormhole format.
 */
export function wormholeBookmarkFormat(
  sig: Pick<Signature, 'whType'>,
  mapFormat: string | null | undefined,
  userFormat: string,
  userK162Format: string | null | undefined,
): string {
  if (mapFormat && mapFormat.trim()) return mapFormat;
  if ((sig.whType ?? '').trim().toUpperCase() === 'K162' && userK162Format && userK162Format.trim()) {
    return userK162Format;
  }
  return userFormat;
}

// Per-jump mass -> short size letter. Reuses the canonical classifier in
// wormholeSize.ts so the bookmark {size} can never drift from the connection
// panel (it used to have its own off-by-one `<=` thresholds — a 62M/375M/1B
// hole is M/L/XL, not S/M/L). 0 (unknown, e.g. an un-typed K162) yields no letter.
function sizeLetter(jumpMassKg: number): string {
  const cls = whSizeClass(jumpMassKg);
  return cls ? whSizeShort(cls) : '';
}

// Matches the longest tokens first so {sig_letters} isn't eaten by {sig}.
const TOKEN_RE = /\{system\}|\{chain\}|\{sig_letters\}|\{sig\}|\{type\}|\{dest_type\}|\{leads_to\}|\{size\}|\{mass\}|\{age\}|\{name\}|\{notes\}/g;

/**
 * Build an in-game bookmark name for a wormhole signature from a token format
 * string. Unfillable tokens collapse to empty and surrounding whitespace is
 * squeezed, so a partially-known sig still yields a tidy, paste-ready name.
 */
/** A map system as the {system} token names it: its alias if set, else its name. */
export function bookmarkSystemName(sys: { name?: string | null; alias?: string | null } | null | undefined): string {
  return sys?.alias?.trim() || sys?.name?.trim() || '';
}

export function formatBookmarkName(
  format: string,
  sig: Signature,
  whTypes: Record<string, WormholeSpec> = {},
  now: number = Date.now(),
  /** A system's class by name. Lets {dest_type} stay filled once a hole has
   *  been jumped and its leads-to is a real system rather than a band. */
  classOfSystem?: (name: string) => string | null | undefined,
  /** A system's alias on this map by name, if it has one. {leads_to} names a
   *  pinned system the way the pilot calls it; everything else keeps the real
   *  name (the class lookup above needs it). */
  aliasOfSystem?: (name: string) => string | null | undefined,
  /** The chain number of where the hole leads (utils/chainNumber.ts), or ''. */
  chain = '',
  /** The system the sig is in, as {system}: its alias if set, else its name. */
  system = '',
): string {
  // The full wormhole catalog (useWormholeTypes) keyed by type code — the small
  // static map only covers k-space statics, so most holes (e.g. A641) miss it.
  const wh   = sig.whType ? whTypes[sig.whType] : undefined;
  // {dest_type} is the destination CLASS; {leads_to} carries the raw leads-to —
  // a pinned system (J110555) or the class/band the user set.
  const leadsToRaw = (sig.whLeadsTo ?? '').trim();
  const leadsTo    = leadsToRaw.toLowerCase() === 'unknown' ? '' : leadsToRaw;
  const destClass  = whDestClass(sig.whType, whTypes);
  // Three ways to know where a hole goes, in order of confidence:
  //   1. the wormhole type says so outright (D364 -> C2);
  //   2. it doesn't (K162), but the leads-to is still the band it was scanned
  //      as ("C1-C3");
  //   3. it doesn't, and the leads-to is now the system it turned out to be —
  //      so look that system's class up.
  // Without (3), jumping a K162 and re-copying its bookmark silently dropped
  // the class it had before the jump, which is exactly when it is best known.
  const destType   = destClass
    ?? (isUnresolvedLeadsTo(leadsTo) ? leadsTo : (classOfSystem?.(leadsTo) || ''));
  const ageH = sig.createdAt
    ? Math.max(0, Math.floor((now - new Date(sig.createdAt).getTime()) / 3_600_000))
    : null;

  const subs: Record<string, string> = {
    '{system}':      system,
    '{chain}':       chain,
    '{sig}':         sig.sigId ?? '',
    '{sig_letters}': (sig.sigId ?? '').slice(0, 3).toUpperCase(),
    '{type}':        sig.whType ?? '',
    '{dest_type}':   destType,
    '{leads_to}':    (leadsTo && aliasOfSystem?.(leadsTo)?.trim()) || leadsTo,
    // The size someone logged (the sig picker, or the connection once jumped;
    // callers pass it as sig.whSize) wins over the size the type implies.
    '{size}':        sig.whSize ? whSizeShort(sig.whSize) : wh ? sizeLetter(wh.maxJumpMass) : '',
    '{mass}':        wh && wh.totalMass ? String(Number((wh.totalMass / 1_000_000_000).toFixed(1))) : '',
    '{age}':         ageH != null ? `${ageH}h` : '',
    '{name}':        sig.name ?? '',
    '{notes}':       sig.notes ?? '',
  };

  return format.replace(TOKEN_RE, (m) => subs[m] ?? '').trim().replace(/\s+/g, ' ');
}

// ── Relic / data / gas site bookmarks ────────────────────────────────────────
// Non-wormhole sites (relic, data, gas) share ONE "site" format — none of the
// wormhole-specific tokens ({dest_type}, {size}, {mass}, {leads_to}) apply, so
// the available set is the type-agnostic tokens plus a {type} that resolves to
// the site kind (Relic / Data / Gas). Resolution + storage mirror the wormhole
// format exactly: map-wide default overrides the personal setting overrides the
// builtin below.
export const SITE_BOOKMARK_TOKENS: { token: string; desc: string }[] = [
  { token: '{system}',      desc: 'System the site is in (its alias if set), for sorting bookmark folders' },
  { token: '{sig}',         desc: 'Full signature ID (ABC-123)' },
  { token: '{sig_letters}', desc: 'First 3 chars (ABC)' },
  { token: '{type}',        desc: 'Site kind (Relic / Data / Gas)' },
  { token: '{name}',        desc: 'Site name' },
  { token: '{notes}',       desc: 'Signature notes' },
  { token: '{age}',         desc: 'Hours since first seen (2h)' },
];

export const DEFAULT_SITE_BOOKMARK_FORMAT = '{type} {sig} {name}';

const SITE_TOKEN_RE = /\{system\}|\{sig_letters\}|\{sig\}|\{type\}|\{name\}|\{notes\}|\{age\}/g;

/**
 * In-game bookmark name for a relic/data/gas site signature. Same squeeze rules
 * as the wormhole formatter — unfillable tokens collapse and whitespace is
 * normalised — so a partially-scanned site still yields a tidy name.
 */
export function formatSiteBookmarkName(
  format: string,
  sig: Signature,
  now: number = Date.now(),
  /** The system the sig is in, as {system}: its alias if set, else its name. */
  system = '',
): string {
  const ageH = sig.createdAt
    ? Math.max(0, Math.floor((now - new Date(sig.createdAt).getTime()) / 3_600_000))
    : null;
  const type = sig.sigType ? sig.sigType.charAt(0).toUpperCase() + sig.sigType.slice(1) : '';

  const subs: Record<string, string> = {
    '{system}':      system,
    '{sig}':         sig.sigId ?? '',
    '{sig_letters}': (sig.sigId ?? '').slice(0, 3).toUpperCase(),
    '{type}':        type,
    '{name}':        sig.name ?? '',
    '{notes}':       sig.notes ?? '',
    '{age}':         ageH != null ? `${ageH}h` : '',
  };

  return format.replace(SITE_TOKEN_RE, (m) => subs[m] ?? '').trim().replace(/\s+/g, ' ');
}
