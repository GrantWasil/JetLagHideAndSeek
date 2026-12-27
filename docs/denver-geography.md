# Denver map data

The live app uses a dated RTD schedule, Census boundaries, OpenStreetMap landmarks and Colorado Department of Transportation (CDOT) road lines. It loads each file from the same origin as the app. Place lookups run on the player's phone. Pan and zoom still request [OpenStreetMap tiles](https://operations.osmfoundation.org/policies/tiles/) for the visible area. A sent question can include the reference points the seeker chooses.

## Transit

[RTD's GTFS schedule](https://www.rtd-denver.com/open-records/open-spatial-information/gtfs) supplies [the local stop catalog](../public-live/live/denver-transit.json), subject to [RTD's terms](https://www.rtd-denver.com/open-records/open-spatial-information/gtfs-realtime-license-agreement). RTD retains the rights to its data. This app is independent of RTD. The schedule in this build runs from September 27, 2026 through March 27, 2027. The catalog records the original download URL, checksum, feed version and timezone.

- The service date uses Denver time. Weekday patterns, holiday exceptions and the [January 3 service change](https://www.rtd-denver.com/service-changes/final-january-27-service-changes) can change which lines and stops are available.
- To qualify, the stop center must be on or inside the border and accept a scheduled passenger drop-off on a selected line that day. RTD rail platforms with a common parent count as one station. Bus stops and gates keep separate stop IDs. Excluding one stop does not exclude another with the same name.
- For a shared-route question, the game compares all active lines serving the two eligible stops. The setup filter determines where a player may hide.
- When matching the nearest rail station, the app treats a difference of one meter or less as a tie. At Federal Boulevard and West 35th Avenue, the distances to Union Station and Ball Arena differ by about two centimeters. Either answer can leave a stop in play.
- The starter borders are examples. Small uses seven straight edges around 31 central stations. The closest station is about 503 m from the border. Medium uses the original [Denver area](adr/0001-denver-only-tuning.md). The app flags stops where a zone might extend beyond the border and leaves eligibility up to the group.

To refresh, review RTD's current terms, get the schedule ZIP and pass the actual download URL. Use the schedule that includes the dates you plan to play. The importer reads the local ZIP. To compare releases before replacing the catalog, write the first result to a temporary file.

```sh
python3 -I scripts/import-rtd.py "$RTD_ZIP" public-live/live/denver-transit.json --source-url "$RTD_URL"
python3 -I -B scripts/test_import_rtd.py
pnpm exec vitest run tests/live-transit.test.ts tests/live-board.test.ts
```

Check the selected routes, holiday service, station counts, both starter borders and the validity range against the new source before updating date-specific test expectations. Import the [travel times](#travel-times) and [line paths](#line-paths) from the same ZIP, because the app rejects files that don't match the catalog.

An active round keeps its board. When hiders start another round, the Worker rechecks the date they chose. If the catalog version or the board has changed, a player must review that date and save it again. Games created before play days were available keep their original board.

## Travel times

The [timetable files](../public-live/live/times/) come from the same ZIP as the stop catalog. [`timetable.ts`](../src/live/setup/timetable.ts) reads them on the phone to list the stops a hider can reach before the hiding time ends. A date loads `platforms.json` and the services that `serviceDay` returns, so Christmas loads `service-SU.json`. A search near midnight also loads the services of the previous or next date. Each file records the feed version and the ZIP checksum. The app rejects a file that doesn't match the loaded catalog.

`platforms.json` lists every stop and platform that a trip uses. Rows start with the platform ID, latitude and longitude. At a station, the fourth field identifies the hiding stop. Rail tracks share the station ID. A bus gate keeps its own stop ID and carries the station ID in a fifth field for transfers. Each service file groups trips with the same line, direction, stops and timing into a row of `[calls, starts, routeId, direction]`.

- `calls` holds three integers per stop. The first is the platform's position in `platforms.json` times 4, plus 1 for a scheduled pickup and 2 for a scheduled drop-off. The second is the seconds since the previous departure. The third is the seconds the vehicle waits.
- `starts` holds the first arrival of each trip in seconds after midnight. A time past 86,400 falls on the next calendar day.
- `routeId` is the line's ID in the stop catalog. The W Line is `103W`.
- `direction` is the trip's `direction_id` in RTD's schedule, either `0` or `1`. It is `null` if the schedule leaves it blank, but every trip in this schedule has one. The number has no compass meaning. On the W Line, `0` runs to Union Station and `1` runs toward Jeffco Government Center.

The app rejects a file if a row names a line that the catalog doesn't list. Files published before `routeId` and `direction` were added have rows of `[calls, starts]`. The app still uses them for travel times and reads both missing fields as `null`. [Line frequency](#line-frequency-and-reach) needs both fields and reports an error without them.

The estimate follows these rules.

- The hider rides up to three vehicles. Every trip in the schedule counts, including trips on unselected lines and outside the border.
- The first stop is within 450 m of the start, and the hider arrives 45 seconds before departure. Transfers can cover up to 300 m between separate stops or connect any two platforms that RTD groups at one station. This includes the walk between light rail and the A Line at [Union Station](https://www.rtd-denver.com/open-records/reports-and-policies/facts-and-figures/denver-union-station). Allow 90 seconds plus the estimated walk for each change of vehicle, even within a station.
- Walking time uses the straight-line distance times 1.23 at 1.25 m/s. It ignores the street layout, so a river, rail yard or highway can make the real walk longer.
- By default, Reach counts a stop when a vehicle is scheduled to drop off there by the deadline. An optional [final run](../src/live/setup/final-run.ts) adds destinations after that last ride. The planner skips trips entirely on foot.
- Delays, cancellations and detours are not included. A transfer that works on the schedule can fail when the first vehicle runs late.
- Trips after midnight belong to the date they started on. A search that starts before 4 a.m. includes the previous date's last trips. The last one in this schedule ends at 3:09 a.m.
- A search includes the next date's trips when the hiding time after its latest departure can run past midnight.
- The schedule has no trips before its first date or after its last. Results can be too low just after midnight on the first date and close to midnight on the last.
- A stop counts only if the catalog lists a drop-off there on the game's date. The hider can still change vehicles at other stops.
- Neighboring dates are 24 hours apart. When the clocks change overnight, trips from the neighboring date can be an hour off.

To refresh, import the stop catalog first. Then use the same ZIP:

```sh
python3 -I scripts/import-timetable.py "$RTD_ZIP" public-live/live/denver-transit.json public-live/live/times
RTD_ZIP="$RTD_ZIP" python3 -I -B scripts/test_import_timetable.py
pnpm exec vitest run tests/live-timetable.test.ts
```

With `RTD_ZIP` set, the Python test rebuilds the files and compares them with the published ones. Update the reachable stop counts in `tests/live-timetable.test.ts` after you check the new schedule.

## Line paths

[`denver-lines.json`](../public-live/live/denver-lines.json) holds the scheduled paths of 131 RTD lines. It comes from the same ZIP as the stop catalog, so the same [RTD terms](#transit) apply. `loadLine` in [`lines.ts`](../src/live/lines.ts) downloads this one file on its first call and reuses it for every line. The request goes to the app's own origin and doesn't name the line, date or stop.

- `loadLine` returns the paths and stops for services that run on the game's date, including holiday exceptions and the January 3 change. It fails if the line doesn't run that day.
- Each distinct shape in the schedule stays a separate path, so directions, branches and short runs are never joined. The importer keeps each path within 3 m of RTD's shape, then rounds to five decimal places. The paths don't show detours or live vehicles.
- The stop list has every stop where the line is scheduled to pick up or drop off that day, inside or outside the border. It isn't in travel order. The stop catalog omits 22 stops that never have a scheduled drop-off. This file adds them to their lines, but nobody can hide there.
- The board for the round's date decides which stops are in the game. Answers then rule out stops on that board. A line stop that isn't on the board was never a hiding option, so don't count it as ruled out by a clue.
- The game, the catalog and this file must have the same feed version. The catalog and this file must also have the same ZIP checksum. Otherwise `loadLine` fails without returning a path, and the next call downloads the file again. After a refresh, a game from an earlier feed version keeps its board but can't load line paths.

To refresh, import the stop catalog first. Then run these commands with the same ZIP.

```sh
python3 -I scripts/import-lines.py "$RTD_ZIP" public-live/live/denver-transit.json public-live/live/denver-lines.json
RTD_ZIP="$RTD_ZIP" python3 -I -B scripts/test_import_lines.py
pnpm exec vitest run tests/live-lines.test.ts
```

The importer stops if the ZIP doesn't match the catalog or a trip has no usable shape. With `RTD_ZIP` set, the Python test rebuilds the file and compares it with the published one. Check the new schedule before you update the dates and counts in `tests/live-lines.test.ts`.

## Line frequency and reach

[`service.ts`](../src/live/setup/service.ts) uses the same timetable to describe one date during its chosen hours. Hours start and end on the same Denver date, and midnight is the latest end. These results are planning estimates. They never change which stops are in the game.

### Line frequency

Frequency covers every RTD line with a scheduled pickup inside the border, including lines the host didn't select. A line without service that date is left out. Frequency counts pickups separately for each line, stop and direction. Rail platforms at one station count together.

- The **typical gap** is the median time between pickups. It needs at least two pickups during the hours.
- The **longest gap** also counts the time from the start of the hours to the first pickup and from the last pickup to the end. The hours cut off both edges, so the real wait can be longer.
- A line's color comes from its middle value. At least half of its stop and direction pairs have that typical gap or a shorter one. The others can have much longer gaps.
- When you select a line, each stop takes the color of its less frequent direction. A stop can show **No trips** while the other direction still runs.
- Colors describe one line. A stop with several lines can have more service than any one color shows. Where lines share a street, the map draws the most frequent one on top.

| Label        | Color      | Typical gap                                                                                       |
| ------------ | ---------- | ------------------------------------------------------------------------------------------------- |
| Up to 10 min | Dark green | 10 minutes or less                                                                                |
| Up to 15 min | Green      | Over 10 and up to 15 minutes                                                                      |
| Up to 30 min | Ocher      | Over 15 and up to 30 minutes                                                                      |
| Over 30 min  | Red        | Over 30 minutes                                                                                   |
| Rare         | Dark red   | None. A stop has one pickup, or at least half of a line's stop and direction pairs have under two |
| No trips     | Gray       | None. No scheduled pickups during the hours                                                       |

After midnight, the map can include a line or branch that ran only the night before.

### Heatmap

[`heat.ts`](../src/live/setup/heat.ts) counts scheduled pickups across the full time window. A stop shows the line and direction with the most pickups, with a tie going to the shorter longest wait. Twelve pickups in six hours give two per hour even if all twelve come in the morning. **Lines** still shows the typical gap and the longest wait.

The drawing view covers the network for the first game day. In **Check service** the map and list include only stops on or inside the border. The timetable supplies boarding stops, the line files locate pickup-only stops, and the day's catalog adds stops with drop-offs only. Selected routes and excluded hiding stops do not filter these results.

The shade runs from red at one pickup an hour or less through ocher at two to green at four and dark green at six or more. One pickup over the whole window shows in dark red and none in gray. The most frequent nearby stop gives the ground its color. A group of slow stops doesn't count as a faster line. Color spreads around each stop and fades with distance. At low zoom the map widens the shading to keep it visible. Use the list for exact counts.

### Reach

Reach takes one start and a list of hiding stops, such as the reviewed list for a date. It repeats the [travel estimate](#travel-times) for a departure at every whole minute of the hours. The first minute counts and the end time doesn't, so 10 a.m. to noon has 120 departures. Each departure gets the full hiding time, including the last. The hider can ride any RTD line, including lines the host didn't select.

For a start, the service worker returns a `rides` profile of scheduled drop-offs and a `withRuns` profile that includes a run after a ride. A query without a start returns line frequency. Each profile holds the stops that each departure reaches and the number of departures that reach each stop. `reachAt` lists the stops for one departure. A stop is within reach throughout the hours only if every departure reaches it.

The run can start at any reachable drop-off in the day's catalog, including one outside the border. The planner multiplies straight-line miles by 1.23, skips paths over half a mile and rounds up to the next second at 12 minutes per mile. It adds the run time to the scheduled arrival and counts a finish exactly at the deadline. Runs never lead to another ride or run. The estimate doesn't test for street crossings or change the approved list.

For example, take the 30-minute clock from Union Station at 10:26 a.m. on December 22, 2026. The schedule gets a hider to Federal Blvd & W 70th Ave in 26 minutes 50 seconds. The estimated run to Westminster Station takes 2 minutes 27 seconds, leaving 43 seconds. Start one minute earlier and the same bus misses the deadline by 17 seconds.

On December 26, 2026, the Medium border has 5,586 stops with a scheduled drop-off. From Union Station between 10 a.m. and noon, 683 of them are within 60 minutes at all 120 departures, and 1,256 are never within reach. A check every five minutes would miss some gaps. It finds 784 stops within reach every time, but 101 of those are out of reach for at least one departure.

### Example on the W Line

On December 26, 2026, from 10 a.m. to noon, the W Line as a whole shows **Up to 15 min** inside the Medium border. Select the line to see the 30-minute gap at Red Rocks College.

| Station            | Pickups in each direction | Typical gap | Reached from Union Station within 60 minutes |
| ------------------ | ------------------------: | ----------: | -------------------------------------------: |
| Lakewood-Wadsworth |                         8 |      15 min |                        120 of 120 departures |
| Red Rocks College  |                         4 |      30 min |                         80 of 120 departures |

A frequent line can still be too slow or too far for the hiding time, so check both results. Neither one includes live delays or shows how long the seekers will take. Check [service alerts](https://www.rtd-denver.com/service-alerts) before you leave.

## Areas

The [U.S. Census Bureau's TIGERweb](https://www.census.gov/data/developers/data-sets/TIGERweb-map-service.html) provides the [public domain county and incorporated place boundaries](../public-live/live/denver-areas.json). The file records the full queries, download date and SHA-256 digests. The Colorado slice includes 15 counties and 76 incorporated places that intersect the rectangle from 105.9°W, 39.15°N to 104.2°W, 40.4°N. Each feature uses multipolygons rounded to five decimal places and a bounding box.

A location inside a county and outside every incorporated place gets an unincorporated label for that county, following [the Denver area convention](adr/0002-admin-zones-county-osm-municipality-custom.md). Close to a boundary the lookup returns possible areas. The margin is at least 30 meters and expands to account for an uncertain position. At the edge of the source rectangle, the app may have insufficient coverage.

For Measuring, use the nearest real county line or incorporated city or town limit in play. The app clips each line to the game border before measuring. A line that enters and leaves the map counts between the crossings, even when both endpoints fall outside. Holes and detached parts count. The cut along the game outline adds no new line. Each team can be nearest a different segment.

On the Small starter board, Union Station is about 2.53 mi from the nearest eligible county line. Evans Station is about 3.01 mi away. Its nearer line, about 0.71 mi away, comes into play on Medium. The map retains both answers when the distance difference falls within the combined uncertainty of the two positions. If the board extends beyond the Census data, the app also checks whether a missing line could be nearer.

## Landmarks

The [landmark data](../public-live/live/denver-landmarks.json) © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) comes from [Geofabrik's Colorado extract](https://download.geofabrik.de/north-america/us/colorado.html) dated December 20, 2026. It is a derivative database under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/), separate from the repository's software license. The deployed download path is `/live/denver-landmarks.json`.

The extract holds 2,944 named cinemas, consulates, golf courses, hospitals, libraries, museums, parks, peaks, theme parks and zoos. It uses the mapped node or the center of a feature's bounding box. The importer merges same-category name matches within 150 m, ignoring case and punctuation. This community data can miss places. Only landmarks within the game's boundary count. Near a tie or where coverage ends, the hider may have to choose the answer manually.

To refresh, download the two queries stored under `metadata.sources` in the areas file. Get the Colorado extract, check its publisher checksum and set `EXTRACT_URL` in the importer to the matching archive URL before running it. Use the Census retrieval date in YYYY-MM-DD format.

```sh
python3 scripts/import-geography.py areas counties.geojson places.geojson "$DOWNLOAD_DATE"
uv run --no-project --with osmium==4.4.0 python scripts/import-geography.py landmarks "$COLORADO_PBF"
pnpm exec vitest run tests/live-geography.test.ts
```

Refresh between games. Current area and landmark lookups on each phone use the files from the deployed build. Compare counts, example locations, attribution and margins with the previous version before updating the tests.

## Roads

Road snapping is optional. [`roads.ts`](../src/live/setup/roads.ts) snaps a border point to lines from two CDOT datasets. Drawing a new border starts with both files. Editing a preset starts with highways. The editor remembers a change of mode during setup. Colorado's data portal lists both datasets as public domain and credits CDOT.

| File                                                               | Source                                                                                                      | Contents                                                                         |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [`denver-highways.json`](../public-live/live/denver-highways.json) | [Highway Routes in Colorado](https://data.colorado.gov/Transportation/Highway-Routes-in-Colorado/pz4t-parz) | 77 lines for interstates, US and state highways, E-470 and the Northwest Parkway |
| [`denver-roads.json`](../public-live/live/denver-roads.json)       | [Major Roads in Colorado](https://data.colorado.gov/Transportation/Major-Roads-in-Colorado/ah2h-6fx9)       | 1,399 lines for arterials and collectors, without highways or local roads        |

Both downloads are from December 22, 2026. Each file records its source page, full query, attribution and the SHA-256 digest of the download.

- The lines cover the rectangle from 105.64°W, 39.38°N to 104.56°W, 40.27°N and are cut at its edges. There is nothing to snap to outside it.
- These are reference centerlines. I-25 has one line for both directions. The lines don't show pavement edges, lanes, live traffic directions or closures. The dataset metadata gives no horizontal accuracy.
- The importer keeps each line within 5 m of CDOT's line, then rounds to six decimal places.
- Street names are standardized, so `W ALAMEDA AVE` and `ALAMEDA AV` both become Alameda Ave. Segments with the same name join only where exactly two ends meet. A road with a gap or fork has several lines.
- **Highways** uses the highway file. **Major roads** adds arterials and collectors. At a tie within 1 cm, a highway wins. At interchanges, the editor also checks which roads connect to the neighboring points.
- Two points on the same line follow its bends unless the trip around the bend is more than four times the direct distance. This keeps the tight turn on CO 74 in Bear Creek Canyon and avoids looping around a beltway. Place an intermediate point to choose the longer path.
- A freehand stroke closes on release. The editor simplifies finger jitter into movable corners, looks for nearby road segments and checks that the resulting outline closes without crossing itself. A radius has 16 editable corners. The size control scales corners around the middle of their bounds. It tries to keep road matches while fitting just inside the area guide. Where snapping makes that impractical, it can leave points off roads.
- The draft keeps editable corners. The game saves only the finished border as points. A later road refresh doesn't move it.

To refresh, download the query stored under `source.url` in each file. Put the URLs in single quotes in a shell, because they contain `$`. The current downloads have 292 highway routes and 17,992 road segments. If a download reaches the query's `$limit`, it may be incomplete. To use a different query, update `HIGHWAYS_URL` or `ROADS_URL` in the importer, which copies them into the files.

```sh
python3 -I scripts/import-roads.py "$CDOT_HIGHWAYS" "$CDOT_ROADS" public-live/live
CDOT_HIGHWAYS="$CDOT_HIGHWAYS" CDOT_ROADS="$CDOT_ROADS" python3 -I -B scripts/test_import_roads.py
pnpm exec vitest run tests/live-roads.test.ts
```

With both variables set, the Python test rebuilds the files, compares them with the published ones and checks the highway lines against CDOT's points.
