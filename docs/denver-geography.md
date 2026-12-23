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

Check the selected routes, holiday service, station counts, both starter borders and the validity range against the new source before updating date-specific test expectations. Existing games keep their frozen board. Import the [travel times](#travel-times) and [line paths](#line-paths) from the same ZIP, because the app rejects files that don't match the catalog.

## Travel times

The [timetable files](../public-live/live/times/) come from the same ZIP as the stop catalog. [`timetable.ts`](../src/live/setup/timetable.ts) reads them on the phone to list the stops a hider can reach before the hiding time ends. A date loads `platforms.json` and the services that `serviceDay` returns, so Christmas loads `service-SU.json`. When the host chooses one departure time, a search near midnight also loads the services of the previous or next date. Each file records the feed version and the ZIP checksum. The app rejects a file that doesn't match the loaded catalog.

`platforms.json` lists every stop and platform that a trip uses. Rows start with the platform ID, latitude and longitude. At a station, the fourth field identifies the hiding stop. Rail tracks share the station ID. A bus gate keeps its own stop ID and carries the station ID in a fifth field for transfers. Each service file groups trips with the same line, direction, stops and timing into a row of `[calls, starts, routeId, direction]`.

- `calls` holds three integers per stop. The first is the platform's position in `platforms.json` times 4, plus 1 for a scheduled pickup and 2 for a scheduled drop-off. The second is the seconds since the previous departure. The third is the seconds the vehicle waits.
- `starts` holds the first arrival of each trip in seconds after midnight. A time past 86,400 falls on the next calendar day.
- `routeId` is the line's ID in the stop catalog. The W Line is `103W`.
- `direction` is the trip's `direction_id` in RTD's schedule, either `0` or `1`. It is `null` if the schedule leaves it blank, but every trip in this schedule has one. The number has no compass meaning. On the W Line, `0` runs to Union Station and `1` runs toward Jeffco Government Center.

The app rejects a file if a row names a line that the catalog doesn't list. Files published before `routeId` and `direction` were added have rows of `[calls, starts]`. The app still uses them for travel times and reads both missing fields as `null`.

The estimate follows these rules:

- The hider rides up to three vehicles. Every trip in the schedule counts, including trips on unselected lines and outside the border.
- The first stop is within 450 m of the start, and the hider arrives 45 seconds before departure. Transfers can cover up to 300 m between separate stops or connect any two platforms that RTD groups at one station. This includes the walk between light rail and the A Line at [Union Station](https://www.rtd-denver.com/open-records/reports-and-policies/facts-and-figures/denver-union-station). Allow 90 seconds plus the estimated walk for each change of vehicle, even within a station.
- Walking time uses the straight-line distance times 1.23 at 1.25 m/s. It ignores the street layout, so a river, rail yard or highway can make the real walk longer.
- A stop counts when a vehicle is scheduled to drop off there by the deadline. A stop within walking distance doesn't count unless a vehicle also reaches it in time.
- Delays, cancellations and detours are not included.
- Trips after midnight belong to the date they started on. A departure before 4 a.m. includes the previous date's last trips. The last one in this schedule ends at 3:09 a.m.
- A search includes the next date's trips if the hiding time plus 15 minutes runs past midnight. The 15 minutes cover the later departures that the suggestions also score.
- The feed's first date has no previous trips, and its last date has no next trips. A search without one chosen departure time uses only the trips of its own date.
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
- The frozen board decides which stops are in the game. Answers then rule out stops on that board. A line stop that isn't on the board was never a hiding option, so don't count it as ruled out by a clue.
- The game, the catalog and this file must have the same feed version. The catalog and this file must also have the same ZIP checksum. Otherwise `loadLine` fails without returning a path, and the next call downloads the file again. After a refresh, a game from an earlier feed version keeps its board but can't load line paths.

To refresh, import the stop catalog first. Then run these commands with the same ZIP.

```sh
python3 -I scripts/import-lines.py "$RTD_ZIP" public-live/live/denver-transit.json public-live/live/denver-lines.json
RTD_ZIP="$RTD_ZIP" python3 -I -B scripts/test_import_lines.py
pnpm exec vitest run tests/live-lines.test.ts
```

The importer stops if the ZIP doesn't match the catalog or a trip has no usable shape. With `RTD_ZIP` set, the Python test rebuilds the file and compares it with the published one. Check the new schedule before you update the dates and counts in `tests/live-lines.test.ts`.

## Areas

The [U.S. Census Bureau's TIGERweb](https://www.census.gov/data/developers/data-sets/TIGERweb-map-service.html) provides the [public domain county and incorporated place boundaries](../public-live/live/denver-areas.json). The file records the full queries, download date and SHA-256 digests. The Colorado slice includes 15 counties and 76 incorporated places that intersect the rectangle from 105.9°W, 39.15°N to 104.2°W, 40.4°N. Each feature uses multipolygons rounded to five decimal places and a bounding box.

A location inside a county and outside every incorporated place gets an unincorporated label for that county, following [the Denver area convention](adr/0002-admin-zones-county-osm-municipality-custom.md). Close to a boundary the lookup returns possible areas. The margin is at least 30 meters and expands to account for an uncertain position. At the edge of the source rectangle, the app may have insufficient coverage.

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

Road snapping is optional. [`roads.ts`](../src/live/setup/roads.ts) snaps a border point to lines from two CDOT datasets. It downloads only the highway file until the caller asks for major roads. Colorado's data portal lists both datasets as public domain and credits CDOT.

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
- The draft keeps editable corners. The game saves only the finished border as points. A later road refresh doesn't move it.

To refresh, download the query stored under `source.url` in each file. Put the URLs in single quotes in a shell, because they contain `$`. The current downloads have 292 highway routes and 17,992 road segments. If a download reaches the query's `$limit`, it may be incomplete. To use a different query, update `HIGHWAYS_URL` or `ROADS_URL` in the importer, which copies them into the files.

```sh
python3 -I scripts/import-roads.py "$CDOT_HIGHWAYS" "$CDOT_ROADS" public-live/live
CDOT_HIGHWAYS="$CDOT_HIGHWAYS" CDOT_ROADS="$CDOT_ROADS" python3 -I -B scripts/test_import_roads.py
pnpm exec vitest run tests/live-roads.test.ts
```

With both variables set, the Python test rebuilds the files, compares them with the published ones and checks the highway lines against CDOT's points.
