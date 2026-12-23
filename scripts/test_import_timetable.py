import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest
import zipfile

sys.dont_write_bytecode = True
SCRIPT = pathlib.Path(__file__).with_name("import-timetable.py")
LIVE = SCRIPT.parent.parent / "public-live" / "live"


def load(name):
    path = SCRIPT.with_name(name)
    spec = importlib.util.spec_from_file_location(path.stem.replace("-", "_"), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


import_timetable = load("import-timetable.py")
rtd = import_timetable.rtd
fixtures = load("test_import_rtd.py")
FEED = fixtures.FEED
HEADER = "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type\n"


def export(files):
    with tempfile.TemporaryDirectory() as folder:
        feed = fixtures.write_zip(folder, files)
        catalog = rtd.import_feed(feed, "https://example.com/feed.zip")
        return import_timetable.import_timetable(feed, catalog)


def run_cli(feed, catalog, out):
    return subprocess.run(
        [sys.executable, "-I", str(SCRIPT), str(feed), str(catalog), str(out)],
        capture_output=True,
        text=True,
    )


class TimetableTests(unittest.TestCase):
    def test_exports_raw_platforms_and_each_service(self):
        files = export(FEED)
        self.assertEqual(
            sorted(files),
            ["platforms.json", "service-SU.json", "service-WK.json", "service-WK2.json"],
        )
        self.assertEqual(
            files["platforms.json"]["platforms"],
            [
                ["B1", 39.71, -105.01],
                ["B2", 39.72, -105.02],
                ["B3", 39.73, -105.03],
                ["G1", 39.7003, -105.0003, "G1", "ST"],
                ["P1", 39.7001, -105.0001, "ST"],
                ["P2", 39.7002, -105.0002, "ST"],
            ],
        )
        self.assertEqual(
            files["service-WK.json"]["patterns"],
            [
                [(13, 0, 0, 3, 300, 0, 4, 300, 0, 10, 300, 0), [28800], "7", None],
                [(17, 0, 0, 22, 600, 0), [28800], "L", None],
            ],
        )
        self.assertEqual(files["service-WK.json"]["service"], "WK")
        self.assertEqual({file["feedVersion"] for file in files.values()}, {"test-1"})

    def test_merges_trips_only_when_every_call_matches(self):
        files = export(
            {
                **FEED,
                "trips.txt": "route_id,service_id,trip_id\n7,WK,late\n7,WK,early\n7,WK,twin\n7,WK,waits\n7,WK,fast\n",
                "stop_times.txt": HEADER + "late,24:10:00,24:10:00,B3,9,1,0\n"
                "late,23:55:30,23:56:00,B1,2,0,1\n"
                "early,08:00:00,08:00:30,B1,1,0,1\n"
                "early,08:14:30,08:14:30,B3,2,1,0\n"
                "twin,08:00:00,08:00:30,B1,1,0,1\n"
                "twin,08:14:30,08:14:30,B3,2,1,0\n"
                "waits,08:00:00,08:02:00,B1,1,0,1\n"
                "waits,08:16:00,08:16:00,B3,2,1,0\n"
                "fast,08:05:00,08:05:30,B1,1,0,1\n"
                "fast,08:10:30,08:10:30,B3,2,1,0\n",
            }
        )
        self.assertEqual(
            files["service-WK.json"]["patterns"],
            [
                [(1, 0, 30, 6, 300, 0), [29100], "7", None],
                [(1, 0, 30, 6, 840, 0), [28800, 86130], "7", None],
                [(1, 0, 120, 6, 840, 0), [28800], "7", None],
            ],
        )

    def test_keeps_lines_and_directions_apart_when_every_call_matches(self):
        trips = {
            "a": ("L", "1", "08:00:00", "08:10:00"),
            "b": ("7", "1", "08:00:00", "08:10:00"),
            "c": ("7", "0", "08:00:00", "08:10:00"),
            "d": ("7", "", "08:00:00", "08:10:00"),
            "e": ("7", "0", "09:00:00", "09:10:00"),
        }
        files = export(
            {
                **FEED,
                "trips.txt": "route_id,service_id,trip_id,direction_id\n"
                + "".join(f"{route},WK,{trip},{direction}\n" for trip, (route, direction, _, _) in trips.items()),
                "stop_times.txt": HEADER
                + "".join(
                    f"{trip},{leave},{leave},B1,1,0,1\n{trip},{arrive},{arrive},B3,2,1,0\n"
                    for trip, (_, _, leave, arrive) in trips.items()
                ),
            }
        )
        calls = (1, 0, 0, 6, 600, 0)
        self.assertEqual(
            files["service-WK.json"]["patterns"],
            [
                [calls, [28800], "7", None],
                [calls, [28800, 32400], "7", 0],
                [calls, [28800], "7", 1],
                [calls, [28800], "L", 1],
            ],
        )

    def test_rejects_feeds_it_cannot_time(self):
        row = "t1,08:00:00,08:00:00,P1,1,0,1\n"
        cases = {
            "blank time": {"stop_times.txt": HEADER + row + "t1,,,P2,2,1,0\n"},
            "backwards": {"stop_times.txt": HEADER + row + "t1,07:59:59,08:01:00,P2,2,1,0\n"},
            "frequencies": {"frequencies.txt": "trip_id,start_time,end_time,headway_secs\n"},
            "unknown direction": {
                "trips.txt": "route_id,service_id,trip_id,direction_id\nL,WK,t1,2\nL,SU,t2,0\n7,WK,t3,0\n7,WK2,t4,0\n"
            },
        }
        for label, change in cases.items():
            with self.subTest(label), self.assertRaises(rtd.FeedError):
                export({**FEED, **change})

    def test_rejects_a_catalog_from_another_zip(self):
        with tempfile.TemporaryDirectory() as folder:
            feed = fixtures.write_zip(folder, FEED)
            catalog = rtd.import_feed(feed, "https://example.com/feed.zip")
            for change in (
                {"source": {**catalog["source"], "sha256": "0" * 64}},
                {"stops": catalog["stops"][1:]},
                {"routes": catalog["routes"][1:]},
            ):
                with self.assertRaises(rtd.FeedError):
                    import_timetable.import_timetable(feed, {**catalog, **change})

    def test_cli_repeats_byte_for_byte_and_keeps_files_on_error(self):
        with tempfile.TemporaryDirectory() as name:
            folder = pathlib.Path(name)
            feed = fixtures.write_zip(folder, FEED)
            catalog = folder / "catalog.json"
            catalog.write_text(rtd.encode(rtd.import_feed(feed, "https://example.com/feed.zip")), "utf-8")
            out = folder / "times"
            out.mkdir()
            (out / "service-OLD.json").write_text(json.dumps({
                "format": "denver-timetable", "schema": 1, "service": "OLD", "patterns": [],
            }))
            (out / "service-notes.json").write_text('{"notes":"keep"}')
            (out / "other.json").write_text("{}")

            def contents():
                return {path.name: path.read_bytes() for path in out.iterdir()}

            self.assertEqual(run_cli(feed, catalog, out).returncode, 0)
            first = contents()
            self.assertNotIn("service-OLD.json", first)
            self.assertEqual(first["service-notes.json"], b'{"notes":"keep"}')
            self.assertIn("other.json", first)
            self.assertEqual(json.loads(first["service-SU.json"])["patterns"], [[[23, 0, 0], [32400], "L", None]])
            self.assertEqual(run_cli(feed, catalog, out).returncode, 0)
            self.assertEqual(contents(), first)

            changed = fixtures.write_zip(folder, {**FEED, "extra.txt": "x"})
            result = run_cli(changed, catalog, out)
            self.assertEqual(result.returncode, 1)
            self.assertIn("different ZIP", result.stderr)
            self.assertEqual(contents(), first)

    @unittest.skipUnless(os.environ.get("RTD_ZIP"), "set RTD_ZIP to check the published files")
    def test_published_files_match_the_zip(self):
        with tempfile.TemporaryDirectory() as folder:
            out = pathlib.Path(folder)
            result = run_cli(os.environ["RTD_ZIP"], LIVE / "denver-transit.json", out)
            self.assertEqual(result.returncode, 0, result.stderr)
            published = {path.name: path.read_bytes() for path in (LIVE / "times").iterdir()}
            self.assertEqual({path.name: path.read_bytes() for path in out.iterdir()}, published)

    @unittest.skipUnless(os.environ.get("RTD_ZIP"), "set RTD_ZIP to check the published files")
    def test_published_starts_belong_to_their_line_and_direction(self):
        with zipfile.ZipFile(os.environ["RTD_ZIP"]) as archive:
            feed = rtd.Feed(archive)
            first_calls = {}
            for _, row in feed.rows("stop_times.txt"):
                call = (int(row["stop_sequence"]), row["arrival_time"])
                first_calls[row["trip_id"]] = min(call, first_calls.get(row["trip_id"], call))
            scheduled = {}
            for _, row in feed.rows("trips.txt"):
                direction = {"": None, "0": 0, "1": 1}[row["direction_id"]]
                hours, minutes, seconds = map(int, first_calls[row["trip_id"]][1].split(":"))
                scheduled.setdefault((row["service_id"], row["route_id"], direction), set()).add(
                    hours * 3600 + minutes * 60 + seconds
                )
        published = {}
        for path in (LIVE / "times").glob("service-*.json"):
            file = json.loads(path.read_text("utf-8"))
            for _, starts, route_id, direction in file["patterns"]:
                published.setdefault((file["service"], route_id, direction), set()).update(starts)
        self.assertEqual(published, scheduled)


if __name__ == "__main__":
    unittest.main()
