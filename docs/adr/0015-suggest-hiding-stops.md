# Spread hiding stops across the border

On Saturday, December 26, 2026, the Small border contains 2,157 stops with scheduled drop-offs. The size guide suggests at most 100. Adding entire bus lines spends much of that allowance on nearby stops with overlapping hiding zones.

The first version chose stops by scheduled trips. A stop that no sampled trip reached could never make the list, and the picks bunched along the lines near those trips. The teams want open travel and finishes across the whole board, so **Suggest stops** now picks by distance. The trip-based lists remain as choices.

## What the teams share

Under the Denver house rule, hiders must reach a listed stop before hiding time ends. They may walk, run or take any RTD route. They can board, transfer or get off at stops outside the border or off the list.

Each planned date has its own hours, service and list. The planner searches each date separately, and someone reviews the result before it is saved. The [plan model](../../src/live/plan.ts) receives the reviewed stops by ID and checks each one against that date's schedule, border, lines and exclusions. It rejects the whole list if one stop isn't eligible. A game without suggestions uses every eligible stop on each date.

When only the hours change on a spaced day, the editor opens the saved board by its versioned key. It keeps the reviewed stops, including hand edits, if the date and schedule still match. The host can change the date while the board loads. Reviewing the original date waits for the saved stops, with a retry if needed. A different date or RTD schedule version requires a fresh list.

Hiders can start a round on any planned date. At the start, the Worker checks that the approved stops still qualify. It never runs the suggestion algorithm on behalf of the players. If the schedule changes, either team can review a fresh list in **Game** and save the date again. The round keeps its original list until the teams swap roles, even if someone edits the dates during play.

Both teams can see the meeting stop, dates, hours, suggestion settings and saved lists. Searches and unsaved lists stay on the phone. A spaced list needs only the stop catalog. A trip-based list also downloads the [timetable](../denver-geography.md#travel-times). A public listing shows the game's name and whether it is waiting, playing or between rounds.

## When the host starts with a station

**Plan from start** checks the day's network before applying a border. The host can review the reachable stops and a shorter list of suggested finishes. The initial limits of 45 for Small and 150 for Medium leave room to add stops without jumping straight to the top of the guide.

The [border planner](../../src/live/setup/propose-border.ts) draws around the start and the shortlisted stops. It sets aside isolated stops if enough nearby stops remain to meet the size guide. It makes room for the zones and road snapping, with a cap so a wide radius can't consume the board. If the outline exceeds the area guide, it adds stops from the middle of the group outwards, keeping the start inside. It tries the same centerlines as the drawing tool and falls back to the plain outline if snapping cuts into the protected area.

The planner picks again inside the new border, reusing the travel times. This fills openings left by stops outside the outline. **All in reach** still shows where a hider can get, including places outside the border or off the selected lines.

The host can edit the proposal like a drawn border. The approved game saves the same ring and per-day stop lists as a manual setup. Later dates and **Suggest again** use that shared border. **Suggest again** opens on the spaced default, and later dates keep the plan's own method.

## How the planner picks stops

Candidates are stops inside the border with a scheduled drop-off that date, minus any the host excluded. The host can narrow them to the selected lines. Travel still uses every line. Each list saves its method as `start` in the suggestion settings, so later dates and edited days use the same one. Games saved as `fixed` or `varied` still work.

### Spaced Rail + Bus

This is the default, saved as `spaced`. The [spacing selector](../../src/live/setup/spacing.ts) takes the candidates, the stops added by hand, the free slots and the zone radius. It never sees a start, a time or a trip.

1. Stops added by hand come first. They use up slots, and new picks keep their distance from them.
2. Rail stations follow, most lines with a drop-off that date first, then by ID. A station closer than two zone radii to a chosen stop waits.
3. Every remaining stop then competes for the remaining slots. The selector finds the widest gap, meaning the longest distance from any stop to its nearest chosen stop. Among stops with at least 90% of that gap, it takes rail first, then more lines, then the wider gap, then the lower ID.

A board with no rail and no stops added by hand starts at the stop with the most lines. Reordering the source data leaves the picks unchanged.

The 90% share trades a little spacing for better service. Spacing alone kept only 2 rail stations on the Small board for December 26, 2026.

Distances are straight lines between points on the WGS84 ellipsoid. They match a UTM zone 13N projection for all 1,200 reviewed picks, in order. The spherical distance that the game uses swapped up to 10 of the 500 Medium picks. It still decides zones and answers.

A new start, hiding time or set of hours leaves a spaced list current. A new date, border, route choice or zone radius makes it out of date.

### Lists based on trips

- **One start** leaves the chosen stop at the start of the date's hours. A stop must be reachable from that departure to make the list. The estimate includes a [final run](../denver-geography.md#reach) from a scheduled drop-off. If more stops qualify than the limit allows, the planner also scores departures 5, 10 and 15 minutes later, as long as they fall within the hours. The first departure counts twice.
- **Different starts** samples up to 16 places spread across the candidates. It favors rail stations and places with more lines nearby. Each place gets one departure in each half of the date's hours. A stop must be reachable on at least one of these trips.

A search without hours uses the departure time the host enters for one start. For different starts, it samples 9 a.m. to 12:30 p.m. and 1:15 to 4:45 p.m.

The [selector](../../src/live/setup/suggest.ts) fills the list with reachable rail stations first, then bus stops. With different starts, it gives priority to trips that have no destination yet. It then picks the stop that adds the most new hiding area across the sampled trips. It estimates area on a grid with four cells per zone radius, clipped to the border.

With different starts, a stop within 350 meters of at least three lines gets 25% more weight. The next hiders may have more ways to leave after a catch there.

## What the default changed

These counts are for Saturday, December 26, 2026, with the preset borders and every line. The Small list has 100 stops and the Medium list has 500. A zone counts as overlapping once, however many others it overlaps. The gap is each listed stop's distance to its nearest listed neighbor. The last column counts stops with a modeled trip from Union Station at 10 a.m., including a possible final run. Small allows 30 minutes and Medium allows 60.

| Board  | List              | Rail stops | Overlapping zones | Median gap | From Union |
| ------ | ----------------- | ---------: | ----------------: | ---------: | ---------: |
| Small  | One start         |         23 |                92 |    0.35 mi |        100 |
| Small  | Different starts  |         31 |                62 |    0.44 mi |         54 |
| Small  | Spaced Rail + Bus |         28 |                 0 |    0.86 mi |         32 |
| Medium | One start         |         58 |               393 |    0.42 mi |        500 |
| Medium | Different starts  |         62 |               349 |    0.43 mi |        402 |
| Medium | Spaced Rail + Bus |         58 |                 0 |    0.67 mi |        283 |

The two spaced lists have no overlapping zones on these boards. Fewer of their stops are in reach from Union at 10 a.m. Keeping every rail station costs a few overlaps, and spacing alone drops most rail.

## What a suggested list can't promise

- A **Spaced Rail + Bus** list says nothing about travel. A stop on it can be hard to reach, or have no drop-off during the hours. **Reach** gives an estimate, and it leaves the list alone.
- The selector takes the best next stop each time. Another combination could cover more area. Zones can still overlap, especially with a small border, a large radius or hand-picked stops.
- A **One start** list is checked from the start of the hours. Stops can drop out of reach when a round begins later. From Union Station on December 26, 2026, a 100-stop list for the Small preset at 10 a.m. has 34 stops in reach at all 120 departure minutes before noon, including final runs.
- A stop from **Different starts** may be out of reach from your start or at your departure time.
- [Line frequency and reach](../denver-geography.md#line-frequency-and-reach) show how service varies during the hours. Check reach from the actual meeting stop.
- A short or empty list can come from sparse service, a short hiding time, a narrow border or the line filter. A trip-based list never fills the limit with stops it couldn't reach.
- Stops added by hand count toward the limit. Trip-based lists don't check whether a trip reaches them.
- A catch far from frequent service can leave the next hiders with few options. Teams can agree to restart at a transfer station.
