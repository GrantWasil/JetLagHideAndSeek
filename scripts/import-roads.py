"""Build the Live map's highway and major road centerlines from downloaded CDOT files.

Reads only local files. HIGHWAYS_URL and ROADS_URL below are the queries to download.

    python3 -I scripts/import-roads.py "$CDOT_HIGHWAYS" "$CDOT_ROADS" public-live/live
"""

import argparse
import hashlib
import json
import math
import re
import sys
from collections import defaultdict
from pathlib import Path

BOUNDS = (-105.64, 39.38, -104.56, 40.27)
DIGITS = 6
SIMPLIFY_METERS = 5
METERS_PER_DEGREE = 6_371_008.8 * math.pi / 180

HIGHWAYS_PAGE = "https://data.colorado.gov/Transportation/Highway-Routes-in-Colorado/pz4t-parz"
HIGHWAYS_URL = "https://data.colorado.gov/resource/pz4t-parz.geojson?$limit=10000&$order=route&$select=route,the_geom"
ROADS_PAGE = "https://data.colorado.gov/Transportation/Major-Roads-in-Colorado/ah2h-6fx9"
ROADS_URL = (
    "https://data.colorado.gov/resource/ah2h-6fx9.geojson"
    "?$select=objectid%2croutename%2cfuncclassi%2cgeometry"
    "&$where=intersects%28geometry%2c+%22POLYGON%28%28-105.64+39.38%2c+-104.56+39.38%2c"
    "+-104.56+40.27%2c+-105.64+40.27%2c+-105.64+39.38%29%29%22%29&$order=objectid&$limit=50000"
)

INTERSTATES = {25, 70, 76, 225, 270}
US_HIGHWAYS = {6, 24, 34, 36, 40, 50, 84, 85, 87, 138, 160, 285, 287, 350, 385, 400, 491, 550}
BELTWAY = {"470A": "C-470", "470B": "E-470", "470N": "Northwest Parkway", "470W": "C-470"}
WORDS = {
    "AV": "Ave",
    "BD": "Blvd",
    "CI": "Cir",
    "CR": "CR",
    "DTC": "DTC",
    "LP": "Loop",
    "PY": "Pkwy",
    "SH": "SH",
    "TR": "Trl",
    "WCR": "WCR",
    "WY": "Way",
}


def fail(message):
    sys.exit(f"import-roads: {message}")


def highway_name(route):
    if not re.fullmatch(r"\d{3}[A-Z]", route):
        fail(f"unexpected route {route!r}")
    number = int(route[:3])
    shield = "I-" if number in INTERSTATES else "US " if number in US_HIGHWAYS else "CO "
    return BELTWAY.get(route, f"{shield}{number}")


def word_case(match):
    word = match[0]
    if re.search(r"\d", word):
        return word.lower() if re.fullmatch(r"\d+(ST|ND|RD|TH)", word) else word
    if re.fullmatch(r"MC[A-Z]{3,}", word):
        return "Mc" + word[2:].capitalize()
    return WORDS.get(word, word.capitalize())


def street_name(source):
    """Name a street alike on both sides of a city limit: W ALAMEDA AVE and ALAMEDA AV are one road."""
    name = " ".join(source.upper().split())
    if not name:
        fail("a road has no name")
    number = re.fullmatch(r"(\d{1,3})(\.0)?", name)
    if number:
        return f"County Rd {number[1]}"
    name = re.sub(r"^[NSEW] (?!(ST|AVE?|RD)$)", "", name)
    return re.sub(r"[0-9A-Z]+", word_case, name)


def round_line(points):
    line = []
    for lng, lat in points:
        point = (round(lng, DIGITS), round(lat, DIGITS))
        if not line or point != line[-1]:
            line.append(point)
    return line


def read_links(path, field, label):
    links = []
    for feature in json.loads(Path(path).read_text(encoding="utf-8"))["features"]:
        geometry = feature["geometry"]
        if geometry["type"] == "LineString":
            lines = [geometry["coordinates"]]
        elif geometry["type"] == "MultiLineString":
            lines = geometry["coordinates"]
        else:
            fail(f"unexpected geometry {geometry['type']}")
        name = label(feature["properties"][field])
        links += [(name, line) for line in map(round_line, lines) if len(line) > 1]
    return links


def join_links(links):
    """Chain links that share a name, but only through a point where exactly two of their ends meet."""
    ends = defaultdict(list)
    for index, (name, line) in enumerate(links):
        ends[name, line[0]].append(index)
        ends[name, line[-1]].append(index)
    used = set()

    def extend(name, line):
        while len(meeting := ends[name, line[-1]]) == 2:
            following = next((index for index in meeting if index not in used), None)
            if following is None:
                return
            used.add(following)
            link = links[following][1]
            line += link[1:] if link[0] == line[-1] else link[-2::-1]

    roads = []
    for index, (name, link) in enumerate(links):
        if index in used:
            continue
        used.add(index)
        line = list(link)
        extend(name, line)
        line.reverse()
        extend(name, line)
        roads.append((name, line if line[0] <= line[-1] else line[::-1]))
    return roads


def inside_span(a, b):
    """Return the part of a segment that lies inside BOUNDS, as two fractions of its length."""
    west, south, east, north = BOUNDS
    enter, leave = 0.0, 1.0
    for start, end, low, high in ((a[0], b[0], west, east), (a[1], b[1], south, north)):
        step = end - start
        if step == 0:
            if not low <= start <= high:
                return None
            continue
        first, last = sorted(((low - start) / step, (high - start) / step))
        enter, leave = max(enter, first), min(leave, last)
    return (enter, leave) if enter < leave else None


def clip_line(line):
    """Cut a line at BOUNDS. Each stretch inside becomes its own line."""
    pieces = []
    connected = False
    for a, b in zip(line, line[1:]):
        span = inside_span(a, b)
        if span is None:
            connected = False
            continue
        enter, leave = span
        if not connected:
            pieces.append([a if enter == 0 else (a[0] + (b[0] - a[0]) * enter, a[1] + (b[1] - a[1]) * enter)])
        pieces[-1].append(b if leave == 1 else (a[0] + (b[0] - a[0]) * leave, a[1] + (b[1] - a[1]) * leave))
        connected = leave == 1
    return [piece for piece in map(round_line, pieces) if len(piece) > 1]


def meters_from_segment(point, a, b):
    east = METERS_PER_DEGREE * math.cos(math.radians(point[1]))
    ax, ay = (a[0] - point[0]) * east, (a[1] - point[1]) * METERS_PER_DEGREE
    dx, dy = (b[0] - a[0]) * east, (b[1] - a[1]) * METERS_PER_DEGREE
    length = dx * dx + dy * dy
    along = min(1, max(0, -(ax * dx + ay * dy) / length)) if length else 0
    return math.hypot(ax + along * dx, ay + along * dy)


def simplify(line):
    """Drop points that lie within SIMPLIFY_METERS of the line without them (Douglas-Peucker)."""
    kept = {0, len(line) - 1}
    spans = [(0, len(line) - 1)]
    while spans:
        first, last = spans.pop()
        distance, farthest = max(
            ((meters_from_segment(line[i], line[first], line[last]), i) for i in range(first + 1, last)),
            default=(0, 0),
        )
        if distance > SIMPLIFY_METERS:
            kept.add(farthest)
            spans += [(first, farthest), (farthest, last)]
    return [line[i] for i in sorted(kept)]


def build_roads(links):
    roads = [(name, simplify(piece)) for name, line in join_links(links) for piece in clip_line(line)]
    if not roads:
        fail("no road crosses the map bounds")
    return sorted(road for road in roads if len(set(road[1])) > 1)


def encode_path(line):
    path = []
    lng = lat = 0
    for point in line:
        x, y = (round(value * 10**DIGITS) for value in point)
        path += [x - lng, y - lat]
        lng, lat = x, y
    return path


def road_file(kind, dataset, page, url, source, roads):
    head = {
        "format": "denver-roads",
        "schema": 1,
        "kind": kind,
        "attribution": "Colorado Department of Transportation",
        "license": "Public Domain",
        "notice": "Mapped route lines, simplified for the game. Not a survey of the road or its median.",
        "source": {
            "dataset": dataset,
            "page": page,
            "url": url,
            "sha256": hashlib.sha256(Path(source).read_bytes()).hexdigest(),
        },
        "bounds": BOUNDS,
        "simplifiedMeters": SIMPLIFY_METERS,
        "encoding": "[name, path]. A path holds longitude, latitude pairs in millionths of a degree. "
        "The first pair is a position and each later pair is the step from the point before it.",
    }

    def compact(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

    rows = ",\n".join(compact([name, encode_path(line)]) for name, line in roads)
    return f'{compact(head)[:-1]},"roads":[\n{rows}\n]}}\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("highways", type=Path, help="GeoJSON from HIGHWAYS_URL")
    parser.add_argument("roads", type=Path, help="GeoJSON from ROADS_URL")
    parser.add_argument("out", type=Path, help="folder to write the two files to")
    args = parser.parse_args()
    highways = build_roads(read_links(args.highways, "route", highway_name))
    roads = build_roads(read_links(args.roads, "routename", street_name))
    files = {
        "denver-highways.json": road_file(
            "highways", "Highway Routes in Colorado", HIGHWAYS_PAGE, HIGHWAYS_URL, args.highways, highways
        ),
        "denver-roads.json": road_file("roads", "Major Roads in Colorado", ROADS_PAGE, ROADS_URL, args.roads, roads),
    }
    for (name, text), built in zip(files.items(), (highways, roads)):
        (args.out / name).write_text(text, encoding="utf-8")
        points = sum(len(line) for _, line in built)
        print(f"{name}: {len(built)} roads, {points} points, {len(text.encode())} bytes")


if __name__ == "__main__":
    main()
