import { readFileSync } from "node:fs";

import {
    booleanPointInPolygon,
    lineString,
    point,
    pointToLineDistance,
} from "@turf/turf";
import { describe, expect, it } from "vitest";

import {
    type Area,
    areaGeometry,
    bordersInPlay,
    filterLandmarks,
    findArea,
    type GeoPoint,
    matchArea,
    matchNearestLandmark,
    measureBorder,
    measureNearestLandmark,
    nearestLandmark,
    parseAreas,
    parseLandmarks,
    tentacleChoices,
} from "@/live/geography";
import { landmarkCategorySchema, questionSchema } from "@/live/protocol";

const read = (file: string): unknown =>
    JSON.parse(readFileSync(`public-live/live/${file}`, "utf8"));

const areasFile = read("denver-areas.json");
const landmarksFile = read("denver-landmarks.json");
const areas = parseAreas(areasFile);
const landmarks = parseLandmarks(landmarksFile);

const UNION_STATION = { lat: 39.7527, lng: -105.0002 };
const COORS_FIELD = { lat: 39.7559, lng: -104.9942 };
const GOLDEN = { lat: 39.7555, lng: -105.2211 };
const HIGHLANDS_RANCH = { lat: 39.5539, lng: -104.969 };
const CASTLE_ROCK = { lat: 39.3722, lng: -104.8561 };
const SHERIDAN_BLVD = { lat: 39.7402, lng: -105.0532 };
const AURORA_COUNTY_LINE = { lat: 39.74021, lng: -104.88421 };
const COLORADO_SPRINGS = { lat: 38.8339, lng: -104.8214 };
const CITY_PARK = { lat: 39.7476, lng: -104.9493 };
const DENVER_ZOO = { lat: 39.7493, lng: -104.95114 };
const BUTTERFLY_PAVILION = { lat: 39.88709, lng: -105.06647 };

const names = (match: ReturnType<typeof findArea>) =>
    match.status === "border"
        ? match.candidates.map(({ name }) => name).sort()
        : match.status === "inside"
          ? [match.area.name]
          : [];

const contains = (area: Area, at: GeoPoint) => {
    const geometry = areaGeometry(areas, area);
    if (!geometry) throw new Error(`No geometry for ${area.id}`);
    return booleanPointInPolygon(point([at.lng, at.lat]), geometry);
};

describe("Census area file", () => {
    it("holds the seven play counties and their incorporated places", () => {
        expect(areas.counties).toHaveLength(15);
        expect(areas.places).toHaveLength(76);
        expect(areas.coverage).toEqual([-105.9, 39.15, -104.2, 40.4]);
        expect(areas.retrieved).toBe("2026-12-21");
        const counties = areas.counties.map(({ area }) => area.name);
        for (const county of [
            "Adams",
            "Arapahoe",
            "Boulder",
            "Broomfield",
            "Denver",
            "Douglas",
            "Jefferson",
        ]) {
            expect(counties).toContain(county);
        }
    });

    it("stores each feature bbox as the extent of its outer rings", () => {
        const { features } = areasFile as {
            features: {
                bbox: number[];
                geometry: { coordinates: number[][][][] };
            }[];
        };
        for (const { bbox, geometry } of features) {
            const outer = geometry.coordinates.flatMap((rings) => rings[0]);
            const lngs = outer.map(([lng]) => lng);
            const lats = outer.map(([, lat]) => lat);
            expect(bbox).toEqual([
                Math.min(...lngs),
                Math.min(...lats),
                Math.max(...lngs),
                Math.max(...lats),
            ]);
        }
    });

    it("places every point of the coverage grid in a county or on a county line", () => {
        const [west, south, east, north] = areas.coverage;
        const statuses = new Map<string, number>();
        for (let lat = south + 0.005; lat < north; lat += 0.01) {
            for (let lng = west + 0.005; lng < east; lng += 0.01) {
                const { status } = findArea(areas, "county", { lat, lng });
                statuses.set(status, (statuses.get(status) ?? 0) + 1);
            }
        }
        expect(statuses.get("uncovered")).toBeUndefined();
        expect(statuses.get("inside")).toBeGreaterThan(20_000);
    });

    it("rejects a file without coverage metadata", () => {
        expect(() =>
            parseAreas({ ...(areasFile as object), metadata: {} }),
        ).toThrow();
    });
});

describe("findArea", () => {
    it("names the municipality and county of a point inside both", () => {
        expect(findArea(areas, "municipality", UNION_STATION)).toEqual({
            status: "inside",
            area: { level: "municipality", id: "0820000", name: "Denver" },
        });
        expect(findArea(areas, "county", UNION_STATION)).toEqual({
            status: "inside",
            area: { level: "county", id: "08031", name: "Denver" },
        });
        expect(names(findArea(areas, "municipality", GOLDEN))).toEqual([
            "Golden",
        ]);
        expect(names(findArea(areas, "county", GOLDEN))).toEqual(["Jefferson"]);
    });

    it("assigns unincorporated land to its county", () => {
        expect(findArea(areas, "municipality", HIGHLANDS_RANCH)).toEqual({
            status: "inside",
            area: {
                level: "municipality",
                id: "uninc-08035",
                name: "Uninc. Douglas",
            },
        });
    });

    it("reports both sides of a municipal border instead of guessing", () => {
        const municipality = names(
            findArea(areas, "municipality", SHERIDAN_BLVD),
        );
        expect(municipality).toContain("Denver");
        expect(municipality).toContain("Lakewood");
        expect(names(findArea(areas, "county", SHERIDAN_BLVD))).toEqual([
            "Denver",
            "Jefferson",
        ]);
    });

    it("keeps a municipality exact when only a county line is close", () => {
        expect(names(findArea(areas, "county", AURORA_COUNTY_LINE))).toEqual([
            "Adams",
            "Arapahoe",
        ]);
        expect(
            names(findArea(areas, "municipality", AURORA_COUNTY_LINE)),
        ).toEqual(["Aurora"]);
    });

    it("widens the border margin to a reported GPS accuracy", () => {
        const eastOfSheridan = { lat: 39.7402, lng: -105.0522 };
        expect(findArea(areas, "municipality", eastOfSheridan).status).toBe(
            "inside",
        );
        expect(
            findArea(areas, "municipality", {
                ...eastOfSheridan,
                accuracyMeters: 250,
            }).status,
        ).toBe("border");
    });

    it("refuses points outside or at the edge of the downloaded coverage", () => {
        const [west, south] = areas.coverage;
        for (const at of [
            COLORADO_SPRINGS,
            { lat: south + 0.0001, lng: -104.9 },
            { lat: 39.7, lng: west + 0.0001 },
            { ...UNION_STATION, accuracyMeters: Number.NaN },
            { lat: Number.NaN, lng: -105 },
        ]) {
            expect(findArea(areas, "municipality", at)).toEqual({
                status: "uncovered",
            });
            expect(findArea(areas, "county", at)).toEqual({
                status: "uncovered",
            });
        }
    });
});

describe("matchArea", () => {
    it("suggests same or different only when both areas are certain", () => {
        expect(
            matchArea(areas, "municipality", UNION_STATION, COORS_FIELD),
        ).toBe("same");
        expect(matchArea(areas, "municipality", UNION_STATION, GOLDEN)).toBe(
            "different",
        );
        expect(
            matchArea(areas, "municipality", UNION_STATION, SHERIDAN_BLVD),
        ).toBeUndefined();
        expect(
            matchArea(areas, "municipality", COLORADO_SPRINGS, GOLDEN),
        ).toBeUndefined();
    });

    it("still answers different when no border candidate can match", () => {
        expect(matchArea(areas, "municipality", GOLDEN, SHERIDAN_BLVD)).toBe(
            "different",
        );
        expect(matchArea(areas, "county", AURORA_COUNTY_LINE, GOLDEN)).toBe(
            "different",
        );
    });
});

describe("bordersInPlay", () => {
    const broad: [number, number][] = [
        [-106, 39],
        [-104, 39],
        [-104, 41],
        [-106, 41],
        [-106, 39],
    ];
    const nearest = bordersInPlay(areas, broad);
    const milesTo = (
        level: "county" | "municipality",
        at: GeoPoint,
        set = areas,
    ) =>
        (set === areas ? nearest : bordersInPlay(set, broad))(level, at)?.miles;

    it("agrees with turf on every published ring, on either side of a limit", () => {
        const { features } = areasFile as {
            features: {
                properties: { level: "county" | "place" };
                geometry: { coordinates: [number, number][][][] };
            }[];
        };
        for (const [level, source] of [
            ["county", "county"],
            ["municipality", "place"],
        ] as const) {
            const rings = features
                .filter(({ properties }) => properties.level === source)
                .flatMap(({ geometry }) => geometry.coordinates.flat())
                .map((ring) => lineString(ring));
            for (const at of [
                UNION_STATION,
                GOLDEN,
                HIGHLANDS_RANCH,
                AURORA_COUNTY_LINE,
            ]) {
                const truth = Math.min(
                    ...rings.map((ring) =>
                        pointToLineDistance(point([at.lng, at.lat]), ring, {
                            units: "miles",
                        }),
                    ),
                );
                expect(milesTo(level, at)).toBeCloseTo(truth, 2);
            }
        }
    });

    it("does not count a county line inside a city as that city's limit", () => {
        expect(milesTo("county", AURORA_COUNTY_LINE)).toBeLessThan(0.02);
        expect(milesTo("municipality", AURORA_COUNTY_LINE)).toBeGreaterThan(
            0.02,
        );
    });

    const box = (
        west: number,
        south: number,
        east: number,
        north: number,
    ): [number, number][] => [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
    ];
    const town = parseAreas({
        type: "FeatureCollection",
        metadata: {
            attribution: "Test",
            retrieved: "2026-12-26",
            coverage: [-105.5, 39.5, -104.5, 40.5],
        },
        features: [
            {
                type: "Feature",
                id: "0800001",
                bbox: [-105.2, 39.9, -104.7, 40.1],
                properties: { level: "place", name: "Town" },
                geometry: {
                    type: "MultiPolygon",
                    coordinates: [
                        [
                            box(-105.2, 39.9, -105, 40.1),
                            box(-105.11, 39.99, -105.09, 40.01),
                        ],
                        [box(-104.72, 39.99, -104.7, 40.01)],
                    ],
                },
            },
        ],
    });
    const LAT_MILE = 1 / 69.0934;

    it("measures to holes and detached parts from inside and outside", () => {
        for (const lat of [40.01 + LAT_MILE, 40.01 - LAT_MILE / 4]) {
            expect(
                milesTo("municipality", { lat, lng: -105.1 }, town),
            ).toBeCloseTo(Math.abs(lat - 40.01) / LAT_MILE, 3);
        }
        expect(
            milesTo(
                "municipality",
                { lat: 40.01 + LAT_MILE, lng: -104.71 },
                town,
            ),
        ).toBeCloseTo(1, 3);
    });

    it("finds the closest real segment across a clipped limit, a hole and a detached area", () => {
        const nearest = bordersInPlay(
            town,
            box(-105.16, 39.985, -104.71, 40.08),
        );
        const lines = [
            lineString([
                [-105, 39.985],
                [-105, 40.08],
            ]),
            lineString(box(-105.11, 39.99, -105.09, 40.01)),
            lineString([
                [-104.71, 39.99],
                [-104.72, 39.99],
                [-104.72, 40.01],
                [-104.71, 40.01],
            ]),
        ];
        for (const lng of [
            -105.15, -105.1, -105.04, -105.001, -104.86, -104.75, -104.711,
        ]) {
            for (const lat of [39.986, 40, 40.011, 40.05]) {
                const distances = lines.map((line) =>
                    pointToLineDistance(point([lng, lat]), line, {
                        units: "miles",
                    }),
                );
                expect(
                    nearest("municipality", { lng, lat })?.miles,
                ).toBeCloseTo(Math.min(...distances), 2);
            }
        }
    });

    it("counts a line crossing the board, including a stretch on the edge", () => {
        const at = { lat: 40.4, lng: -105.1 };
        for (const edge of [40.09, 40.1]) {
            const inside = bordersInPlay(
                town,
                box(-105.13, edge, -105.07, 40.41),
            );
            expect(inside("municipality", at)?.miles).toBeCloseTo(
                0.3 / LAT_MILE,
                2,
            );
        }
    });
    it("keeps a full edge coincident with a real town limit even when both adjacent edges are outside", () => {
        const above = bordersInPlay(town, box(-105.3, 40.1, -104.9, 40.3));
        expect(
            above("municipality", { lat: 40.1 + LAT_MILE, lng: -105.1 })?.miles,
        ).toBeCloseTo(1, 3);
    });

    it("refuses a distance that a line outside the data could beat", () => {
        expect(milesTo("municipality", { lat: 40.4, lng: -105.1 }, town)).toBe(
            undefined,
        );
        expect(milesTo("county", { lat: 40, lng: -105 }, town)).toBe(undefined);
        const inset = { lat: 39.72, lng: -105.1 };
        expect(milesTo("municipality", inset, town)).toBeGreaterThan(12);
        expect(
            milesTo("municipality", { ...inset, accuracyMeters: 2500 }, town),
        ).toBe(undefined);
        for (const at of [
            COLORADO_SPRINGS,
            { lat: Number.NaN, lng: -105 },
            { ...UNION_STATION, accuracyMeters: Number.NaN },
        ]) {
            expect(milesTo("county", at)).toBe(undefined);
        }
    });

    it("separates distances only beyond both positions' uncertainty", () => {
        const border = (north: number, accuracyMeters?: number) => {
            const found = bordersInPlay(town, broad)("municipality", {
                lat: 40.1 + north * LAT_MILE,
                lng: -105.1,
                accuracyMeters,
            });
            if (!found) throw new Error("Expected a border");
            return found;
        };
        expect(measureBorder(border(1), border(0.5))).toBe("closer");
        expect(measureBorder(border(1), border(1.5))).toBe("farther");
        expect(measureBorder(border(1), border(-1))).toBe(undefined);
        expect(measureBorder(border(1), border(1.03))).toBe(undefined);
        expect(measureBorder(border(1), border(1.5, 900))).toBe(undefined);
    });
});

describe("areaGeometry", () => {
    it("returns place and county polygons for map overlays", () => {
        const denver = findArea(areas, "municipality", UNION_STATION);
        if (denver.status !== "inside") throw new Error("Expected Denver");
        expect(contains(denver.area, UNION_STATION)).toBe(true);
        expect(contains(denver.area, GOLDEN)).toBe(false);
    });

    it("cuts incorporated places out of an unincorporated county area", () => {
        const douglas = findArea(areas, "municipality", HIGHLANDS_RANCH);
        if (douglas.status !== "inside") throw new Error("Expected Douglas");
        expect(contains(douglas.area, HIGHLANDS_RANCH)).toBe(true);
        expect(contains(douglas.area, CASTLE_ROCK)).toBe(false);
        expect(
            areaGeometry(areas, {
                level: "municipality",
                id: "uninc-08031",
                name: "Uninc. Denver",
            }),
        ).toEqual({ type: "MultiPolygon", coordinates: [] });
        expect(
            areaGeometry(areas, {
                level: "county",
                id: "uninc-08031",
                name: "Uninc. Denver",
            }),
        ).toBeUndefined();
    });
});

describe("OpenStreetMap landmark file", () => {
    it("credits OpenStreetMap under the ODbL with a public data link", () => {
        expect(landmarks.attribution).toEqual({
            text: "© OpenStreetMap contributors",
            license: "Open Database License (ODbL) 1.0",
            licenseUrl: "https://opendatacommons.org/licenses/odbl/1-0/",
            copyrightUrl: "https://www.openstreetmap.org/copyright",
            notice: expect.stringContaining("not complete or authoritative"),
            dataUrl: "/live/denver-landmarks.json",
        });
        expect(landmarks.sourceDate).toBe("2026-12-20T21:21:20Z");
    });

    it("lists every protocol category and nothing else", () => {
        const raw = landmarksFile as { landmarks: Record<string, unknown> };
        expect(Object.keys(raw.landmarks).sort()).toEqual(
            [...landmarkCategorySchema.options].sort(),
        );
        for (const category of landmarkCategorySchema.options) {
            expect(
                landmarks.landmarks.some((l) => l.category === category),
            ).toBe(true);
        }
    });

    it("keeps only a name and position for each place inside the bounds", () => {
        const raw = landmarksFile as {
            landmarks: Record<string, unknown[][]>;
        };
        for (const places of Object.values(raw.landmarks)) {
            for (const place of places) expect(place).toHaveLength(3);
        }
        const [west, south, east, north] = landmarks.bounds;
        for (const { name, lat, lng } of landmarks.landmarks) {
            expect(name).not.toMatch(/[<>]/);
            expect(lng >= west && lng <= east).toBe(true);
            expect(lat >= south && lat <= north).toBe(true);
        }
    });

    it("drops near-identical copies of a named place", () => {
        const seen = new Map<string, GeoPoint[]>();
        for (const { name, lat, lng, category } of landmarks.landmarks) {
            const key = `${category}:${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")}`;
            for (const other of seen.get(key) ?? []) {
                const meters = Math.hypot(
                    (lat - other.lat) * 111_195,
                    (lng - other.lng) * 111_195 * Math.cos(0.694),
                );
                expect(meters).toBeGreaterThan(150);
            }
            seen.set(key, [...(seen.get(key) ?? []), { lat, lng }]);
        }
    });
});

describe("nearestLandmark", () => {
    it("finds the nearest landmark of a category", () => {
        const zoo = nearestLandmark(landmarks, "zoo", CITY_PARK);
        expect(zoo.status).toBe("found");
        if (zoo.status !== "found") return;
        expect(zoo.candidates.map(({ name }) => name)).toEqual(["Denver Zoo"]);
        expect(zoo.miles).toBeCloseTo(0.15, 2);
    });

    it("refuses when a closer landmark could lie outside the data", () => {
        expect(
            nearestLandmark(landmarks, "zoo", { lat: 40.39, lng: -105 }),
        ).toEqual({ status: "uncovered" });
        expect(nearestLandmark(landmarks, "zoo", COLORADO_SPRINGS)).toEqual({
            status: "uncovered",
        });
        const noZoos = filterLandmarks(
            landmarks,
            ({ category }) => category !== "zoo",
        );
        expect(nearestLandmark(noZoos, "zoo", CITY_PARK)).toEqual({
            status: "uncovered",
        });
    });

    it("uses a filtered set for play-boundary rules", () => {
        const withoutDenverZoo = filterLandmarks(
            landmarks,
            ({ name }) => name !== "Denver Zoo",
        );
        const zoo = nearestLandmark(withoutDenverZoo, "zoo", CITY_PARK);
        if (zoo.status !== "found") throw new Error(zoo.status);
        expect(zoo.candidates[0].name).not.toBe("Denver Zoo");
    });
});

describe("matchNearestLandmark", () => {
    it("matches the same place and separates different places", () => {
        expect(
            matchNearestLandmark(landmarks, "zoo", CITY_PARK, DENVER_ZOO),
        ).toBe("same");
        expect(
            matchNearestLandmark(
                landmarks,
                "zoo",
                CITY_PARK,
                BUTTERFLY_PAVILION,
            ),
        ).toBe("different");
    });

    it("treats nearby parts of one named park as the same place", () => {
        const parts = landmarks.landmarks.filter(
            ({ name }) => name === "Gunbarrel Commons Park",
        );
        expect(parts).toHaveLength(2);
        expect(
            matchNearestLandmark(landmarks, "park", parts[0], parts[1]),
        ).toBe("same");
    });

    it("gives no suggestion for distant places that share a name", () => {
        expect(
            matchNearestLandmark(
                landmarks,
                "cinema",
                { lat: 39.7408, lng: -105.0425 },
                { lat: 39.5837, lng: -105.0249 },
            ),
        ).toBeUndefined();
    });
});

describe("measureNearestLandmark", () => {
    it("compares the hider's distance with the seeker's", () => {
        const seeker = { lat: 39.72, lng: -104.95 };
        expect(
            measureNearestLandmark(landmarks, "zoo", seeker, DENVER_ZOO),
        ).toBe("closer");
        expect(
            measureNearestLandmark(landmarks, "zoo", DENVER_ZOO, seeker),
        ).toBe("farther");
        expect(
            measureNearestLandmark(landmarks, "zoo", seeker, seeker),
        ).toBeUndefined();
        expect(
            measureNearestLandmark(landmarks, "zoo", seeker, COLORADO_SPRINGS),
        ).toBeUndefined();
    });
});

describe("tentacleChoices", () => {
    it("lists landmarks within the radius nearest first", () => {
        const result = tentacleChoices(
            landmarks,
            "cinema",
            { lat: 39.66, lng: -105.04 },
            5,
        );
        expect(result).toEqual({
            status: "choices",
            choices: [
                expect.objectContaining({
                    name: "Regal Cinemas River Point 14 & RPX",
                }),
                expect.objectContaining({ name: "Century Lakewood Belmar 16" }),
                expect.objectContaining({ name: "AMC Bowles Crossing 12" }),
                expect.objectContaining({ name: "Mayan Theatre" }),
            ],
        });
    });

    it("gives distinct places with the same name distinct choice names", () => {
        const center = { lat: 39.8158, lng: -104.9769 };
        const result = tentacleChoices(landmarks, "theme_park", center, 6.5);
        if (result.status !== "choices") throw new Error(result.status);
        const urbanAir = result.choices.filter(({ name }) =>
            name.startsWith("Urban Air"),
        );
        expect(urbanAir.map(({ name }) => name)).toEqual([
            "Urban Air Trampoline and Adventure Park",
            "Urban Air Trampoline and Adventure Park (2)",
        ]);
        expect(() =>
            questionSchema.parse({
                kind: "tentacles",
                center,
                miles: 6.5,
                choices: result.choices,
            }),
        ).not.toThrow();
    });

    it("reports empty, oversized and uncovered circles", () => {
        expect(tentacleChoices(landmarks, "zoo", UNION_STATION, 1)).toEqual({
            status: "none",
        });
        expect(
            tentacleChoices(
                landmarks,
                "museum",
                { lat: 39.7392, lng: -104.9903 },
                1,
            ),
        ).toEqual({ status: "too-many", count: 13 });
        expect(
            tentacleChoices(landmarks, "park", { lat: 40.35, lng: -105 }, 5),
        ).toEqual({ status: "uncovered" });
    });
});
