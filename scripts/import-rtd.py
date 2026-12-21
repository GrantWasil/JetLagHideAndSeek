"""Compact a local RTD GTFS ZIP into the Live transit catalog.

Usage: python3 -I scripts/import-rtd.py FEED.zip public-live/live/rtd.json [--source-url URL]

The output is deterministic for a given ZIP. A stop is listed when at least one
scheduled trip lets passengers off there; rail platforms merge into their
parent station, bus stops and gates stay distinct.
"""

import argparse
import csv
import datetime
import hashlib
import io
import json
import math
import re
import sys
import zipfile

FORMAT = "rtd-live-catalog"
SCHEMA = 1
MAX_STOPS = 8000
DEFAULT_SOURCE_URL = (
    "https://www.rtd-denver.com/files/gtfs/google_transit_Sep26_Jan27_Merged.zip"
)
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
REQUIRED_COLUMNS = {
    "stops.txt": ("stop_id", "stop_name", "stop_lat", "stop_lon"),
    "routes.txt": ("route_id", "route_type"),
    "trips.txt": ("route_id", "service_id", "trip_id"),
    "stop_times.txt": ("trip_id", "stop_id"),
    "calendar.txt": ("service_id", *WEEKDAYS, "start_date", "end_date"),
    "calendar_dates.txt": ("service_id", "date", "exception_type"),
}
SCHEDULED = {"", "0"}
STOP_TIME_TYPES = {"", "0", "1", "2", "3"}
DIRECTION = re.compile(
    r"^Vehicles Travelling (North|South|East|West|Northeast|Northwest|Southeast|Southwest)$"
)
DIRECTION_CODES = {
    "North": "N",
    "South": "S",
    "East": "E",
    "West": "W",
    "Northeast": "NE",
    "Northwest": "NW",
    "Southeast": "SE",
    "Southwest": "SW",
}


class FeedError(Exception):
    pass


def rail_or_bus(route_type, route_id):
    try:
        value = int(route_type)
    except ValueError:
        raise FeedError(f"route {route_id}: route_type {route_type!r} is not an integer")
    if value in (0, 1, 2, 12) or 100 <= value <= 199 or 400 <= value <= 499 or 900 <= value <= 999:
        return "rail"
    if value in (3, 11) or 200 <= value <= 299 or 700 <= value <= 899:
        return "bus"
    raise FeedError(f"route {route_id}: route_type {value} is neither bus nor rail")


def iso_date(value, where):
    if not re.fullmatch(r"\d{8}", value):
        raise FeedError(f"{where}: date {value!r} is not YYYYMMDD")
    try:
        return datetime.date(int(value[:4]), int(value[4:6]), int(value[6:])).isoformat()
    except ValueError:
        raise FeedError(f"{where}: date {value!r} does not exist")


def coordinate(value, low, high, where):
    try:
        number = float(value)
    except ValueError:
        raise FeedError(f"{where}: coordinate {value!r} is not a number")
    if not math.isfinite(number) or not low <= number <= high or number == 0:
        raise FeedError(f"{where}: coordinate {value!r} is out of range")
    return round(number, 6)


class Feed:
    def __init__(self, archive):
        self.archive = archive
        self.names = set(archive.namelist())

    def has(self, name):
        return name in self.names

    def rows(self, name):
        if name not in self.names:
            raise FeedError(f"missing {name}")
        with self.archive.open(name) as raw:
            reader = csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))
            header = [column.strip() for column in reader.fieldnames or []]
            reader.fieldnames = header
            missing = [c for c in REQUIRED_COLUMNS.get(name, ()) if c not in header]
            if missing:
                raise FeedError(f"{name}: missing columns {', '.join(missing)}")
            for line, row in enumerate(reader, start=2):
                if None in row:
                    raise FeedError(f"{name}:{line}: more fields than the header")
                yield line, {key: (value or "").strip() for key, value in row.items()}


def unique(rows, name, key):
    seen = {}
    for line, row in rows:
        value = row[key]
        if not value:
            raise FeedError(f"{name}:{line}: empty {key}")
        if value in seen:
            raise FeedError(f"{name}:{line}: duplicate {key} {value!r}")
        seen[value] = row
    return seen


def read_services(feed):
    services = {}
    if feed.has("calendar.txt"):
        for line, row in feed.rows("calendar.txt"):
            where = f"calendar.txt:{line}"
            service_id = row["service_id"]
            if not service_id or service_id in services:
                raise FeedError(f"{where}: empty or duplicate service_id {service_id!r}")
            flags = "".join(row[day] for day in WEEKDAYS)
            if not re.fullmatch(r"[01]{7}", flags):
                raise FeedError(f"{where}: weekday flags must be 0 or 1")
            start = iso_date(row["start_date"], where)
            end = iso_date(row["end_date"], where)
            if start > end:
                raise FeedError(f"{where}: start_date is after end_date")
            services[service_id] = {"days": flags, "start": start, "end": end, "add": set(), "remove": set()}
    if feed.has("calendar_dates.txt"):
        for line, row in feed.rows("calendar_dates.txt"):
            where = f"calendar_dates.txt:{line}"
            service_id = row["service_id"]
            if not service_id:
                raise FeedError(f"{where}: empty service_id")
            date = iso_date(row["date"], where)
            service = services.setdefault(
                service_id, {"days": "0000000", "start": date, "end": date, "add": set(), "remove": set()}
            )
            if row["exception_type"] == "1":
                service["add"].add(date)
            elif row["exception_type"] == "2":
                service["remove"].add(date)
            else:
                raise FeedError(f"{where}: exception_type must be 1 or 2")
            if service["days"] == "0000000":
                service["start"] = min(service["start"], date)
                service["end"] = max(service["end"], date)
    if not services:
        raise FeedError("feed has neither calendar.txt nor calendar_dates.txt")
    for service_id, service in services.items():
        clash = service["add"] & service["remove"]
        if clash:
            raise FeedError(f"service {service_id}: {min(clash)} is both added and removed")
    return services


def read_validity(feed):
    if feed.has("feed_info.txt"):
        rows = [row for _, row in feed.rows("feed_info.txt")]
        if len(rows) != 1:
            raise FeedError("feed_info.txt must have exactly one row")
        info = rows[0]
        if info.get("feed_start_date") and info.get("feed_end_date") and info.get("feed_version"):
            start = iso_date(info["feed_start_date"], "feed_info.txt")
            end = iso_date(info["feed_end_date"], "feed_info.txt")
            if start > end:
                raise FeedError("feed_info.txt: feed_start_date is after feed_end_date")
            return info["feed_version"], start, end
    raise FeedError("feed_info.txt must give feed_version, feed_start_date and feed_end_date")


def import_feed(path, source_url):
    with open(path, "rb") as handle:
        digest = hashlib.sha256(handle.read()).hexdigest()
    with zipfile.ZipFile(path) as archive:
        feed = Feed(archive)
        return build(feed, digest, source_url)


def build(feed, digest, source_url):
    agencies = [row for _, row in feed.rows("agency.txt")]
    zones = {row.get("agency_timezone", "") for row in agencies}
    if len(zones) != 1 or not next(iter(zones)):
        raise FeedError("agency.txt must name exactly one agency_timezone")
    timezone = zones.pop()

    stops = unique(feed.rows("stops.txt"), "stops.txt", "stop_id")
    for stop_id, stop in stops.items():
        if stop.get("location_type", "") not in ("", "0", "1", "2", "3", "4"):
            raise FeedError(f"stop {stop_id}: unknown location_type")
        parent = stop.get("parent_station", "")
        if parent and (parent not in stops or stops[parent].get("location_type") != "1"):
            raise FeedError(f"stop {stop_id}: parent_station {parent!r} is not a station")

    routes = unique(feed.rows("routes.txt"), "routes.txt", "route_id")
    modes = {route_id: rail_or_bus(route["route_type"], route_id) for route_id, route in routes.items()}
    for route_id, route in routes.items():
        if not route.get("route_short_name") and not route.get("route_long_name"):
            raise FeedError(f"route {route_id}: needs a short or long name")
        color = route.get("route_color", "")
        if color and not re.fullmatch(r"[0-9A-Fa-f]{6}", color):
            raise FeedError(f"route {route_id}: route_color {color!r} is not hex")

    services = read_services(feed)
    feed_version, valid_from, valid_to = read_validity(feed)

    trips = {}
    for line, row in feed.rows("trips.txt"):
        where = f"trips.txt:{line}"
        if not row["trip_id"] or row["trip_id"] in trips:
            raise FeedError(f"{where}: empty or duplicate trip_id")
        if row["route_id"] not in routes:
            raise FeedError(f"{where}: unknown route_id {row['route_id']!r}")
        if row["service_id"] not in services:
            raise FeedError(f"{where}: unknown service_id {row['service_id']!r}")
        trips[row["trip_id"]] = (row["route_id"], row["service_id"])

    alight = {}
    serve = {}
    rail_platforms = set()
    for line, row in feed.rows("stop_times.txt"):
        where = f"stop_times.txt:{line}"
        trip = trips.get(row["trip_id"])
        if trip is None:
            raise FeedError(f"{where}: unknown trip_id {row['trip_id']!r}")
        stop = stops.get(row["stop_id"])
        if stop is None:
            raise FeedError(f"{where}: unknown stop_id {row['stop_id']!r}")
        if stop.get("location_type", "") not in ("", "0"):
            raise FeedError(f"{where}: stop {row['stop_id']} is not a stop or platform")
        drop_off = row.get("drop_off_type", "")
        pickup = row.get("pickup_type", "")
        if drop_off not in STOP_TIME_TYPES or pickup not in STOP_TIME_TYPES:
            raise FeedError(f"{where}: pickup_type or drop_off_type is not 0-3")
        route_id, service_id = trip
        key = (row["stop_id"], route_id)
        if drop_off in SCHEDULED:
            alight.setdefault(key, set()).add(service_id)
        if drop_off in SCHEDULED or pickup in SCHEDULED:
            serve.setdefault(key, set()).add(service_id)
            if modes[route_id] == "rail":
                rail_platforms.add(row["stop_id"])

    def place_of(stop_id):
        parent = stops[stop_id].get("parent_station", "")
        return parent if parent and stop_id in rail_platforms else stop_id

    places = {}
    for (stop_id, route_id), service_ids in serve.items():
        place = places.setdefault(place_of(stop_id), {})
        entry = place.setdefault(route_id, (set(), set()))
        entry[0].update(alight.get((stop_id, route_id), ()))
        entry[1].update(service_ids)
    places = {
        place_id: entries
        for place_id, entries in places.items()
        if any(alights for alights, _ in entries.values())
    }
    if not places:
        raise FeedError("no stop has a scheduled drop-off")
    if len(places) > MAX_STOPS:
        raise FeedError(f"{len(places)} stops exceed the {MAX_STOPS} stop limit")

    used_routes = sorted({route_id for entries in places.values() for route_id in entries})
    used_services = sorted(
        {service_id for entries in places.values() for _, serves in entries.values() for service_id in serves}
    )
    route_index = {route_id: index for index, route_id in enumerate(used_routes)}
    service_index = {service_id: index for index, service_id in enumerate(used_services)}

    service_sets = sorted(
        {
            tuple(sorted(service_index[s] for s in group))
            for entries in places.values()
            for pair in entries.values()
            for group in pair
        }
    )
    set_index = {group: index for index, group in enumerate(service_sets)}

    def set_of(group):
        return set_index[tuple(sorted(service_index[s] for s in group))]

    stop_rows = []
    for place_id in sorted(places):
        stop = stops[place_id]
        where = f"stop {place_id}"
        entries = places[place_id]
        mode = "rail" if any(modes[route_id] == "rail" for route_id in entries) else "bus"
        direction = DIRECTION.match(stop.get("stop_desc", ""))
        links = []
        for route_id in sorted(entries, key=route_index.__getitem__):
            alights, serves = entries[route_id]
            links.extend((route_index[route_id], set_of(alights), set_of(serves)))
        if not stop["stop_name"]:
            raise FeedError(f"{where}: empty stop_name")
        stop_rows.append(
            [
                place_id,
                stop["stop_name"],
                coordinate(stop["stop_lat"], -90, 90, where),
                coordinate(stop["stop_lon"], -180, 180, where),
                mode,
                DIRECTION_CODES[direction.group(1)] if direction else "",
                links,
            ]
        )

    return {
        "format": FORMAT,
        "schema": SCHEMA,
        "feedVersion": feed_version,
        "validFrom": valid_from,
        "validTo": valid_to,
        "timezone": timezone,
        "source": {"url": source_url, "sha256": digest},
        "services": [
            [
                service_id,
                services[service_id]["days"],
                services[service_id]["start"],
                services[service_id]["end"],
                sorted(services[service_id]["add"]),
                sorted(services[service_id]["remove"]),
            ]
            for service_id in used_services
        ],
        "serviceSets": [list(group) for group in service_sets],
        "routes": [
            [
                route_id,
                routes[route_id].get("route_short_name") or route_id,
                routes[route_id].get("route_long_name") or routes[route_id].get("route_short_name"),
                modes[route_id],
                (routes[route_id].get("route_color") or "").upper(),
            ]
            for route_id in used_routes
        ],
        "stops": stop_rows,
    }


def encode(catalog):
    lines = ["{"]
    keys = list(catalog)
    for position, key in enumerate(keys):
        value = catalog[key]
        comma = "," if position < len(keys) - 1 else ""
        if isinstance(value, list):
            lines.append(f"{json.dumps(key)}:[")
            for index, item in enumerate(value):
                tail = "," if index < len(value) - 1 else ""
                lines.append(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + tail)
            lines.append("]" + comma)
        else:
            lines.append(f"{json.dumps(key)}:{json.dumps(value, ensure_ascii=False, separators=(',', ':'))}{comma}")
    lines.append("}")
    return "\n".join(lines) + "\n"


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("zip")
    parser.add_argument("out")
    parser.add_argument("--source-url", default=DEFAULT_SOURCE_URL)
    args = parser.parse_args(argv)
    try:
        catalog = import_feed(args.zip, args.source_url)
    except (FeedError, zipfile.BadZipFile, UnicodeDecodeError) as error:
        print(f"import-rtd: {error}", file=sys.stderr)
        return 1
    text = encode(catalog)
    with open(args.out, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    modes = [row[4] for row in catalog["stops"]]
    print(
        f"{catalog['feedVersion']} {catalog['validFrom']}..{catalog['validTo']}: "
        f"{modes.count('rail')} rail, {modes.count('bus')} bus, {len(catalog['routes'])} routes, "
        f"{len(catalog['services'])} services, {len(text)} bytes"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
