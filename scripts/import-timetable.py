"""Compact a local RTD GTFS ZIP into the timetables behind the Live transit catalog."""

import argparse
import hashlib
import importlib.util
import json
import pathlib
import re
import sys
import zipfile

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location(
    "import_rtd", pathlib.Path(__file__).with_name("import-rtd.py")
)
rtd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rtd)

FORMAT = "denver-timetable"
SCHEMA = 1
PICKUP = 1
DROP_OFF = 2
DIRECTIONS = {"": None, "0": 0, "1": 1}
CLOCK = re.compile(r"(\d{1,2}):([0-5]\d):([0-5]\d)")


def seconds(value, where):
    match = CLOCK.fullmatch(value)
    if not match:
        raise rtd.FeedError(f"{where}: time {value!r} is not HH:MM:SS")
    hours, minutes, rest = map(int, match.groups())
    return hours * 3600 + minutes * 60 + rest


def import_timetable(path, catalog):
    with open(path, "rb") as handle:
        digest = hashlib.sha256(handle.read()).hexdigest()
    if digest != catalog["source"]["sha256"]:
        raise rtd.FeedError("the catalog came from a different ZIP, so run import-rtd.py first")
    with zipfile.ZipFile(path) as archive:
        return build(rtd.Feed(archive), catalog)


def build(feed, catalog):
    if feed.has("frequencies.txt"):
        raise rtd.FeedError("frequencies.txt is not supported")
    stops = {row["stop_id"]: row for _, row in feed.rows("stops.txt")}
    rail_routes = {
        row["route_id"]
        for _, row in feed.rows("routes.txt")
        if rtd.rail_or_bus(row["route_type"], row["route_id"]) == "rail"
    }
    trips = {row["trip_id"]: row for _, row in feed.rows("trips.txt")}

    calls = {}
    drop_offs = set()
    rail_platforms = set()
    for line, row in feed.rows("stop_times.txt"):
        where = f"stop_times.txt:{line}"
        stop_id = row["stop_id"]
        flags = 0
        if row.get("pickup_type", "") in rtd.SCHEDULED:
            flags |= PICKUP
        if row.get("drop_off_type", "") in rtd.SCHEDULED:
            flags |= DROP_OFF
            drop_offs.add(stop_id)
        if flags and trips[row["trip_id"]]["route_id"] in rail_routes:
            rail_platforms.add(stop_id)
        calls.setdefault(row["trip_id"], []).append(
            (
                int(row["stop_sequence"]),
                stop_id,
                flags,
                seconds(row["arrival_time"], where),
                seconds(row["departure_time"], where),
            )
        )

    def catalog_id(stop_id):
        parent = stops[stop_id].get("parent_station", "")
        return parent if parent and stop_id in rail_platforms else stop_id

    if {catalog_id(stop_id) for stop_id in drop_offs} != {row[0] for row in catalog["stops"]}:
        raise rtd.FeedError("scheduled drop-offs do not match the catalog stops")

    used = sorted({call[1] for trip in calls.values() for call in trip})
    platform_index = {stop_id: index for index, stop_id in enumerate(used)}
    platforms = []
    for stop_id in used:
        where = f"stop {stop_id}"
        platform = [
            stop_id,
            rtd.coordinate(stops[stop_id]["stop_lat"], -90, 90, where),
            rtd.coordinate(stops[stop_id]["stop_lon"], -180, 180, where),
        ]
        parent = stops[stop_id].get("parent_station", "")
        if parent:
            destination = catalog_id(stop_id)
            platform.append(destination)
            if destination != parent:
                platform.append(parent)
        platforms.append(platform)

    catalog_routes = {row[0] for row in catalog["routes"]}
    services = {}
    for trip_id, trip in calls.items():
        route_id = trips[trip_id]["route_id"]
        if route_id not in catalog_routes:
            raise rtd.FeedError(f"trip {trip_id}: route {route_id!r} is not in the catalog")
        direction = trips[trip_id].get("direction_id", "")
        if direction not in DIRECTIONS:
            raise rtd.FeedError(f"trip {trip_id}: direction_id {direction!r} is not 0 or 1")
        trip.sort()
        first = previous = trip[0][3]
        pattern = []
        for _, stop_id, flags, arrive, depart in trip:
            if not previous <= arrive <= depart:
                raise rtd.FeedError(f"trip {trip_id}: times go backwards")
            pattern.extend((platform_index[stop_id] * 4 + flags, arrive - previous, depart - arrive))
            previous = depart
        patterns = services.setdefault(trips[trip_id]["service_id"], {})
        patterns.setdefault((tuple(pattern), route_id, direction), set()).add(first)

    header = {
        "format": FORMAT,
        "schema": SCHEMA,
        "feedVersion": catalog["feedVersion"],
        "sha256": catalog["source"]["sha256"],
    }
    files = {"platforms.json": {**header, "platforms": platforms}}
    for service_id, patterns in services.items():
        if not re.fullmatch(r"[A-Za-z0-9_-]+", service_id):
            raise rtd.FeedError(f"service {service_id!r} cannot name a file")
        files[f"service-{service_id}.json"] = {
            **header,
            "service": service_id,
            "patterns": [
                [pattern, sorted(starts), route_id, DIRECTIONS[direction]]
                for (pattern, route_id, direction), starts in sorted(patterns.items())
            ],
        }
    return files


def is_service_export(path):
    if path.is_symlink() or not path.is_file():
        return False
    try:
        data = json.loads(path.read_text("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return False
    return (
        isinstance(data, dict)
        and data.get("format") == FORMAT
        and data.get("service") == path.stem.removeprefix("service-")
        and isinstance(data.get("patterns"), list)
    )


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip")
    parser.add_argument("catalog", type=pathlib.Path)
    parser.add_argument("out", type=pathlib.Path)
    args = parser.parse_args(argv)
    try:
        files = import_timetable(args.zip, json.loads(args.catalog.read_text("utf-8")))
    except (rtd.FeedError, zipfile.BadZipFile, UnicodeDecodeError) as error:
        print(f"import-timetable: {error}", file=sys.stderr)
        return 1
    args.out.mkdir(parents=True, exist_ok=True)
    for name, content in sorted(files.items()):
        text = rtd.encode(content)
        (args.out / name).write_bytes(text.encode("utf-8"))
        rows = content.get("patterns") or content["platforms"]
        print(f"{name}: {len(rows)} rows, {len(text)} bytes")
    for old in args.out.glob("service-*.json"):
        if old.name not in files and is_service_export(old):
            old.unlink()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
