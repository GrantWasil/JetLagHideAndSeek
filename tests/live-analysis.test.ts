import { readFileSync } from "node:fs";

import {
    booleanPointInPolygon,
    destination,
    distance,
    point,
    polygon,
} from "@turf/turf";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
    type Analysis,
    type Coordinate,
    createAnalysis,
    DATA_SOURCES,
    distanceMiles,
    loadAnalysis,
} from "@/live/analysis";
import {
    type Board,
    type BoardStop,
    createBoard,
    type Setup,
    type Size,
    starterSetup,
} from "@/live/board";
import {
    type Area,
    areaGeometry,
    filterLandmarks,
    type Landmark,
    matchNearestLandmark,
    measureNearestLandmark,
    parseAreas,
    parseLandmarks,
} from "@/live/geography";
import {
    type Answer,
    type AnswerCode,
    type LandmarkCategory,
    namedPlaceSchema,
    type Question,
    questionSchema,
} from "@/live/protocol";
import { parseCatalog } from "@/live/transit";

const read = (file: string): unknown =>
    JSON.parse(readFileSync(`public-live/live/${file}`, "utf8"));

const catalog = parseCatalog(read("denver-transit.json"));
const areas = parseAreas(read("denver-areas.json"));
const landmarks = parseLandmarks(read("denver-landmarks.json"));
const geography = { areas, landmarks };

function makeBoard(
    size: Size,
    date: string,
    overrides: Partial<Setup> = {},
): Board {
    const result = createBoard(catalog, {
        ...starterSetup(catalog, size, date),
        ...overrides,
    });
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.board;
}

const small = makeBoard("small", "2026-12-26");
const medium = makeBoard("medium", "2026-12-21");
const smallAnalysis = createAnalysis(small, geography);
const mediumAnalysis = createAnalysis(medium, geography);
const coreAnalysis = createAnalysis(medium);
const BOARDS = [
    { board: small, analysis: smallAnalysis },
    { board: medium, analysis: mediumAnalysis },
];

function station(board: Board, name: string): BoardStop {
    const found = board.stops.find(
        (stop) => stop.name === name && stop.mode === "rail",
    );
    if (!found) throw new Error(`No rail stop named ${name}`);
    return found;
}

const at = ({ lat, lng }: Coordinate): Coordinate => ({ lat, lng });
const code = (value: AnswerCode): Answer => ({ type: "code", code: value });
const miles = (a: Coordinate, b: Coordinate) =>
    distance([a.lng, a.lat], [b.lng, b.lat], { units: "miles" });

const UNION = station(small, "Union Station");
const KNOX = station(small, "Knox Station");
const BLAKE = station(small, "38th / Blake Station");
const OSAGE = station(small, "10th / Osage Station");
const CITY_PARK = { lat: 39.7476, lng: -104.9493 };
const DENVER_ZOO = { lat: 39.7493, lng: -104.95114 };
const COLORADO_SPRINGS = { lat: 38.8339, lng: -104.8214 };

function possible(
    analysis: Analysis,
    question: Question,
    answer: Answer,
): ReadonlySet<string> {
    return analysis.possibleIds([{ question, answer }]);
}

function namesOf(board: Board, ids: ReadonlySet<string>): string[] {
    return board.stops
        .filter((stop) => ids.has(stop.id))
        .map((stop) => stop.name)
        .sort();
}

function allIds(board: Board): string[] {
    return board.stops.map((stop) => stop.id).sort();
}

function samplesAround(center: Coordinate, radius: number): Coordinate[] {
    const samples = [at(center)];
    for (const fraction of [0.5, 1]) {
        for (let bearing = -180; bearing < 180; bearing += 30) {
            const [lng, lat] = destination(
                [center.lng, center.lat],
                radius * fraction,
                bearing,
                { units: "miles" },
            ).geometry.coordinates;
            samples.push({ lat, lng });
        }
    }
    return samples;
}

function expectSound(
    analysis: Analysis,
    board: Board,
    question: Question,
    truth: (spot: Coordinate) => Answer | undefined,
): void {
    const sets = new Map<string, ReadonlySet<string>>();
    const misses: string[] = [];
    for (const stop of board.stops) {
        for (const spot of samplesAround(stop, board.setup.radiusMiles)) {
            const answer = truth(spot);
            if (!answer) continue;
            const key = JSON.stringify(answer);
            const ids = sets.get(key) ?? possible(analysis, question, answer);
            sets.set(key, ids);
            if (!ids.has(stop.id)) misses.push(`${stop.name} ${key}`);
        }
    }
    expect(misses).toEqual([]);
    expect(sets.size).toBeGreaterThan(1);
}

function nearest<T extends Coordinate>(
    items: readonly T[],
    from: Coordinate,
): { item: T; miles: number } {
    let best = { item: items[0], miles: miles(from, items[0]) };
    for (const item of items) {
        const gap = miles(from, item);
        if (gap < best.miles) best = { item, miles: gap };
    }
    return best;
}

function playable(board: Board, category: LandmarkCategory): Landmark[] {
    const ring = polygon([board.setup.boundary]);
    return landmarks.landmarks.filter(
        (landmark) =>
            landmark.category === category &&
            booleanPointInPolygon(point([landmark.lng, landmark.lat]), ring),
    );
}

function areaNamed(list: readonly { area: Area }[], name: string): Area {
    const found = list.find(({ area }) => area.name === name);
    if (!found) throw new Error(`No area ${name}`);
    return found.area;
}

function inArea(area: Area): (spot: Coordinate) => boolean {
    const geometry = areaGeometry(areas, area);
    if (!geometry) throw new Error(`No geometry for ${area.name}`);
    return (spot) =>
        booleanPointInPolygon(point([spot.lng, spot.lat]), geometry);
}

const inDenverCounty = inArea(areaNamed(areas.counties, "Denver"));
const inDenverCity = inArea(areaNamed(areas.places, "Denver"));

describe("published Denver boards", () => {
    it("reads Union Station's exact coordinates from the RTD catalog", () => {
        const record = catalog.stops.find((stop) => stop.id === "33727");
        expect(record).toMatchObject({
            name: "Union Station",
            lat: 39.754338,
            lng: -105.00214,
            mode: "rail",
        });
        expect(at(UNION)).toEqual({ lat: 39.754338, lng: -105.00214 });
        expect(small.stops).toHaveLength(31);
        expect(medium.stops).toHaveLength(132);
    });
});

describe("radius", () => {
    const question: Question = {
        kind: "radius",
        center: at(UNION),
        miles: 2,
    };

    it("keeps 9 zones inside and 24 outside two miles from Union Station on the Small board", () => {
        const inside = possible(smallAnalysis, question, code("inside"));
        const outside = possible(smallAnalysis, question, code("outside"));
        expect(inside.size).toBe(9);
        expect(outside.size).toBe(24);
        expect(
            namesOf(
                small,
                new Set([...inside].filter((id) => outside.has(id))),
            ),
        ).toEqual(["38th / Blake Station", "Knox Station"]);
        expect(miles(UNION, BLAKE)).toBeCloseTo(1.901, 3);
        expect(miles(UNION, KNOX)).toBeCloseTo(2.091, 3);
        const radius = small.setup.radiusMiles;
        expect([...inside].sort()).toEqual(
            small.stops
                .filter((stop) => miles(UNION, stop) - radius <= 2)
                .map((stop) => stop.id)
                .sort(),
        );
        expect([...outside].sort()).toEqual(
            small.stops
                .filter((stop) => miles(UNION, stop) + radius >= 2)
                .map((stop) => stop.id)
                .sort(),
        );
    });

    it("never drops a zone that holds a point with that answer", () => {
        for (const { board, analysis } of BOARDS) {
            expectSound(analysis, board, question, (spot) =>
                code(miles(spot, UNION) <= 2 ? "inside" : "outside"),
            );
        }
    });

    it("keeps both answers when the zone exactly touches the circle", () => {
        const radius = small.setup.radiusMiles;
        const gap = distanceMiles(UNION, KNOX);
        for (const reach of [gap + radius, gap - radius]) {
            const touching: Question = {
                kind: "radius",
                center: at(UNION),
                miles: reach,
            };
            expect(
                possible(smallAnalysis, touching, code("inside")).has(KNOX.id),
            ).toBe(true);
            expect(
                possible(smallAnalysis, touching, code("outside")).has(KNOX.id),
            ).toBe(true);
            expect(smallAnalysis.suggest(touching, KNOX.id).answer).toBeNull();
        }
    });
});

describe("thermometer", () => {
    it("never drops a zone that holds a point with that answer", () => {
        const question: Question = {
            kind: "thermometer",
            from: at(UNION),
            to: at(BLAKE),
        };
        for (const { board, analysis } of BOARDS) {
            expectSound(analysis, board, question, (spot) =>
                code(
                    miles(spot, BLAKE) < miles(spot, UNION)
                        ? "hotter"
                        : "colder",
                ),
            );
        }
    });

    it("keeps a zone centred exactly on the dividing line for both answers", () => {
        const question: Question = {
            kind: "thermometer",
            from: { lat: OSAGE.lat, lng: OSAGE.lng - 0.01 },
            to: { lat: OSAGE.lat, lng: OSAGE.lng + 0.01 },
        };
        expect(
            possible(smallAnalysis, question, code("hotter")).has(OSAGE.id),
        ).toBe(true);
        expect(
            possible(smallAnalysis, question, code("colder")).has(OSAGE.id),
        ).toBe(true);
        expect(smallAnalysis.suggest(question, OSAGE.id)).toEqual({
            answer: null,
            reason: "Your zone crosses the line. Choose an answer.",
        });
    });
});

describe("tentacles", () => {
    const choices = mediumAnalysis.places("museum", UNION, 1).slice(0, 12);
    const question: Question = {
        kind: "tentacles",
        center: at(UNION),
        miles: 1,
        choices,
    };

    it("offers the museums within a mile of Union Station, nearest first", () => {
        expect(choices.map(({ name }) => name)).toEqual([
            "Museum of Contemporary Art Denver",
            "National Ballpark Museum",
            "The Money Museum",
            "Dikeou Collection",
            "Children’s Museum of Denver at Marsico Campus",
        ]);
    });

    it("never drops a zone that holds a point with that answer", () => {
        for (const { board, analysis } of BOARDS) {
            expectSound(analysis, board, question, (spot) => {
                if (miles(spot, UNION) > 1) return code("outside");
                const { item } = nearest(choices, spot);
                return { type: "choice", index: choices.indexOf(item) };
            });
        }
    });

    it("answers outside for zones wholly beyond the circle", () => {
        const far = station(medium, "Englewood Station");
        expect(mediumAnalysis.suggest(question, far.id)).toEqual({
            answer: code("outside"),
            reason: "Your whole zone is outside the circle.",
        });
        expect(
            possible(mediumAnalysis, question, {
                type: "choice",
                index: 0,
            }).has(far.id),
        ).toBe(false);
    });
});

describe("matching areas", () => {
    it("never drops a zone that holds a point in or out of Denver County", () => {
        const question: Question = {
            kind: "matching",
            at: at(UNION),
            subject: { type: "county" },
        };
        for (const { board, analysis } of BOARDS) {
            expectSound(analysis, board, question, (spot) =>
                code(inDenverCounty(spot) ? "same" : "different"),
            );
        }
    });

    it("never drops a zone that holds a point in or out of the City of Denver", () => {
        const question: Question = {
            kind: "matching",
            at: at(UNION),
            subject: { type: "municipality" },
        };
        for (const { board, analysis } of BOARDS) {
            expectSound(analysis, board, question, (spot) =>
                code(inDenverCity(spot) ? "same" : "different"),
            );
        }
    });

    it("splits the Medium board at the Denver County line and keeps straddling zones", () => {
        const question: Question = {
            kind: "matching",
            at: at(UNION),
            subject: { type: "county" },
        };
        const same = possible(mediumAnalysis, question, code("same"));
        const different = possible(mediumAnalysis, question, code("different"));
        const englewood = station(medium, "Englewood Station");
        const belleview = station(medium, "Belleview Station");
        expect(inDenverCounty(englewood)).toBe(false);
        expect(same.has(englewood.id)).toBe(false);
        expect(different.has(englewood.id)).toBe(true);
        expect(same.has(UNION.id)).toBe(true);
        expect(different.has(UNION.id)).toBe(false);
        const sides = new Set(
            samplesAround(belleview, medium.setup.radiusMiles).map(
                inDenverCounty,
            ),
        );
        expect(sides).toEqual(new Set([true, false]));
        expect(same.has(belleview.id)).toBe(true);
        expect(different.has(belleview.id)).toBe(true);
        expect(mediumAnalysis.suggest(question, belleview.id)).toEqual({
            answer: null,
            reason: "Your zone is near a border or a tie. Choose an answer.",
        });
        expect(mediumAnalysis.suggest(question, englewood.id)).toEqual({
            answer: code("different"),
            reason: "Your whole zone is outside their county.",
        });
    });
});

describe("nearest places", () => {
    for (const category of ["museum", "park"] as const) {
        it(`never drops a zone whose nearest ${category} matches or differs`, () => {
            const question: Question = {
                kind: "matching",
                at: at(UNION),
                subject: { type: "nearest-landmark", category },
            };
            for (const { board, analysis } of BOARDS) {
                const places = playable(board, category);
                const seeker = nearest(places, UNION).item;
                expectSound(analysis, board, question, (spot) => {
                    const { item } = nearest(places, spot);
                    if (item === seeker) return code("same");
                    return item.name === seeker.name
                        ? undefined
                        : code("different");
                });
            }
        });
    }

    it("gives geography's own answer for every zone from the full landmark list", () => {
        const radius = medium.setup.radiusMiles * 1609.344;
        for (const category of ["park", "museum", "peak"] as const) {
            const places = filterLandmarks(
                landmarks,
                (landmark) =>
                    landmark.category === category &&
                    playable(medium, category).includes(landmark),
            );
            for (const [kind, answer] of [
                ["matching", matchNearestLandmark],
                ["measuring", measureNearestLandmark],
            ] as const) {
                const question = questionSchema.parse({
                    kind,
                    at: at(UNION),
                    subject: { type: "nearest-landmark", category },
                });
                const [first, second] =
                    kind === "matching"
                        ? (["same", "different"] as const)
                        : (["closer", "farther"] as const);
                const firstIds = possible(
                    mediumAnalysis,
                    question,
                    code(first),
                );
                const secondIds = possible(
                    mediumAnalysis,
                    question,
                    code(second),
                );
                for (const stop of medium.stops) {
                    const expected = answer(places, category, UNION, {
                        lat: stop.lat,
                        lng: stop.lng,
                        accuracyMeters: radius,
                    });
                    expect([
                        firstIds.has(stop.id),
                        secondIds.has(stop.id),
                    ]).toEqual([expected !== second, expected !== first]);
                }
            }
        }
    });

    it("never drops a zone nearer or farther from a hospital than the seeker", () => {
        const question: Question = {
            kind: "measuring",
            at: CITY_PARK,
            subject: { type: "nearest-landmark", category: "hospital" },
        };
        for (const { board, analysis } of BOARDS) {
            const places = playable(board, "hospital");
            const seeker = nearest(places, CITY_PARK).miles;
            expectSound(analysis, board, question, (spot) =>
                code(
                    nearest(places, spot).miles < seeker ? "closer" : "farther",
                ),
            );
        }
    });

    it("treats the two almost equidistant stations at Federal and 35th as a tie", () => {
        const atFederal = { lat: 39.765891, lng: -105.025055 };
        const arena = station(small, "Ball Arena / Elitch Gardens Station");
        const differenceMeters =
            Math.abs(miles(atFederal, UNION) - miles(atFederal, arena)) *
            1609.344;
        expect(differenceMeters).toBeGreaterThan(0);
        expect(differenceMeters).toBeLessThan(0.02);
        const question: Question = {
            kind: "matching",
            at: atFederal,
            subject: { type: "nearest-rail-station" },
        };
        for (const stop of [UNION, arena]) {
            expect(
                possible(smallAnalysis, question, code("same")).has(stop.id),
            ).toBe(true);
            expect(
                possible(smallAnalysis, question, code("different")).has(
                    stop.id,
                ),
            ).toBe(true);
            expect(
                smallAnalysis.suggest(question, stop.id, {
                    ...at(stop),
                    accuracyMiles: 0.002,
                }).answer,
            ).toBeNull();
        }
        expect(smallAnalysis.suggest(question, OSAGE.id).answer).toEqual(
            code("different"),
        );
    });

    it("never drops a zone by its nearest rail station", () => {
        const question: Question = {
            kind: "matching",
            at: at(OSAGE),
            subject: { type: "nearest-rail-station" },
        };
        for (const { board, analysis } of BOARDS) {
            const rail = board.stops.filter((stop) => stop.mode === "rail");
            expectSound(analysis, board, question, (spot) =>
                code(
                    nearest(rail, spot).item.id === OSAGE.id
                        ? "same"
                        : "different",
                ),
            );
        }
    });

    for (const subject of [
        "nearest-rail-station",
        "nearest-eligible-stop",
    ] as const) {
        it(`never drops a zone by distance to its ${subject}`, () => {
            const [lng, lat] = destination([UNION.lng, UNION.lat], 0.1, 0, {
                units: "miles",
            }).geometry.coordinates;
            const seekerAt = { lat, lng };
            const question: Question = {
                kind: "measuring",
                at: seekerAt,
                subject: { type: subject },
            };
            for (const { board, analysis } of BOARDS) {
                const targets = board.stops.filter(
                    (stop) =>
                        subject === "nearest-eligible-stop" ||
                        stop.mode === "rail",
                );
                const seeker = nearest(targets, seekerAt).miles;
                expectSound(analysis, board, question, (spot) =>
                    code(
                        nearest(targets, spot).miles < seeker
                            ? "closer"
                            : "farther",
                    ),
                );
            }
        });
    }

    it("ignores the seeker's labelled reference and measures from their point", () => {
        const labelled: Question = {
            kind: "measuring",
            at: DENVER_ZOO,
            subject: {
                type: "nearest-rail-station",
                reference: { name: "Union Station", ...at(UNION) },
            },
        };
        const plain: Question = {
            kind: "measuring",
            at: DENVER_ZOO,
            subject: { type: "nearest-rail-station" },
        };
        expect(possible(mediumAnalysis, labelled, code("closer"))).toEqual(
            possible(mediumAnalysis, plain, code("closer")),
        );
    });
});

describe("measuring to a county line or city limit", () => {
    it.each(["county-border", "municipality-border"] as const)(
        "only counts stretches of the %s inside the selected board",
        (type) => {
            const question: Question = {
                kind: "measuring",
                at: at(UNION),
                subject: { type },
            };
            const evans = station(small, "Evans Station");
            expect(smallAnalysis.suggest(question, evans.id).answer).toEqual(
                code("farther"),
            );
            expect(mediumAnalysis.suggest(question, evans.id).answer).toEqual(
                code("closer"),
            );
            expect(
                possible(smallAnalysis, question, code("closer")).has(evans.id),
            ).toBe(false);
            expect(
                possible(smallAnalysis, question, code("farther")).has(
                    evans.id,
                ),
            ).toBe(true);
            const alameda = station(small, "Alameda Station");
            expect(
                smallAnalysis.suggest(question, alameda.id).answer,
            ).toBeNull();
            expect(
                possible(smallAnalysis, question, code("closer")).has(
                    alameda.id,
                ),
            ).toBe(true);
            expect(
                possible(smallAnalysis, question, code("farther")).has(
                    alameda.id,
                ),
            ).toBe(true);
        },
    );

    it("never substitutes the board outline for missing administrative lines", () => {
        const { lng, lat } = UNION;
        const tight = makeBoard("small", "2026-12-26", {
            boundary: [
                [lng - 0.01, lat - 0.01],
                [lng + 0.01, lat - 0.01],
                [lng + 0.01, lat + 0.01],
                [lng - 0.01, lat + 0.01],
                [lng - 0.01, lat - 0.01],
            ],
        });
        const analysis = createAnalysis(tight, geography);
        for (const type of ["county-border", "municipality-border"] as const) {
            const question: Question = {
                kind: "measuring",
                at: at(UNION),
                subject: { type },
            };
            expect(analysis.available(question)).toBe(false);
            expect(analysis.suggest(question, UNION.id).answer).toBeNull();
            expect(possible(analysis, question, code("closer")).size).toBe(
                tight.stops.length,
            );
        }
    });

    it("uses a precise GPS area to resolve an otherwise uncertain comparison", () => {
        const [lng, lat] = destination([UNION.lng, UNION.lat], 0.12, 0, {
            units: "miles",
        }).geometry.coordinates;
        const q: Question = {
            kind: "measuring",
            at: { lat, lng },
            subject: { type: "county-border" },
        };
        expect(smallAnalysis.suggest(q, UNION.id).answer).toBeNull();
        expect(
            smallAnalysis.suggest(q, UNION.id, {
                ...at(UNION),
                accuracyMiles: 0.02,
            }).answer,
        ).toEqual(code("farther"));
    });
    it("keeps every zone and makes no suggestion without map coverage", () => {
        for (const type of ["county-border", "municipality-border"] as const) {
            for (const [analysis, from] of [
                [mediumAnalysis, COLORADO_SPRINGS],
                [coreAnalysis, UNION],
            ] as const) {
                const question: Question = {
                    kind: "measuring",
                    at: at(from),
                    subject: { type },
                };
                expect(analysis.available(question)).toBe(false);
                expect(possible(analysis, question, code("closer")).size).toBe(
                    medium.stops.length,
                );
                expect(analysis.suggest(question, UNION.id).answer).toBeNull();
            }
        }
    });
});

describe("questions about the locked stop", () => {
    const englewood = station(medium, "Englewood Station");

    it("compares served routes with the seeker's reference stop", () => {
        const question: Question = {
            kind: "matching",
            at: at(UNION),
            subject: { type: "shared-route", referenceStopId: UNION.id },
        };
        const shares = (stop: BoardStop) =>
            stop.routeIds.some((id) => UNION.routeIds.includes(id));
        expect(
            [...possible(mediumAnalysis, question, code("same"))].sort(),
        ).toEqual(
            medium.stops
                .filter(shares)
                .map((stop) => stop.id)
                .sort(),
        );
        expect(
            [...possible(mediumAnalysis, question, code("different"))].sort(),
        ).toEqual(
            medium.stops
                .filter((stop) => !shares(stop))
                .map((stop) => stop.id)
                .sort(),
        );
        const aurora = station(medium, "Aurora Metro Center Station");
        expect(aurora.routeIds).toEqual(["107R"]);
        expect(shares(englewood)).toBe(true);
        expect(mediumAnalysis.suggest(question, englewood.id).answer).toEqual(
            code("same"),
        );
        expect(
            mediumAnalysis.suggest(question, aurora.id, {
                ...COLORADO_SPRINGS,
                accuracyMiles: 5,
            }),
        ).toEqual({
            answer: code("different"),
            reason: "Your stop shares no route with theirs.",
        });
    });

    it("compares full stop name lengths with the seeker's reference stop", () => {
        const question: Question = {
            kind: "matching",
            at: at(UNION),
            subject: {
                type: "station-name-length",
                referenceStopId: UNION.id,
            },
        };
        const length = UNION.name.length;
        expect(length).toBe(13);
        const expected: [AnswerCode, (stop: BoardStop) => boolean][] = [
            ["shorter", (stop) => stop.name.length < length],
            ["same", (stop) => stop.name.length === length],
            ["longer", (stop) => stop.name.length > length],
        ];
        for (const [answer, keep] of expected) {
            expect(
                [...possible(mediumAnalysis, question, code(answer))].sort(),
            ).toEqual(
                medium.stops
                    .filter(keep)
                    .map((stop) => stop.id)
                    .sort(),
            );
        }
        const gateway = station(
            medium,
            "40th  / Airport - Gateway Park Station",
        );
        expect(gateway.name.length).toBe(38);
        expect(mediumAnalysis.suggest(question, gateway.id)).toEqual({
            answer: code("longer"),
            reason: "Your stop name is longer (38 vs 13 characters, counting spaces and punctuation).",
        });
    });

    it("asks whether the locked stop is served by a route", () => {
        const routeId = "0";
        const question: Question = {
            kind: "matching",
            at: at(UNION),
            subject: { type: "route", routeId, name: "Broadway" },
        };
        const served = medium.stops.filter((stop) =>
            stop.routeIds.includes(routeId),
        );
        expect(served.length).toBeGreaterThan(0);
        expect(
            [...possible(mediumAnalysis, question, code("same"))].sort(),
        ).toEqual(served.map((stop) => stop.id).sort());
        expect(mediumAnalysis.suggest(question, englewood.id)).toEqual({
            answer: code(
                englewood.routeIds.includes(routeId) ? "same" : "different",
            ),
            reason: englewood.routeIds.includes(routeId)
                ? "Your stop is served by this route."
                : "Your stop is not served by this route.",
        });
    });
});

describe("possibleIds", () => {
    const radius: Question = { kind: "radius", center: at(UNION), miles: 2 };
    const thermometer: Question = {
        kind: "thermometer",
        from: at(UNION),
        to: at(BLAKE),
    };

    it("keeps every stop without evidence", () => {
        expect([...smallAnalysis.possibleIds([])].sort()).toEqual(
            allIds(small),
        );
    });

    it("keeps only stops possible for every answer", () => {
        const inside = possible(smallAnalysis, radius, code("inside"));
        const colder = possible(smallAnalysis, thermometer, code("colder"));
        const both = smallAnalysis.possibleIds([
            { question: thermometer, answer: code("colder") },
            { question: radius, answer: code("inside") },
        ]);
        expect([...both].sort()).toEqual(
            [...inside].filter((id) => colder.has(id)).sort(),
        );
        expect(
            smallAnalysis.possibleIds([
                { question: radius, answer: code("inside") },
                { question: thermometer, answer: code("colder") },
            ]),
        ).toEqual(both);
    });

    it("returns the same set again for the same evidence", () => {
        const evidence = [{ question: radius, answer: code("inside") }];
        expect(smallAnalysis.possibleIds(evidence)).toBe(
            smallAnalysis.possibleIds(evidence),
        );
    });

    it("ignores manual, unable, mismatched and unresolvable answers", () => {
        const tentacles: Question = {
            kind: "tentacles",
            center: at(UNION),
            miles: 1,
            choices: [{ name: "Only", ...at(UNION) }],
        };
        const ignored = [
            {
                question: { kind: "manual", text: "What do you see?" },
                answer: { type: "text", text: "A bridge" },
            },
            { question: radius, answer: { type: "unable", note: "No signal" } },
            { question: radius, answer: code("hotter") },
            { question: radius, answer: { type: "text", text: "inside" } },
            { question: tentacles, answer: { type: "choice", index: 3 } },
            {
                question: {
                    kind: "matching",
                    at: at(UNION),
                    subject: { type: "shared-route", referenceStopId: "nope" },
                },
                answer: code("same"),
            },
            {
                question: {
                    kind: "matching",
                    at: at(UNION),
                    subject: { type: "route", routeId: "not-a-route" },
                },
                answer: code("same"),
            },
            {
                question: {
                    kind: "matching",
                    at: COLORADO_SPRINGS,
                    subject: { type: "county" },
                },
                answer: code("same"),
            },
        ] satisfies { question: Question; answer: Answer }[];
        for (const evidence of ignored) {
            expect([...smallAnalysis.possibleIds([evidence])].sort()).toEqual(
                allIds(small),
            );
        }
        const county: Question = {
            kind: "matching",
            at: at(UNION),
            subject: { type: "county" },
        };
        expect(
            [
                ...coreAnalysis.possibleIds([
                    { question: county, answer: code("same") },
                ]),
            ].sort(),
        ).toEqual(allIds(medium));
    });

    it("can rule out every stop", () => {
        const nowhere: Question = {
            kind: "radius",
            center: COLORADO_SPRINGS,
            miles: 0.1,
        };
        expect(possible(smallAnalysis, nowhere, code("inside")).size).toBe(0);
    });

    it("handles odd questions that still pass the schema", () => {
        const odd = [
            { kind: "radius", center: { lat: -90, lng: 180 }, miles: 50 },
            {
                kind: "thermometer",
                from: at(UNION),
                to: { lat: UNION.lat + 1e-12, lng: UNION.lng },
            },
            {
                kind: "measuring",
                at: { lat: 90, lng: -180 },
                subject: { type: "nearest-eligible-stop" },
            },
            {
                kind: "matching",
                at: { lat: 90, lng: -180 },
                subject: { type: "nearest-landmark", category: "zoo" },
            },
            {
                kind: "tentacles",
                center: at(UNION),
                miles: 50,
                choices: [
                    { name: "A", ...at(UNION) },
                    { name: "B", ...at(UNION) },
                ],
            },
        ].map((question) => questionSchema.parse(question));
        for (const question of odd) {
            for (const answer of [
                code("inside"),
                code("hotter"),
                code("closer"),
                code("same"),
                { type: "choice", index: 1 } as const,
            ]) {
                expect(() =>
                    smallAnalysis.possibleIds([{ question, answer }]),
                ).not.toThrow();
            }
        }
        const [, , , , tied] = odd;
        expect(
            [
                ...possible(smallAnalysis, tied, { type: "choice", index: 1 }),
            ].sort(),
        ).toEqual(allIds(small));
    });
});

describe("suggest", () => {
    const question: Question = { kind: "radius", center: at(UNION), miles: 2 };

    it("answers from the whole zone only when it is on one side", () => {
        expect(smallAnalysis.suggest(question, UNION.id)).toEqual({
            answer: code("inside"),
            reason: "Your whole zone is inside the circle.",
        });
        expect(smallAnalysis.suggest(question, KNOX.id)).toEqual({
            answer: null,
            reason: "Your zone crosses the line. Choose an answer.",
        });
    });

    it("uses a precise GPS fix inside the zone", () => {
        expect(
            smallAnalysis.suggest(question, KNOX.id, {
                ...at(KNOX),
                accuracyMiles: 0.02,
            }),
        ).toEqual({
            answer: code("outside"),
            reason: "Your whole GPS area is outside the circle.",
        });
        const toward = (bearing: number) => {
            const [lng, lat] = destination([KNOX.lng, KNOX.lat], 0.2, bearing, {
                units: "miles",
            }).geometry.coordinates;
            return smallAnalysis.suggest(question, KNOX.id, {
                lat,
                lng,
                accuracyMiles: 0.02,
            }).answer;
        };
        expect(miles(UNION, KNOX)).toBeGreaterThan(2);
        expect(toward(-90)).toEqual(code("outside"));
        expect(toward(90)).toEqual(code("inside"));
    });

    it("refuses a GPS fix outside the zone or less precise than it", () => {
        const [lng, lat] = destination([KNOX.lng, KNOX.lat], 0.3, 90, {
            units: "miles",
        }).geometry.coordinates;
        expect(
            smallAnalysis.suggest(question, KNOX.id, {
                lat,
                lng,
                accuracyMiles: 0.01,
            }),
        ).toEqual({
            answer: null,
            reason: "Your GPS position is outside your zone. Choose an answer.",
        });
        for (const accuracyMiles of [0, 0.3, Number.NaN, Infinity]) {
            expect(
                smallAnalysis.suggest(question, UNION.id, {
                    ...at(UNION),
                    accuracyMiles,
                }),
            ).toEqual({
                answer: null,
                reason: "Your GPS is not precise enough. Choose an answer.",
            });
        }
    });

    it("does not suggest for an unknown lock, manual questions or missing data", () => {
        expect(smallAnalysis.suggest(question, "not-a-stop")).toEqual({
            answer: null,
            reason: "Your stop is not on this board.",
        });
        expect(
            smallAnalysis.suggest(
                { kind: "manual", text: "What is above you?" },
                UNION.id,
            ).answer,
        ).toBeNull();
        expect(
            coreAnalysis.suggest(
                {
                    kind: "matching",
                    at: at(UNION),
                    subject: { type: "county" },
                },
                UNION.id,
            ),
        ).toEqual({
            answer: null,
            reason: "No map data for this question. Choose an answer.",
        });
    });
});

describe("available", () => {
    it("reports which questions this board and data can evaluate", () => {
        const yes: Question[] = [
            { kind: "radius", center: at(UNION), miles: 1 },
            { kind: "thermometer", from: at(UNION), to: at(BLAKE) },
            {
                kind: "tentacles",
                center: at(UNION),
                miles: 1,
                choices: [{ name: "Custom", ...at(BLAKE) }],
            },
            {
                kind: "matching",
                at: at(UNION),
                subject: { type: "route", routeId: "0" },
            },
            {
                kind: "matching",
                at: at(UNION),
                subject: { type: "shared-route", referenceStopId: UNION.id },
            },
            {
                kind: "matching",
                at: at(UNION),
                subject: {
                    type: "station-name-length",
                    referenceStopId: UNION.id,
                },
            },
            {
                kind: "matching",
                at: at(UNION),
                subject: { type: "nearest-rail-station" },
            },
            {
                kind: "measuring",
                at: at(UNION),
                subject: { type: "nearest-eligible-stop" },
            },
        ];
        const needsData: Question[] = [
            { kind: "matching", at: at(UNION), subject: { type: "county" } },
            {
                kind: "matching",
                at: at(UNION),
                subject: { type: "municipality" },
            },
            {
                kind: "measuring",
                at: at(UNION),
                subject: { type: "nearest-landmark", category: "library" },
            },
        ];
        for (const question of yes) {
            expect(coreAnalysis.available(question)).toBe(true);
            expect(mediumAnalysis.available(question)).toBe(true);
        }
        for (const question of needsData) {
            expect(coreAnalysis.available(question)).toBe(false);
            expect(mediumAnalysis.available(question)).toBe(true);
        }
        const no: Question[] = [
            { kind: "manual", text: "Send a photo" },
            {
                kind: "matching",
                at: at(UNION),
                subject: { type: "route", routeId: "not-a-route" },
            },
            {
                kind: "matching",
                at: at(UNION),
                subject: { type: "shared-route", referenceStopId: "nope" },
            },
            {
                kind: "matching",
                at: COLORADO_SPRINGS,
                subject: { type: "county" },
            },
            {
                kind: "measuring",
                at: COLORADO_SPRINGS,
                subject: { type: "nearest-landmark", category: "museum" },
            },
        ];
        for (const question of no) {
            expect(mediumAnalysis.available(question)).toBe(false);
        }
    });

    it("does not count landmarks outside the play boundary", () => {
        const [lng, lat] = [UNION.lng, UNION.lat];
        const tiny = makeBoard("small", "2026-12-26", {
            boundary: [
                [lng - 0.01, lat - 0.01],
                [lng + 0.01, lat - 0.01],
                [lng + 0.01, lat + 0.01],
                [lng - 0.01, lat + 0.01],
                [lng - 0.01, lat - 0.01],
            ],
        });
        const zoo: Question = {
            kind: "matching",
            at: at(UNION),
            subject: { type: "nearest-landmark", category: "zoo" },
        };
        expect(createAnalysis(tiny, geography).available(zoo)).toBe(false);
        expect(smallAnalysis.available(zoo)).toBe(true);
    });
});

describe("places", () => {
    it("lists named places inside the board and range, nearest first", () => {
        const found = mediumAnalysis.places("museum", UNION, 1);
        const gaps = found.map((place) => miles(UNION, place));
        expect(gaps).toEqual([...gaps].sort((a, b) => a - b));
        expect(Math.max(...gaps)).toBeLessThanOrEqual(1);
        for (const place of found) {
            expect(namedPlaceSchema.parse(place)).toEqual(place);
        }
    });

    it("includes a place exactly at the range and at the queried point", () => {
        const found = mediumAnalysis.places("museum", UNION, 1);
        const last = found[found.length - 1];
        const reach = distanceMiles(UNION, last);
        expect(mediumAnalysis.places("museum", UNION, reach)).toEqual(found);
        expect(mediumAnalysis.places("museum", UNION, reach - 1e-4)).toEqual(
            found.slice(0, -1),
        );
        const federal = landmarks.landmarks.find(
            ({ name }) => name === "Denver Federal Center Museum",
        );
        if (!federal) throw new Error("missing museum");
        expect(mediumAnalysis.places("museum", federal, 0.5)[0]).toEqual({
            name: federal.name,
            lat: federal.lat,
            lng: federal.lng,
        });
        expect(
            smallAnalysis
                .places("museum", federal, 0.5)
                .map(({ name }) => name),
        ).not.toContain(federal.name);
    });

    it("merges repeated entries for one place and numbers distinct namesakes", () => {
        const start = { lat: 39.68716, lng: -105.02276 };
        const found = mediumAnalysis.places("park", start, 1.2);
        const sanderson = found.filter(({ name }) =>
            name.startsWith("Sanderson Gulch Park & Trail"),
        );
        expect(sanderson).toEqual([
            { name: "Sanderson Gulch Park & Trail", ...start },
            {
                name: "Sanderson Gulch Park & Trail (2)",
                lat: 39.69217,
                lng: -105.0039,
            },
        ]);
        expect(new Set(found.map(({ name }) => name)).size).toBe(found.length);
    });

    it("is empty before the landmark file loads", () => {
        expect(coreAnalysis.places("museum", UNION, 1)).toEqual([]);
    });
});

describe("loadAnalysis", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("rejects when a data file fails, then loads only local files on retry", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response("unavailable", { status: 503 })),
        );
        await expect(loadAnalysis(medium)).rejects.toThrow("503");
        const fetched: string[] = [];
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string) => {
                fetched.push(url);
                return new Response(readFileSync(`public-live${url}`));
            }),
        );
        const loaded = await loadAnalysis(medium);
        expect(fetched.sort()).toEqual([
            "/live/denver-areas.json",
            "/live/denver-landmarks.json",
        ]);
        expect(
            loaded.available({
                kind: "matching",
                at: at(UNION),
                subject: { type: "county" },
            }),
        ).toBe(true);
    });

    it("credits every data file and its source", () => {
        for (const part of [
            "/live/denver-transit.json",
            "/live/denver-areas.json",
            "/live/denver-landmarks.json",
            "https://tigerweb.geo.census.gov/",
            "https://www.openstreetmap.org/copyright",
            "https://opendatacommons.org/licenses/odbl/1-0/",
            catalog.source.url,
        ]) {
            expect(DATA_SOURCES).toContain(part);
        }
    });
});
