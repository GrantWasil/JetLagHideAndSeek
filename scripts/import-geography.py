"""Build the Live map's local geography files from downloaded source files.

Reads only local files. See docs/denver-geography.md for sources and refresh steps.

    python3 scripts/import-geography.py areas COUNTIES.geojson PLACES.geojson RETRIEVED_DATE
    uv run --no-project --with osmium==4.4.0 python scripts/import-geography.py landmarks EXTRACT.osm.pbf
"""

import argparse
import hashlib
import json
import math
import re
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "public-live" / "live"
AREAS_FILE = OUT / "denver-areas.json"
LANDMARKS_FILE = OUT / "denver-landmarks.json"

COVERAGE = [-105.9, 39.15, -104.2, 40.4]
DIGITS = 5

TIGERWEB = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb"
QUERY = (
    "query?where=STATE%3D%2708%27&geometry=-105.9,39.15,-104.2,40.4"
    "&geometryType=esriGeometryEnvelope&spatialRel=esriSpatialRelIntersects&inSR=4326"
    "&outFields=GEOID,BASENAME&returnGeometry=true&outSR=4326&geometryPrecision=6"
    "&maxAllowableOffset=0.000012&f=geojson"
)
COUNTY_QUERY = f"{TIGERWEB}/State_County/MapServer/1/{QUERY}"
PLACE_QUERY = f"{TIGERWEB}/Places_CouSub_ConCity_SubMCD/MapServer/4/{QUERY}"

EXTRACT_URL = "https://download.geofabrik.de/north-america/us/colorado/colorado-261220.osm.pbf"
CATEGORY_TAGS = {
    "cinema": ("amenity", "cinema"),
    "consulate": ("diplomatic", "consulate"),
    "golf_course": ("leisure", "golf_course"),
    "hospital": ("amenity", "hospital"),
    "library": ("amenity", "library"),
    "museum": ("tourism", "museum"),
    "park": ("leisure", "park"),
    "peak": ("natural", "peak"),
    "theme_park": ("tourism", "theme_park"),
    "zoo": ("tourism", "zoo"),
}
DUPLICATE_METERS = 150
MAX_NAME = 80
UNSAFE_NAME = re.compile(r"[\x00-\x1f\x7f<>]")


def digest(path, algorithm):
    with open(path, "rb") as file:
        return hashlib.file_digest(file, algorithm).hexdigest()


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    path.write_text(text + "\n", encoding="utf-8")
    print(f"wrote {path.relative_to(OUT.parent.parent)} ({len(text.encode())} bytes)")


def fail(message):
    sys.exit(f"import-geography: {message}")


def clean_ring(ring):
    rounded = []
    for lng, lat in ring:
        point = [round(lng, DIGITS), round(lat, DIGITS)]
        if not rounded or point != rounded[-1]:
            rounded.append(point)
    if rounded and rounded[0] != rounded[-1]:
        rounded.append(rounded[0])
    return rounded if len(rounded) >= 4 else None


def clean_geometry(geometry):
    if geometry["type"] == "Polygon":
        polygons = [geometry["coordinates"]]
    elif geometry["type"] == "MultiPolygon":
        polygons = geometry["coordinates"]
    else:
        fail(f"unexpected geometry {geometry['type']}")
    cleaned = []
    for polygon in polygons:
        outer = clean_ring(polygon[0])
        if outer is None:
            continue
        holes = [ring for ring in map(clean_ring, polygon[1:]) if ring is not None]
        cleaned.append([outer, *holes])
    if not cleaned:
        fail("a feature lost all of its polygons")
    return {"type": "MultiPolygon", "coordinates": cleaned}


def bbox(geometry):
    points = [p for polygon in geometry["coordinates"] for p in polygon[0]]
    lngs = [p[0] for p in points]
    lats = [p[1] for p in points]
    return [min(lngs), min(lats), max(lngs), max(lats)]


def intersects_coverage(box):
    west, south, east, north = COVERAGE
    return box[0] <= east and box[2] >= west and box[1] <= north and box[3] >= south


def area_features(path, level, id_length):
    source = json.loads(Path(path).read_text(encoding="utf-8"))
    features = []
    for feature in source["features"]:
        geoid = feature["properties"]["GEOID"]
        name = feature["properties"]["BASENAME"].strip()
        if not re.fullmatch(rf"08\d{{{id_length - 2}}}", geoid):
            fail(f"unexpected {level} GEOID {geoid!r}")
        if not name or UNSAFE_NAME.search(name) or len(name) > MAX_NAME - 7:
            fail(f"unusable {level} name {name!r}")
        geometry = clean_geometry(feature["geometry"])
        box = bbox(geometry)
        if not intersects_coverage(box):
            fail(f"{level} {name} lies outside the coverage envelope")
        features.append(
            {
                "type": "Feature",
                "id": geoid,
                "bbox": box,
                "properties": {"level": level, "name": name},
                "geometry": geometry,
            }
        )
    ids = [feature["id"] for feature in features]
    if len(set(ids)) != len(ids):
        fail(f"duplicate {level} GEOID")
    return sorted(features, key=lambda feature: feature["id"])


def build_areas(counties_path, places_path, retrieved):
    counties = area_features(counties_path, "county", 5)
    places = area_features(places_path, "place", 7)
    print(f"{len(counties)} counties, {len(places)} incorporated places")
    write_json(
        AREAS_FILE,
        {
            "type": "FeatureCollection",
            "metadata": {
                "attribution": "U.S. Census Bureau, TIGERweb",
                "coverage": COVERAGE,
                "retrieved": retrieved,
                "vintage": "Counties layer: January 1, 2026 vintage",
                "processing": f"Polygons normalized to MultiPolygon, coordinates rounded to {DIGITS} decimals",
                "sources": [
                    {"layer": "Counties", "query": COUNTY_QUERY, "sha256": digest(counties_path, "sha256")},
                    {"layer": "Incorporated Places", "query": PLACE_QUERY, "sha256": digest(places_path, "sha256")},
                ],
            },
            "features": counties + places,
        },
    )


def meters_between(a, b):
    lat = math.radians((a[0] + b[0]) / 2)
    dy = (a[0] - b[0]) * 111_320
    dx = (a[1] - b[1]) * 111_320 * math.cos(lat)
    return math.hypot(dx, dy)


def landmark_name(tags):
    name = " ".join((tags.get("name:en") or tags.get("name") or "").split())
    if not name or UNSAFE_NAME.search(name) or len(name) > MAX_NAME:
        return None
    return name


def landmark_position(element):
    if element.is_node():
        return element.location.lat, element.location.lon
    if element.is_area():
        points = [p for ring in element.outer_rings() for p in ring if p.location.valid()]
    else:
        points = [p for p in element.nodes if p.location.valid()]
    if not points:
        return None
    lats = [p.lat for p in points]
    lngs = [p.lon for p in points]
    return (max(lats) + min(lats)) / 2, (max(lngs) + min(lngs)) / 2


def read_landmarks(extract):
    import osmium

    tag_filter = osmium.filter.TagFilter(*CATEGORY_TAGS.values())
    processor = (
        osmium.FileProcessor(str(extract))
        .with_locations("sparse_mem_array")
        .with_areas(tag_filter)
        .with_filter(tag_filter)
    )
    west, south, east, north = COVERAGE
    found = []
    skipped_names = 0
    for element in processor:
        if element.is_relation() or (element.is_way() and element.is_closed()):
            continue
        tags = element.tags
        if tags.get("consulate") == "honorary_consul":
            continue
        name = landmark_name(tags)
        if name is None:
            skipped_names += bool(tags.get("name") or tags.get("name:en"))
            continue
        position = landmark_position(element)
        if position is None:
            continue
        lat, lng = round(position[0], DIGITS), round(position[1], DIGITS)
        if not (south <= lat <= north and west <= lng <= east):
            continue
        for category, (key, value) in CATEGORY_TAGS.items():
            if tags.get(key) == value:
                found.append((category, name, lat, lng, element.type_str() == "n"))
    return found, skipped_names


def name_key(name):
    return re.sub(r"[\W_]+", "", name.casefold())


def deduplicate(found):
    kept = {category: [] for category in CATEGORY_TAGS}
    seen = {}
    removed = 0
    for category, name, lat, lng, _ in sorted(found, key=lambda f: (f[0], f[1], f[4], f[2], f[3])):
        positions = seen.setdefault((category, name_key(name)), [])
        if any(meters_between((lat, lng), other) <= DUPLICATE_METERS for other in positions):
            removed += 1
            continue
        positions.append((lat, lng))
        kept[category].append([name, lat, lng])
    for places in kept.values():
        places.sort()
    return kept, removed


def extract_timestamp(extract):
    import osmium

    reader = osmium.io.Reader(str(extract), osmium.osm.osm_entity_bits.NOTHING)
    try:
        return reader.header().get("osmosis_replication_timestamp")
    finally:
        reader.close()


def build_landmarks(extract):
    found, skipped_names = read_landmarks(extract)
    landmarks, removed = deduplicate(found)
    counts = {category: len(places) for category, places in landmarks.items()}
    print(f"{len(found)} matches, {removed} duplicates removed, {skipped_names} unusable names skipped")
    print(json.dumps(counts))
    if any(count == 0 for count in counts.values()):
        fail("a category has no landmarks")
    write_json(
        LANDMARKS_FILE,
        {
            "attribution": "© OpenStreetMap contributors",
            "license": {
                "name": "Open Database License (ODbL) 1.0",
                "url": "https://opendatacommons.org/licenses/odbl/1-0/",
            },
            "copyright": "https://www.openstreetmap.org/copyright",
            "notice": "Derived from OpenStreetMap. Community-mapped, not complete or authoritative.",
            "source": {
                "url": EXTRACT_URL,
                "md5": digest(extract, "md5"),
                "timestamp": extract_timestamp(extract),
            },
            "bounds": COVERAGE,
            "position": "OSM node, or center of the way or area bounding box",
            "landmarks": landmarks,
        },
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    areas = commands.add_parser("areas")
    areas.add_argument("counties", type=Path)
    areas.add_argument("places", type=Path)
    areas.add_argument("retrieved", help="date the TIGERweb queries ran, YYYY-MM-DD")
    landmarks = commands.add_parser("landmarks")
    landmarks.add_argument("extract", type=Path)
    args = parser.parse_args()
    if args.command == "areas":
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", args.retrieved):
            fail("retrieved must be YYYY-MM-DD")
        build_areas(args.counties, args.places, args.retrieved)
    else:
        build_landmarks(args.extract)


if __name__ == "__main__":
    main()
