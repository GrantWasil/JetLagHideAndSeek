"""Compact a local RTD GTFS ZIP into the line paths and pickup-only stops behind the Live map."""

import argparse
import hashlib
import importlib.util
import json
import math
import pathlib
import sys
import zipfile

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location(
    "import_rtd", pathlib.Path(__file__).with_name("import-rtd.py")
)
rtd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rtd)

FORMAT = "denver-lines"
SCHEMA = 1
UNITS_PER_DEGREE = 100_000
METERS_PER_DEGREE = 6_371_008.8 * math.pi / 180
TOLERANCE_METERS = 3


def import_lines(path, catalog):
    if not isinstance(catalog, dict) or catalog.get("format") != rtd.FORMAT:
        raise rtd.FeedError("the catalog is not an import-rtd.py file")
    with open(path, "rb") as handle:
        digest = hashlib.sha256(handle.read()).hexdigest()
    if digest != catalog["source"]["sha256"]:
        raise rtd.FeedError("the catalog came from a different ZIP, so run import-rtd.py first")
    with zipfile.ZipFile(path) as archive:
        return build(rtd.Feed(archive), catalog)


def catalog_links(catalog):
    services = [row[0] for row in catalog["services"]]
    routes = [row[0] for row in catalog["routes"]]
    sets = [{services[index] for index in group} for group in catalog["serviceSets"]]
    return {
        (routes[links[i]], stop_id): sets[links[i + 2]]
        for stop_id, *_, links in catalog["stops"]
        for i in range(0, len(links), 3)
    }


def simplify(points):
    """Drop points that lie within TOLERANCE_METERS of the path through the points kept."""
    east = METERS_PER_DEGREE * math.cos(math.radians(points[0][0]))
    flat = [(lat * METERS_PER_DEGREE, lng * east) for lat, lng in points]
    keep = {0, len(points) - 1}
    pending = [(0, len(points) - 1)]
    while pending:
        first, last = pending.pop()
        (y, x), (end_y, end_x) = flat[first], flat[last]
        dy, dx = end_y - y, end_x - x
        square = dy * dy + dx * dx
        farthest, split = TOLERANCE_METERS, None
        for index in range(first + 1, last):
            v, u = flat[index][0] - y, flat[index][1] - x
            along = min(1, max(0, (v * dy + u * dx) / square)) if square else 0
            distance = math.hypot(v - along * dy, u - along * dx)
            if distance > farthest:
                farthest, split = distance, index
        if split is not None:
            keep.add(split)
            pending += [(first, split), (split, last)]
    return [points[index] for index in sorted(keep)]


def compact(points):
    """Flatten a path to its first latitude and longitude, then the change to each next point."""
    steps = []
    previous = (0, 0)
    for lat, lng in simplify(points):
        point = (round(lat * UNITS_PER_DEGREE), round(lng * UNITS_PER_DEGREE))
        if point != previous:
            steps += [point[0] - previous[0], point[1] - previous[1]]
            previous = point
    return tuple(steps)


def read_paths(feed, used):
    shapes = {shape_id: {} for shape_id in used}
    for line, row in feed.rows("shapes.txt"):
        where = f"shapes.txt:{line}"
        points = shapes.get(row["shape_id"])
        if points is None:
            continue
        sequence = row["shape_pt_sequence"]
        if not sequence.isdecimal() or int(sequence) in points:
            raise rtd.FeedError(f"{where}: bad or duplicate shape_pt_sequence {sequence!r}")
        points[int(sequence)] = (
            rtd.coordinate(row["shape_pt_lat"], -90, 90, where),
            rtd.coordinate(row["shape_pt_lon"], -180, 180, where),
        )
    paths = {}
    for shape_id, points in shapes.items():
        path = compact([points[sequence] for sequence in sorted(points)]) if points else ()
        if len(path) < 4:
            raise rtd.FeedError(f"shape {shape_id!r} has no path in shapes.txt")
        paths[shape_id] = path
    return paths


def build(feed, catalog):
    stops = {row["stop_id"]: row for _, row in feed.rows("stops.txt")}
    rail_routes = {row[0] for row in catalog["routes"] if row[3] == "rail"}
    trips = {row["trip_id"]: row for _, row in feed.rows("trips.txt")}

    shapes = {}
    calls = {}
    drop_offs = set()
    rail_platforms = set()
    for _, row in feed.rows("stop_times.txt"):
        if row.get("drop_off_type", "") in rtd.SCHEDULED:
            drop_offs.add(row["stop_id"])
        elif row.get("pickup_type", "") not in rtd.SCHEDULED:
            continue
        trip = trips[row["trip_id"]]
        route_id, service_id = trip["route_id"], trip["service_id"]
        shapes.setdefault((route_id, trip.get("shape_id", "")), set()).add(service_id)
        calls.setdefault((route_id, row["stop_id"]), set()).add(service_id)
        if route_id in rail_routes:
            rail_platforms.add(row["stop_id"])

    def catalog_id(stop_id):
        parent = stops[stop_id].get("parent_station", "")
        return parent if parent and stop_id in rail_platforms else stop_id

    served = {}
    for (route_id, stop_id), service_ids in calls.items():
        served.setdefault((route_id, catalog_id(stop_id)), set()).update(service_ids)
    known = catalog_links(catalog)
    hiding_stops = {catalog_id(stop_id) for stop_id in drop_offs}
    if hiding_stops != {row[0] for row in catalog["stops"]} or known != {
        link: ids for link, ids in served.items() if link[1] in hiding_stops
    }:
        raise rtd.FeedError("scheduled stops do not match the catalog stops")

    paths = read_paths(feed, {shape_id for _, shape_id in shapes})
    lines = {row[0]: ({}, []) for row in catalog["routes"]}
    for (route_id, shape_id), service_ids in shapes.items():
        if route_id not in lines:
            raise rtd.FeedError(f"route {route_id} is not in the catalog")
        lines[route_id][0].setdefault(paths[shape_id], set()).update(service_ids)
    for route_id, stop_id in sorted(served.keys() - known.keys()):
        where = f"stop {stop_id}"
        stop = stops[stop_id]
        lines[route_id][1].append(
            [
                stop_id,
                stop["stop_name"],
                rtd.coordinate(stop["stop_lat"], -90, 90, where),
                rtd.coordinate(stop["stop_lon"], -180, 180, where),
                sorted(served[route_id, stop_id]),
            ]
        )

    return {
        "format": FORMAT,
        "schema": SCHEMA,
        "feedVersion": catalog["feedVersion"],
        "sha256": catalog["source"]["sha256"],
        "lines": [
            [route_id, [[sorted(ids), path] for path, ids in sorted(route_paths.items())], pickup_only]
            for route_id, (route_paths, pickup_only) in lines.items()
        ],
    }


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip")
    parser.add_argument("catalog", type=pathlib.Path)
    parser.add_argument("out", type=pathlib.Path)
    args = parser.parse_args(argv)
    try:
        content = import_lines(args.zip, json.loads(args.catalog.read_text("utf-8")))
    except (rtd.FeedError, zipfile.BadZipFile, OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        print(f"import-lines: {error}", file=sys.stderr)
        return 1
    text = rtd.encode(content)
    args.out.write_bytes(text.encode("utf-8"))
    paths = sum(len(line[1]) for line in content["lines"])
    stops = {stop[0] for line in content["lines"] for stop in line[2]}
    print(f"{len(content['lines'])} lines, {paths} paths, {len(stops)} pickup-only stops, {len(text)} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
