# Denver geography for the Live map

The Live map answers area and landmark questions from two static files in `public-live/live`. A phone downloads each file once and does every lookup locally. Looking up a place does not send player coordinates to a geocoder. A sent question can include the reference point the seeker chose. Map tiles show the tile provider which part of the map the player is viewing.

## Areas: `public-live/live/denver-areas.json`

- **Source.** U.S. Census Bureau TIGERweb. Counties come from `State_County/MapServer/1`, which describes itself as the January 1, 2026 vintage. Incorporated places come from `Places_CouSub_ConCity_SubMCD/MapServer/4`. Both queries ran on 2026-12-21 for Colorado (`STATE='08'`) features that intersect the envelope `-105.9,39.15,-104.2,40.4`. The file's `metadata` records the full query URLs and the SHA-256 of each downloaded response.
- **License.** U.S. government work in the public domain. Credit the U.S. Census Bureau, TIGERweb.
- **Processing.** Geometries become MultiPolygons, coordinates are rounded to 5 decimals (about 1 m), and each feature stores its bbox. The file has 15 counties and 76 places. It is 1.29 MB raw, 322 KB gzip and 182 KB brotli.
- **Coverage.** The coverage is the query envelope. Every place that touches the envelope is in the file. So a point inside the envelope that falls in no place is unincorporated and belongs to `Uninc. <County>` (ADR 0002). A point outside the envelope, or too close to its edge, is `uncovered`.

## Landmarks: `public-live/live/denver-landmarks.json`

- **Source.** OpenStreetMap, from Geofabrik's `colorado-261220.osm.pbf` (replication timestamp 2026-12-20T21:21:20Z). Its MD5 `631277af978af652e6aea7bf82e703b9` matched the publisher's `.md5` file.
- **License.** © OpenStreetMap contributors, under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). This file is a derivative database under the ODbL. The repository's MIT license does not cover it. It is public at `/live/denver-landmarks.json`. Every screen that shows a landmark answer or choice must show `LandmarkSet.attribution` and link its `licenseUrl`, `copyrightUrl` and `dataUrl`.
- **Content.** Each place has a name (`name:en`, else `name`) and one position, sorted into the ten protocol categories. The source tags include `amenity=cinema|hospital|library`, `diplomatic=consulate` (honorary consuls excluded), `leisure=golf_course|park`, `natural=peak` and `tourism=museum|theme_park|zoo`. Aquariums are left out because the protocol has no aquarium category. A position is the OSM node, or the bbox center of a way or area, which matches Overpass `out center` in the original map. Places with the same category and name (ignoring case and punctuation) within 150 m are merged. The file keeps 2,944 places inside the same envelope as the Census file. It is 126 KB raw and 42 KB gzip.
- **Limits.** OSM is community-mapped. The file is neither complete nor authoritative.

## Refresh

1. Download the two TIGERweb queries from `metadata.sources[].query` and a new Geofabrik Colorado extract. Check the extract against the publisher's `.md5`.
2. Build each file. The script reads only local files.

    ```sh
    python3 scripts/import-geography.py areas counties.geojson places.geojson YYYY-MM-DD
    uv run --no-project --with osmium==4.4.0 python scripts/import-geography.py landmarks colorado-YYMMDD.osm.pbf
    ```

3. Update `EXTRACT_URL` in the script when the extract name changes. Run each command twice and confirm that the outputs are byte-identical.
4. Run `pnpm vitest run tests/live-geography.test.ts`. The tests pin counts, dates and known places, so a refresh will fail them until you have reviewed and updated those values.

## Using `src/live/geography.ts`

- `loadAreas()` and `loadLandmarks()` fetch and validate each file once. After a failure, the next call fetches again. `parseAreas` and `parseLandmarks` take the parsed JSON directly, for tests and tools.
- `findArea(areas, "county" | "municipality", point)` returns one of three statuses. `inside` means one exact area. `border` lists every area within the margin. `uncovered` means the file cannot answer.
- The margin is 30 m, or `point.accuracyMeters` if that is larger. For a GPS fix, pass `GeolocationCoordinates.accuracy`. Stops on a boundary road sit 10–20 m from the line, so they come back as `border` (415 of 7,448 RTD stop locations for counties and 827 for municipalities).
- `matchArea`, `matchNearestLandmark` and `measureNearestLandmark` return a protocol answer code or `undefined`. `undefined` means the app suggests nothing and the player answers by hand. A hider must confirm a suggestion before sending it. For measuring, `closer` means the hider is closer to their nearest landmark than the seeker is to theirs.
- `nearestLandmark` returns `uncovered` when a place outside the file's bounds could be closer. It also lists every landmark within twice the margin of the nearest, so a near tie never gives a confident match. Two places that share a name more than 1 km apart never match.
- `filterLandmarks(set, keep)` applies the game's play boundary. Landmarks outside the boundary do not count.
- `tentacleChoices(set, category, center, miles)` returns up to 12 named choices, nearest first, with names made unique for the protocol. Otherwise it returns `none`, `too-many` or `uncovered`.
- `areaGeometry(areas, area)` returns a MultiPolygon for a map overlay. Unincorporated areas are computed as the county minus its places, so compute them on demand.
