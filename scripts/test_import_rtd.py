import importlib.util
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
import zipfile

sys.dont_write_bytecode = True
SCRIPT = pathlib.Path(__file__).with_name("import-rtd.py")
spec = importlib.util.spec_from_file_location("import_rtd", SCRIPT)
import_rtd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(import_rtd)

FEED = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nRTD,RTD,https://example.com,America/Denver\n",
    "feed_info.txt": "feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version\n"
    "RTD,https://example.com,en,20261201,20270131,test-1\n",
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
    "WK,1,1,1,1,1,0,0,20261201,20270102\n"
    "SU,0,0,0,0,0,0,1,20261201,20270102\n"
    "WK2,1,1,1,1,1,0,0,20270103,20270131\n",
    "calendar_dates.txt": "service_id,date,exception_type\nWK,20261225,2\nSU,20261225,1\n",
    "routes.txt": "route_id,route_short_name,route_long_name,route_type,route_color\n"
    "L,L,Lakeside Line,0,ff0000\n"
    "7,7,Seventh Avenue,3,\n",
    "stops.txt": "\ufeffstop_id,stop_name,stop_desc,stop_lat,stop_lon,location_type,parent_station\n"
    "ST,Lake Station,,39.7,-105.0,1,\n"
    "P1,Lake Station Track 1,,39.7001,-105.0001,0,ST\n"
    "P2,Lake Station Track 2,,39.7002,-105.0002,0,ST\n"
    "G1,Lake Station Gate A,Vehicles Travelling East,39.7003,-105.0003,0,ST\n"
    "B1,7th & Elm,Vehicles Travelling West,39.71,-105.01,0,\n"
    "B2,7th & Oak,Vehicles Travelling ,39.72,-105.02,0,\n"
    "B3,7th & Pine,,39.73,-105.03,0,\n"
    "X1,Unused,,39.74,-105.04,0,\n",
    "trips.txt": "route_id,service_id,trip_id\nL,WK,t1\nL,SU,t2\n7,WK,t3\n7,WK2,t4\n",
    "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type\n"
    "t1,08:00:00,08:00:00,P1,1,0,1\n"
    "t1,08:10:00,08:10:00,P2,2,1,0\n"
    "t2,09:00:00,09:00:00,P2,1,0,0\n"
    "t3,08:00:00,08:00:00,G1,1,0,1\n"
    "t3,08:05:00,08:05:00,B1,2,0,0\n"
    "t3,08:10:00,08:10:00,B2,3,1,1\n"
    "t3,08:15:00,08:15:00,B3,4,1,0\n"
    "t4,08:00:00,08:00:00,P1,1,0,1\n"
    "t4,08:10:00,08:10:00,B3,2,1,0\n",
}


def write_zip(folder, files):
    path = pathlib.Path(folder) / "feed.zip"
    with zipfile.ZipFile(path, "w") as archive:
        for name, text in sorted(files.items()):
            archive.writestr(name, text)
    return path


class ImportTests(unittest.TestCase):
    def run_import(self, files=FEED):
        with tempfile.TemporaryDirectory() as folder:
            return import_rtd.import_feed(write_zip(folder, files), "https://example.com/feed.zip")

    def test_compacts_stops_routes_and_services(self):
        catalog = self.run_import()
        self.assertEqual(
            (catalog["format"], catalog["schema"], catalog["feedVersion"]),
            ("rtd-live-catalog", 1, "test-1"),
        )
        self.assertEqual((catalog["validFrom"], catalog["validTo"]), ("2026-12-01", "2027-01-31"))
        self.assertEqual([s[0] for s in catalog["services"]], ["SU", "WK", "WK2"])
        self.assertEqual(catalog["services"][0][4], ["2026-12-25"])
        self.assertEqual(catalog["services"][1][5], ["2026-12-25"])
        self.assertEqual(catalog["routes"], [["7", "7", "Seventh Avenue", "bus", ""], ["L", "L", "Lakeside Line", "rail", "FF0000"]])
        stops = {row[0]: row for row in catalog["stops"]}
        self.assertEqual(sorted(stops), ["B1", "B3", "ST"])
        self.assertEqual(stops["ST"][1:6], ["Lake Station", 39.7, -105.0, "rail", ""])
        self.assertEqual(stops["B1"][5], "W")

    def test_eligibility_uses_scheduled_drop_offs(self):
        catalog = self.run_import()
        sets = catalog["serviceSets"]
        services = [s[0] for s in catalog["services"]]
        routes = [r[0] for r in catalog["routes"]]

        def links(stop_id):
            row = next(row for row in catalog["stops"] if row[0] == stop_id)
            flat = row[6]
            return {
                routes[flat[i]]: (
                    sorted(services[k] for k in sets[flat[i + 1]]),
                    sorted(services[k] for k in sets[flat[i + 2]]),
                )
                for i in range(0, len(flat), 3)
            }

        self.assertEqual(links("ST"), {"L": (["SU", "WK"], ["SU", "WK"]), "7": ([], ["WK2"])})
        self.assertEqual(links("B3"), {"7": (["WK", "WK2"], ["WK", "WK2"])})
        self.assertEqual(links("B1"), {"7": (["WK"], ["WK"])})

    def test_output_is_deterministic(self):
        with tempfile.TemporaryDirectory() as folder:
            feed = write_zip(folder, FEED)
            outputs = []
            for name in ("a.json", "b.json"):
                out = pathlib.Path(folder) / name
                subprocess.run([sys.executable, "-I", str(SCRIPT), str(feed), str(out)], check=True, capture_output=True)
                outputs.append(out.read_bytes())
            self.assertEqual(outputs[0], outputs[1])
            self.assertEqual(json.loads(outputs[0])["stops"][0][0], "B1")

    def test_rejects_broken_feeds(self):
        cases = {
            "missing column": ("routes.txt", "route_id,route_short_name\nL,L\n"),
            "unknown route type": ("routes.txt", "route_id,route_short_name,route_type\nL,L,4\n7,7,3\n"),
            "impossible date": ("calendar_dates.txt", "service_id,date,exception_type\nWK,20260230,2\n"),
            "bad exception": ("calendar_dates.txt", "service_id,date,exception_type\nWK,20261225,3\n"),
            "unknown stop": ("stop_times.txt", "trip_id,stop_id,drop_off_type\nt1,ZZ,0\n"),
            "unknown trip": ("stop_times.txt", "trip_id,stop_id,drop_off_type\nzz,P1,0\n"),
            "bad drop-off": ("stop_times.txt", "trip_id,stop_id,drop_off_type\nt1,P1,9\n"),
            "no drop-offs": ("stop_times.txt", "trip_id,stop_id,drop_off_type\nt1,P1,1\n"),
            "unknown service": ("trips.txt", "route_id,service_id,trip_id\nL,XX,t1\n"),
            "no feed info": ("feed_info.txt", "feed_publisher_name\nRTD\n"),
            "bad coordinate": (
                "stops.txt",
                "stop_id,stop_name,stop_lat,stop_lon\nP1,Lake,39.7,-105\nP2,Lake,39.7,-105\nG1,G,39.7,-105\n"
                "B1,B,95,-105\nB2,B,39.7,-105\nB3,B,39.7,-105\n",
            ),
        }
        for label, (name, text) in cases.items():
            with self.subTest(label):
                with self.assertRaises(import_rtd.FeedError):
                    self.run_import({**FEED, name: text})

    def test_cli_reports_errors_without_writing(self):
        with tempfile.TemporaryDirectory() as folder:
            feed = write_zip(folder, {**FEED, "trips.txt": "route_id,service_id,trip_id\nL,XX,t1\n"})
            out = pathlib.Path(folder) / "out.json"
            result = subprocess.run([sys.executable, "-I", str(SCRIPT), str(feed), str(out)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn("unknown service_id", result.stderr)
            self.assertFalse(out.exists())


if __name__ == "__main__":
    unittest.main()
