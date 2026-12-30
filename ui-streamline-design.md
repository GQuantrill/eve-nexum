# Streamlined options: inventory and plan

Branch: feat/ui-streamline. Status: plan for review, nothing built yet.

## The problem

The sidebar holds four kinds of thing in one accordion of 22 sections, and the
Settings window holds more of the first kind:

- P  your own preferences (only you see the effect)
- M  this map's settings (everyone on the map gets them; owners/editors set them)
- T  tools you use to do something (lists, actions, live data)
- A  admin of the map (share, audit, merge, import/export)

So related options sit apart, and nothing tells you where to look. Examples:
your placement direction is in Settings but the map's layout is in the
sidebar's Map Controls; your bookmark formats are in Settings but the map's
format and L+1 are in the sidebar; Route is all preferences but sits with the
tools; Stale System Fade is a view preference with its own section.

## Inventory (today)

Sidebar sections, in order, with the kind of each option:

| Section | Options | Kind |
|---|---|---|
| Map Controls | Map colours, Expire far gate links, Remove old signatures, Map layout + Auto-redraw | M |
| | Re-centre on jump, Follow anyone's jumps, Re-centre on select, Invert zoom, Route links around systems | P |
| | Sync system data with other maps (corp/alliance policy) | M |
| | Sync system data across my maps | P |
| System Options | Panel layout, Panel columns, Compact, Uniform size, Show static WHs, Show undived WHs, Show region borders, Easy connect | P |
| | Custom intel tags | P |
| Content Filter | Show: signatures / anomalies / wormholes / unexplored, site name contains | P (a view filter) |
| Connections | Style, Thickness, Connection info, Sig IDs on links | P |
| | Optimize connections, Spread nodes, Reclassify gates, Tidy layout, Untangle | T |
| | Remove collapsed wormholes (lazy sweep) | M |
| | Flag presets | P |
| | Bookmarks (map format, L+1, clear/restore) | M |
| Tracking | Don't track K-space (corp/alliance policy) | M |
| | Don't track K-space, Hide my presence | P |
| Route | Preference, Strictness, Thera / Turnur / chain / Ansiblex, Avoid EOL, Avoid list, Destination goes to | P |
| Jump Range | Ship, range rings | T |
| Proximity Alerts | Threshold | P |
| Notifications | Browser permission; Desktop / Sound grid (7 events); Intel sound; Alert on exits of; Which kills; Sounds; Volume | P |
| Announcer | Enable, voice, volume, events | P |
| Activity | Combine graph; Jumps / Ship / Pod / NPC kills / NPC delta | T |
| Fleet | Show fleet members, Show my characters | T |
| Stale System Fade | Threshold | P |
| Import / Export | Import JSON / Wanderer / Pathfinder / Tripwire / CSV, Export JSON / PNG | A |
| | Your settings: export / import | P |
| Merge Maps | | A |
| Live Map Broadcast | | A |
| Share Map | | A |
| Audit Log | | A |

Settings window tabs (all P):

| Tab | Options |
|---|---|
| Map Options | Grid, Snap to grid, Grid style, Push apart on drop, Minimap + position, New system placement, Placement pattern, Place by star-map position |
| Appearance | Font size, Density, Colour theme, Show map colours, Seasonal, Colour vision, Home outline, You-are-here pulse, Corp/alliance background, Background picture + fit + darken, Appearance code |
| Bookmarks | Wormhole format, K162 format, Copy after jump, Site format |
| Confirmations | Confirm deletes, Delete/Backspace, Scan mismatch |
| Shortcuts | (reference list) |

Toolbar: map switcher (new / copy / delete / leave / hidden maps), system and
link counts, WH type reference, Kill log, Jump planner, D-scan, Heatmap menu,
Chain exits, Map options (opens the sidebar), status lights, character, Admin,
User stats, Discord, Settings, Track jumps, language, API keys, sign out,
drag-to-reorder.

## The new layout

Three places, each with one job. The left panel is unchanged.

### 1. Settings (you): one window, categories down the side, search on top

| Category | From |
|---|---|
| Map view | Grid, snap, grid style, push apart, minimap; re-centre on jump / select, follow anyone, invert zoom; connection style, thickness, info, sig IDs on links, route links around systems; show static / undived WHs, region borders, uniform size, compact, easy connect; stale system fade |
| New systems & tracking | Placement direction, pattern, place by star-map; don't track K-space; hide my presence; sync across my maps |
| Appearance | As today |
| System panel | Panel layout, columns; custom intel tags |
| Signatures & bookmarks | Your bookmark formats, copy after jump; flag presets |
| Alerts & sounds | Proximity threshold; notifications grid, intel sound, exits, kills, sounds, volume; announcer |
| Routes | Everything in today's Route section |
| Confirmations | As today |
| Shortcuts | As today |
| Your settings | Export / import settings |

Each category shows the common options first and folds the rest under
"More options". Search covers everything, folded or not.

### 2. Map settings (this map): owners and editors, marked "applies to everyone on this map"

| Category | From |
|---|---|
| Look & layout | Map colours, map layout + auto-redraw |
| Signatures & bookmarks | Map bookmark formats, L+1 + clear / restore, remove old signatures |
| Links | Expire far gate links, remove collapsed wormholes |
| Corp / alliance policy | Don't track K-space, sync with other maps |
| Sharing | Live broadcast, share map |
| Data | Import, export, merge maps, audit log |

Opened from the map switcher's menu (next to Copy / Delete this map) and from
a gear on the sidebar. Pilots who can't change a setting see it read-only, so
they know why the map behaves as it does.

### 3. Sidebar (tools only)

Content filter, Tidy tools (optimize, spread, reclassify, tidy, untangle),
Jump range, Activity, Fleet. Five short sections instead of 22.

### Settings next to what they change

A small gear where the setting matters, opening Settings at that category:
signatures panel -> Signatures & bookmarks; alert / announcer controls -> Alerts
& sounds; route planner -> Routes; map switcher -> Map settings. One window,
many doors.

### Toolbar

- Tool buttons (WH types, Kill log, Jump planner, D-scan, Heatmap, Chain exits)
  stay, but can be grouped under one "Tools" menu for pilots who want a
  shorter bar.
- "Map options" becomes "Tools" (opens the slimmer sidebar); "Map settings"
  is added to the map switcher menu.
- Cmd/Ctrl+K finds settings and actions as well as systems.

## Classic and new

- One personal setting, `nexum.ui.layout` = `classic` | `new`, synced.
  Switch in Settings (top) in both layouts.
- New pilots (first seen after the release) start in new. Existing pilots
  stay in classic and get a one-time "Try the new layout" note; one click
  back.
- Both layouts are built from the same pieces: every setting becomes one
  small component listed once in a registry (id, P/M, category, basic or
  more, search words). Classic places them as today; new places them by
  category. A feature added later is added once and shows in both.
- The registry also drives search (no more reading the page) and lets help
  pages and Cmd+K link straight to a setting.

## Order of work

1. This inventory, agreed.
2. Registry + pull each setting into its own piece. No visible change, ships
   on its own.
3. New Settings and Map settings windows, behind the switch (default classic
   for everyone while testing on QA).
4. Slim sidebar, gears next to panels, Cmd+K settings, toolbar grouping.
5. New pilots default to new; "try it" note for everyone else. Help and tour
   updated for both layouts.

## Decisions (2026-12-30)

- Existing pilots stay in classic and get a one-time note inviting them to
  try the new layout, with the switch right there.
- Pilots who can't change a map setting see it read-only, with the reason
  (for example "Only the map's owner can change this").
- In the new layout the toolbar's tool buttons (WH types, Kill log, Jump
  planner, D-scan, Heatmap, Chain exits) are grouped under one Tools menu.

## Progress

- Step 2 done: settings in web/src/settings/pieces, listed in
  settings/registry.ts; classic DOM checked identical.
- Step 3 done: settings/SettingsWindows.tsx (Settings and Map settings,
  categories down the side, "More options" fold, search incl. registry
  keywords via data-filter-keywords). Switch `nexum.ui.layout` (synced) at the
  top of Settings in both layouts, default classic. Map settings opens from
  the map switcher menu (new layout) and from Settings; locked settings are a
  disabled fieldset (settings/locked.tsx) with who can change them on top.
- Step 4 done (new layout only): sidebar = Settings / Map settings buttons +
  Content filter, Tidy the map, Jump range, Activity, Fleet. Toolbar: WH types,
  Kill log, Jump planner, D-scan under a Tools menu (ToolsMenu.tsx); Heatmap
  and Chain exits stay out as they show live state (on / exit count). Gear on
  the signatures panel opens Signatures & bookmarks. Cmd/Ctrl+K also finds
  settings (registry `label`) and tools (utils/toolEvents.ts); a setting
  opens its window at its category with the search filled in. No gear on the
  Route planner: it is in the left panel, which stays as it is for now.
- Step 5 done: a pilot with no layout chosen gets one decided once
  (settings/LayoutNote.tsx, defaultLayoutFor): new if the account is under
  NEW_PILOT_DAYS old and hasn't taken the tour, else classic plus a one-time
  "Try the new layout" note (nexum.ui.layoutNoteSeen, synced; the switch
  answers it too). Tour stops carry `layout`; the new layout gets Settings,
  Tools menu, Map tools and Search stops of its own. Help topic #uiLayout.
