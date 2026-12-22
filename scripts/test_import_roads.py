import hashlib
import importlib.util
import json
import math
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
SCRIPT = pathlib.Path(__file__).with_name("import-roads.py")
LIVE = SCRIPT.parent.parent / "public-live" / "live"
FILES = ("denver-highways.json", "denver-roads.json")
spec = importlib.util.spec_from_file_location("import_roads", SCRIPT)
import_roads = importlib.util.module_from_spec(spec)
spec.loader.exec_module(import_roads)

WEST, SOUTH, EAST, NORTH = -105.64, 39.38, -104.56, 40.27
A, B, C, D = (-105.0, 39.7), (-104.99, 39.71), (-104.98, 39.7), (-104.97, 39.72)
HIGHWAY = ("025A", [(-105.0, 39.6), (-105.0, 39.8)])


def collection(field, rows):
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {field: name},
                "geometry": {"type": "LineString", "coordinates": line},
            }
            for name, line in rows
        ],
    }


def run_cli(highways, roads, out):
    return subprocess.run(
        [sys.executable, "-I", str(SCRIPT), str(highways), str(roads), str(out)], capture_output=True, text=True
    )


def decode(file):
    roads = []
    for name, path in file["roads"]:
        line = []
        lng = lat = 0
        for i in range(0, len(path), 2):
            lng, lat = lng + path[i], lat + path[i + 1]
            line.append((lng / 1e6, lat / 1e6))
        roads.append((name, line))
    return roads


def build(highways=(HIGHWAY,), roads=(("MAIN ST", [A, B]),)):
    """Run the command on small sources and read back the lines it publishes."""
    with tempfile.TemporaryDirectory() as name:
        folder = pathlib.Path(name)
        (folder / "h.json").write_text(json.dumps(collection("route", highways)))
        (folder / "r.json").write_text(json.dumps(collection("routename", roads)))
        result = run_cli(folder / "h.json", folder / "r.json", folder)
        if result.returncode:
            raise AssertionError(result.stderr)
        return [decode(json.loads((folder / file).read_text())) for file in FILES]


def build_streets(*roads):
    return build(roads=roads)[1]


def meters_to_line(point, line):
    east = 111_195 * math.cos(math.radians(point[1]))
    nearest = math.inf
    for a, b in zip(line, line[1:]):
        ax, ay = (a[0] - point[0]) * east, (a[1] - point[1]) * 111_195
        dx, dy = (b[0] - a[0]) * east, (b[1] - a[1]) * 111_195
        length = dx * dx + dy * dy
        t = min(1, max(0, -(ax * dx + ay * dy) / length)) if length else 0
        nearest = min(nearest, math.hypot(ax + t * dx, ay + t * dy))
    return nearest


class ImportRoadsTests(unittest.TestCase):
    def test_labels_highways_by_their_shields(self):
        routes = {
            "025A": "I-25",
            "070A": "I-70",
            "076A": "I-76",
            "225A": "I-225",
            "270A": "I-270",
            "470A": "C-470",
            "470B": "E-470",
            "470N": "Northwest Parkway",
            "006G": "US 6",
            "036B": "US 36",
            "040C": "US 40",
            "085B": "US 85",
            "285D": "US 285",
            "287C": "US 287",
            "093A": "CO 93",
        }
        for route, name in routes.items():
            with self.subTest(route):
                self.assertEqual(build(highways=[(route, [A, B])])[0], [(name, [A, B])])

    def test_labels_streets_as_signs_do(self):
        names = {
            "COLORADO BD": "Colorado Blvd",
            "W 38TH AVE": "38th Ave",
            "PICADILLY  RD": "Picadilly Rd",
            "S DTC BLVD": "DTC Blvd",
            "MCCASLIN BD": "McCaslin Blvd",
            "PARK AVE W": "Park Ave W",
            "TURKEY CREEK RD (HWY 73)": "Turkey Creek Rd (Hwy 73)",
            "13": "County Rd 13",
            "186.0": "County Rd 186",
            "E ST": "E St",
        }
        for source, name in names.items():
            with self.subTest(source):
                self.assertEqual(build_streets((source, [A, B])), [(name, [A, B])])

    def test_joins_links_end_to_end_whichever_way_they_were_drawn(self):
        links = ([A, B], [B, C], [C, D])
        for flips in range(8):
            with self.subTest(flips=flips):
                rows = [("MAIN ST", link[::-1] if flips >> i & 1 else link) for i, link in enumerate(links)]
                self.assertEqual(build_streets(*rows), [("Main St", [A, B, C, D])])
                self.assertEqual(build_streets(*reversed(rows)), [("Main St", [A, B, C, D])])

    def test_joins_one_street_across_a_city_limit(self):
        self.assertEqual(
            build_streets(("W ALAMEDA AVE", [A, B]), ("ALAMEDA AV", [B, C])), [("Alameda Ave", [A, B, C])]
        )

    def test_joins_ends_that_match_at_the_published_precision(self):
        near = (B[0] + 2e-7, B[1] - 2e-7)
        self.assertEqual(build_streets(("MAIN ST", [A, B]), ("MAIN ST", [near, C])), [("Main St", [A, B, C])])

    def test_keeps_streets_and_forks_apart(self):
        self.assertEqual(
            build_streets(("MAIN ST", [A, B]), ("ELM ST", [B, C])), [("Elm St", [B, C]), ("Main St", [A, B])]
        )
        fork = [("MAIN ST", [A, B]), ("MAIN ST", [B, C]), ("MAIN ST", [B, D])]
        self.assertEqual(build_streets(*fork), [("Main St", [A, B]), ("Main St", [B, C]), ("Main St", [B, D])])

    def test_a_cross_street_does_not_break_a_road(self):
        self.assertEqual(
            build_streets(("MAIN ST", [A, B]), ("MAIN ST", [B, C]), ("ELM ST", [B, D])),
            [("Elm St", [B, D]), ("Main St", [A, B, C])],
        )

    def test_a_loop_is_walked_once(self):
        [(name, line)] = build_streets(("MAIN ST", [A, B]), ("MAIN ST", [C, B]), ("MAIN ST", [C, A]))
        self.assertEqual((name, len(line), line[0]), ("Main St", 4, line[-1]))
        self.assertEqual(set(line), {A, B, C})
        [(_, ring)] = build_streets(("MAIN ST", [A, B, C, A]))
        self.assertIn(ring, ([A, B, C, A], [A, C, B, A]))

    def test_cuts_a_road_where_it_leaves_the_map(self):
        out_and_back = [(-105.0, 40.26), (-105.0, 40.28), (-104.9, 40.28), (-104.9, 40.25)]
        self.assertEqual(
            build_streets(("MAIN ST", out_and_back)),
            [("Main St", [(-105.0, 40.26), (-105.0, NORTH)]), ("Main St", [(-104.9, NORTH), (-104.9, 40.25)])],
        )
        crossing = [(-105.7, 39.7), (-104.5, 39.7)]
        self.assertEqual(build_streets(("MAIN ST", crossing)), [("Main St", [(WEST, 39.7), (EAST, 39.7)])])
        outside = ("ELM ST", [(-105.0, 39.3), (-104.9, 39.3)])
        self.assertEqual(build_streets(("MAIN ST", [A, B]), outside), [("Main St", [A, B])])

    def test_simplifying_drops_wobble_and_keeps_bends(self):
        meter = 1 / 111_195
        for offset, kept in ((4, False), (6, True)):
            with self.subTest(offset=offset):
                middle = (-104.99, round(39.7 + offset * meter, 6))
                [(_, line)] = build_streets(("MAIN ST", [(-105.0, 39.7), middle, (-104.98, 39.7)]))
                self.assertEqual(middle in line, kept)

    def test_records_the_source_and_license(self):
        with tempfile.TemporaryDirectory() as name:
            folder = pathlib.Path(name)
            sources = [folder / "h.json", folder / "r.json"]
            sources[0].write_text(json.dumps(collection("route", [HIGHWAY])))
            sources[1].write_text(json.dumps(collection("routename", [("MAIN ST", [A, B])])))
            self.assertEqual(run_cli(*sources, folder).returncode, 0)
            for source, file, dataset in zip(sources, FILES, ("pz4t-parz", "ah2h-6fx9")):
                published = json.loads((folder / file).read_text())
                self.assertEqual(published["license"], "Public Domain")
                self.assertEqual(published["source"]["sha256"], hashlib.sha256(source.read_bytes()).hexdigest())
                self.assertIn(dataset, published["source"]["url"])

    def test_a_bad_source_leaves_the_files_alone(self):
        with tempfile.TemporaryDirectory() as name:
            folder = pathlib.Path(name)
            good, bad = folder / "good.json", folder / "bad.json"
            good.write_text(json.dumps(collection("route", [HIGHWAY])))
            bad.write_text(json.dumps(collection("routename", [(" ", [A, B])])))
            for file in FILES:
                (folder / file).write_text("before")
            self.assertEqual(run_cli(good, bad, folder).returncode, 1)
            self.assertEqual([(folder / file).read_text() for file in FILES], ["before", "before"])


@unittest.skipUnless(
    os.environ.get("CDOT_HIGHWAYS") and os.environ.get("CDOT_ROADS"),
    "set CDOT_HIGHWAYS and CDOT_ROADS to check the published files",
)
class PublishedFileTests(unittest.TestCase):
    def test_published_files_match_the_downloads(self):
        with tempfile.TemporaryDirectory() as folder:
            result = run_cli(os.environ["CDOT_HIGHWAYS"], os.environ["CDOT_ROADS"], folder)
            self.assertEqual(result.returncode, 0, result.stderr)
            for file in FILES:
                self.assertEqual((pathlib.Path(folder) / file).read_bytes(), (LIVE / file).read_bytes(), file)

    def test_every_cdot_highway_point_on_the_map_is_within_the_tolerance(self):
        published = {}
        for name, line in decode(json.loads((LIVE / FILES[0]).read_text())):
            published.setdefault(name, []).append(line)
        routes = json.loads(pathlib.Path(os.environ["CDOT_HIGHWAYS"]).read_text())["features"]
        checked = set()
        for route in routes:
            name = import_roads.highway_name(route["properties"]["route"])
            for lng, lat in route["geometry"]["coordinates"]:
                if WEST <= lng <= EAST and SOUTH <= lat <= NORTH:
                    checked.add(name)
                    distance = min(meters_to_line((lng, lat), line) for line in published[name])
                    self.assertLess(distance, 5.2, (name, lng, lat))
        self.assertEqual(checked, set(published))


if __name__ == "__main__":
    unittest.main()
