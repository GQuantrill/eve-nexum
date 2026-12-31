# New map tools: plan

**Status (2026-12-31): all seven built on feat/map-tools, to ship together as v6.31.0.**

Seven tools, built in an order where each one lays ground for the next. All of
them live in the clean layout's map tools (sidebar) or the Content filter, and
work in Classic too.

## Shared ground

- `utils/chainReach.ts`: the chain as a graph, which links a given ship (or a
  given moment) can use, and what is reachable from a system through them.
  Used by 1, 2 and 3.
- The map's fade mechanism (the J/K-space view): systems and links that don't
  matter right now fade back; nothing moves or is hidden. Used by 1, 3 and 5.

## Order

1. **Ship-size view** (Content filter, "Ship"). Pick a hull: Frigate /
   destroyer, Cruiser / battlecruiser, Battleship, Freighter, Capital. Links
   that hull can't use fade, and so do systems it can't reach from where you
   are. Session-only, like the J/K view.
   - Wormholes by their size (S/M/L/XL). Capital needs a hole whose type allows
     capitals (2B per jump) when the type is known.
   - Stargates and jump bridges: everything but capitals. Cyno links: capitals
     and freighters (jump freighters) only.
   - Broken (collapsed) links pass nothing.
2. **Fleet transit check** ("Can we get through?"). A destination and a list
   of ships (hull picks or pasted fits, as the roll planner reads them). The
   route that every ship fits, with the mass each hole has left
   (mass status + recorded jumps) against the fleet's total, both ways if it
   is a round trip. Warns before a hole would crit or collapse.
3. **Chain collapse forecast.** A slider (now, +1h, +4h, +12h): links whose
   hole will have died by then fade, and so does what you'd be cut off from.
   Names the exits you lose and the next-best one.
4. **Missing statics.** Per wormhole system, which statics nobody has found yet
   (no connection or sig of that type). A chain-wide list: what's left to scan.
5. **Scan staleness view** (Content filter). Systems coloured by how long ago
   they were last scanned.
6. **Map notes and drawings.** Sticky notes, arrows and shaded areas on the
   map, shared live with everyone on it, with who and when. New table, map
   history entries, and the map's roles decide who may add.
7. **History replay.** A time slider over the map history (kept 30 days) that
   plays the chain back: systems and links appearing and going.

Each ships on its own once done, in 10 languages, with a help topic.
