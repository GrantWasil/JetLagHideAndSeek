import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
SCRIPT = pathlib.Path(__file__).with_name("import-lines.py")
LIVE = SCRIPT.parent.parent / "public-live" / "live"


def load(name):
    path = SCRIPT.with_name(name)
    spec = importlib.util.spec_from_file_location(path.stem.replace("-", "_"), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


import_lines = load("import-lines.py")
rtd = import_lines.rtd
fixtures = load("test_import_rtd.py")
TRIPS = "route_id,service_id,trip_id,shape_id\nL,WK,t1,rail\nL,SU,t2,rail-sunday\n7,WK,t3,west\n7,WK2,t4,east\n"
SHAPES = "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n"
RAIL = "rail,39.7,-105.0,1\nrail,39.70002,-104.995,2\nrail,39.7,-104.99,3\n"
SUNDAY = "rail-sunday,39.7,-105.0,1\nrail-sunday,39.7,-104.99,2\n"
WEST = "west,39.72,-105.02,10\nwest,39.71,-105.01,1\nwest,39.72,-105.01,9\n"
EAST = "east,39.72,-105.02,1\neast,39.72,-105.01,2\neast,39.71,-105.01,3\n"
FEED = {**fixtures.FEED, "trips.txt": TRIPS, "shapes.txt": SHAPES + RAIL + SUNDAY + WEST + EAST}


def export(files):
    with tempfile.TemporaryDirectory() as folder:
        feed = fixtures.write_zip(folder, files)
        return import_lines.import_lines(feed, rtd.import_feed(feed, "https://example.com/feed.zip"))


def export_rail(points):
    content = export({**FEED, "shapes.txt": SHAPES + points + SUNDAY + WEST + EAST})
    return next(path for services, path in content["lines"][1][1] if "WK" in services)


def run_cli(feed, catalog, out):
    return subprocess.run(
        [sys.executable, "-I", str(SCRIPT), str(feed), str(catalog), str(out)],
        capture_output=True,
        text=True,
    )


class LinesTests(unittest.TestCase):
    def test_exports_each_path_with_its_services_and_pickup_only_stops(self):
        content = export(FEED)
        self.assertEqual((content["format"], content["schema"], content["feedVersion"]), ("denver-lines", 1, "test-1"))
        self.assertEqual(
            content["lines"],
            [
                [
                    "7",
                    [
                        [["WK"], (3971000, -10501000, 1000, 0, 0, -1000)],
                        [["WK2"], (3972000, -10502000, 0, 1000, -1000, 0)],
                    ],
                    [["G1", "Lake Station Gate A", 39.7003, -105.0003, ["WK"]]],
                ],
                ["L", [[["SU", "WK"], (3970000, -10500000, 0, 1000)]], []],
            ],
        )

    def test_drops_only_points_within_three_meters_of_the_path(self):
        ends = "rail,39.7,-105.0,1\nrail,39.7,-104.99,3\n"
        self.assertEqual(export_rail(ends + "rail,39.70002,-104.995,2\n"), (3970000, -10500000, 0, 1000))
        self.assertEqual(
            export_rail(ends + "rail,39.70003,-104.995,2\n"),
            (3970000, -10500000, 3, 500, -3, 500),
        )

    def test_keeps_loops_and_out_and_back_spurs(self):
        self.assertEqual(
            export_rail("rail,39.7,-105.0,1\nrail,39.71,-105.0,2\nrail,39.71,-104.99,3\nrail,39.7,-105.0,4\n"),
            (3970000, -10500000, 1000, 0, 0, 1000, -1000, -1000),
        )
        self.assertEqual(
            export_rail("rail,39.7,-105.0,1\nrail,39.7,-104.98,2\nrail,39.7,-104.99,3\n"),
            (3970000, -10500000, 0, 2000, 0, -1000),
        )

    def test_rejects_feeds_without_a_real_path_for_every_trip(self):
        rest = SUNDAY + WEST + EAST
        without = {name: text for name, text in FEED.items() if name != "shapes.txt"}
        cases = {
            "no shapes file": without,
            "no sequence column": {**FEED, "shapes.txt": "shape_id,shape_pt_lat,shape_pt_lon\nrail,39.7,-105\n"},
            "no shape column": {**FEED, "trips.txt": fixtures.FEED["trips.txt"]},
            "trip without a shape": {**FEED, "trips.txt": TRIPS.replace("t1,rail", "t1,")},
            "unknown shape": {**FEED, "trips.txt": TRIPS.replace("t1,rail", "t1,lost")},
            "one point": {**FEED, "shapes.txt": SHAPES + "rail,39.7,-105.0,1\n" + rest},
            "one place": {**FEED, "shapes.txt": SHAPES + "rail,39.7,-105.0,1\nrail,39.7,-105.0,2\n" + rest},
            "repeated sequence": {**FEED, "shapes.txt": SHAPES + RAIL + "rail,39.8,-105.0,3\n" + rest},
            "bad sequence": {**FEED, "shapes.txt": SHAPES + RAIL + "rail,39.8,-105.0,x\n" + rest},
            "bad coordinate": {**FEED, "shapes.txt": SHAPES + RAIL + "rail,95,-105.0,4\n" + rest},
        }
        for label, files in cases.items():
            with self.subTest(label), self.assertRaises(rtd.FeedError):
                export(files)

    def test_rejects_a_catalog_that_does_not_match_the_zip(self):
        with tempfile.TemporaryDirectory() as folder:
            feed = fixtures.write_zip(folder, FEED)
            catalog = rtd.import_feed(feed, "https://example.com/feed.zip")
            cases = {
                "another ZIP": {"source": {**catalog["source"], "sha256": "0" * 64}},
                "a missing stop": {"stops": catalog["stops"][1:]},
                "a missing stop link": {"stops": [[*catalog["stops"][0][:6], []], *catalog["stops"][1:]]},
                "a missing line": {"routes": [*catalog["routes"][:1], ["X", "X", "X", "rail", ""]]},
                "other service sets": {"serviceSets": [[0] for _ in catalog["serviceSets"]]},
                "another format": {"format": "other"},
            }
            for label, change in cases.items():
                with self.subTest(label), self.assertRaises(rtd.FeedError):
                    import_lines.import_lines(feed, {**catalog, **change})

    def test_cli_repeats_byte_for_byte_and_keeps_the_file_on_error(self):
        with tempfile.TemporaryDirectory() as name:
            folder = pathlib.Path(name)
            feed = fixtures.write_zip(folder, FEED)
            catalog = folder / "catalog.json"
            catalog.write_text(rtd.encode(rtd.import_feed(feed, "https://example.com/feed.zip")), "utf-8")
            out = folder / "lines.json"
            self.assertEqual(run_cli(feed, catalog, out).returncode, 0)
            first = out.read_bytes()
            self.assertEqual([line[0] for line in json.loads(first)["lines"]], ["7", "L"])
            self.assertEqual(run_cli(feed, catalog, out).returncode, 0)
            self.assertEqual(out.read_bytes(), first)

            broken = folder / "broken.json"
            broken.write_text("{")
            other = folder / "other"
            other.mkdir()
            changed = fixtures.write_zip(other, {**FEED, "extra.txt": "x"})
            for label, arguments, message in (
                ("changed ZIP", (changed, catalog), "different ZIP"),
                ("missing ZIP", (folder / "none.zip", catalog), "none.zip"),
                ("broken catalog", (feed, broken), "Expecting"),
            ):
                with self.subTest(label):
                    result = run_cli(*arguments, out)
                    self.assertEqual(result.returncode, 1)
                    self.assertTrue(result.stderr.startswith("import-lines: "), result.stderr)
                    self.assertIn(message, result.stderr)
                    self.assertEqual(out.read_bytes(), first)

    @unittest.skipUnless(os.environ.get("RTD_ZIP"), "set RTD_ZIP to check the published file")
    def test_published_file_matches_the_zip(self):
        with tempfile.TemporaryDirectory() as folder:
            out = pathlib.Path(folder) / "lines.json"
            result = run_cli(os.environ["RTD_ZIP"], LIVE / "denver-transit.json", out)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(out.read_bytes(), (LIVE / "denver-lines.json").read_bytes())


if __name__ == "__main__":
    unittest.main()
