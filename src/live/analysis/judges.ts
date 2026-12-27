import { type Board, type BoardStop, ringContains } from "@/live/board";
import {
    type AreaLevel,
    type AreaSet,
    type BorderLookup,
    bordersInPlay,
    filterLandmarks,
    findArea,
    type GeoPoint,
    type Landmark,
    type LandmarkSet,
    matchArea,
    matchNearestLandmark,
    measureBorder,
    measureNearestLandmark,
    nearestLandmark,
} from "@/live/geography";
import {
    type AnswerCode,
    answerCodes,
    type LandmarkCategory,
    type Question,
} from "@/live/protocol";

import {
    bisector,
    distanceMiles,
    METERS_PER_MILE,
    type PointIndex,
    pointIndex,
    type Spot,
    TIE_MILES,
    unit,
} from "./sphere";

export type Outcome = AnswerCode | number;
export type Hider = { stop: BoardStop; spot: Spot };
export type Geography = { areas: AreaSet; landmarks: LandmarkSet };
export type Places = { set: LandmarkSet; index: PointIndex<Landmark> };

export interface Judge {
    readonly usesStop: boolean;
    outcomes(hider: Hider): readonly Outcome[];
}

export interface Context {
    readonly stopById: ReadonlyMap<string, BoardStop>;
    readonly routeIds: ReadonlySet<string>;
    readonly stops: PointIndex<BoardStop>;
    readonly rail: PointIndex<BoardStop>;
    readonly areas?: AreaSet;
    readonly borders?: BorderLookup;
    readonly landmarks: ReadonlyMap<LandmarkCategory, Places>;
}

type Matching = Extract<Question, { kind: "matching" }>;
type Measuring = Extract<Question, { kind: "measuring" }>;
type Tentacles = Extract<Question, { kind: "tentacles" }>;

const LANDMARK_SLACK_MILES = 0.1;
const STATION_TIE_MILES = 1 / METERS_PER_MILE;

export function context(board: Board, geography?: Geography): Context {
    const landmarks = new Map<LandmarkCategory, Places>();
    if (geography) {
        const playable = filterLandmarks(geography.landmarks, ({ lat, lng }) =>
            ringContains(board.setup.boundary, [lng, lat]),
        );
        for (const { category } of playable.landmarks) {
            if (landmarks.has(category)) continue;
            const set = filterLandmarks(
                playable,
                (landmark) => landmark.category === category,
            );
            landmarks.set(category, { set, index: pointIndex(set.landmarks) });
        }
    }
    return {
        stopById: new Map(board.stops.map((stop) => [stop.id, stop])),
        routeIds: new Set(board.stops.flatMap((stop) => stop.routeIds)),
        stops: pointIndex(board.stops),
        rail: pointIndex(board.stops.filter((stop) => stop.mode === "rail")),
        areas: geography?.areas,
        borders:
            geography && bordersInPlay(geography.areas, board.setup.boundary),
        landmarks,
    };
}

function possible(...pairs: [Outcome, boolean][]): Outcome[] {
    return pairs.filter(([, ok]) => ok).map(([outcome]) => outcome);
}

function decided(question: Question, code: AnswerCode | undefined) {
    return code ? [code] : answerCodes(question);
}

const atSpot = (outcomes: (spot: Spot) => readonly Outcome[]): Judge => ({
    usesStop: false,
    outcomes: ({ spot }) => outcomes(spot),
});

const atStop = (outcome: (stop: BoardStop) => Outcome): Judge => ({
    usesStop: true,
    outcomes: ({ stop }) => [outcome(stop)],
});

const geoPoint = ({ lat, lng, miles }: Spot): GeoPoint => ({
    lat,
    lng,
    accuracyMeters: miles * METERS_PER_MILE,
});

function compare(hider: number, spot: Spot, seeker: number) {
    return possible(
        ["closer", hider - spot.miles <= seeker + TIE_MILES],
        ["farther", hider + spot.miles >= seeker - TIE_MILES],
    );
}

function localPlaces(
    { set, index }: Places,
    spot: Spot,
    seeker: readonly Landmark[],
): LandmarkSet {
    const nearest = index.nearestMiles(spot);
    const margin = 2 * Math.max(spot.miles, 30 / METERS_PER_MILE);
    const nearby = index.within(spot, nearest + margin + LANDMARK_SLACK_MILES);
    return { ...set, landmarks: [...new Set([...seeker, ...nearby])] };
}

function landmarkJudge(
    question: Matching | Measuring,
    category: LandmarkCategory,
    ctx: Context,
): Judge | undefined {
    const places = ctx.landmarks.get(category);
    if (!places) return undefined;
    const seeker = nearestLandmark(places.set, category, question.at);
    if (seeker.status !== "found") return undefined;
    const answer =
        question.kind === "matching"
            ? matchNearestLandmark
            : measureNearestLandmark;
    return atSpot((spot) =>
        decided(
            question,
            answer(
                localPlaces(places, spot, seeker.candidates),
                category,
                question.at,
                geoPoint(spot),
            ),
        ),
    );
}

function areaJudge(
    question: Matching,
    level: AreaLevel,
    areas: AreaSet | undefined,
): Judge | undefined {
    if (!areas || findArea(areas, level, question.at).status === "uncovered")
        return undefined;
    return atSpot((spot) =>
        decided(question, matchArea(areas, level, question.at, geoPoint(spot))),
    );
}

function borderJudge(
    question: Measuring,
    level: AreaLevel,
    borders: BorderLookup | undefined,
): Judge | undefined {
    if (!borders) return undefined;
    const seeker = borders(level, question.at);
    if (!seeker) return undefined;
    return atSpot((spot) => {
        const hider = borders(level, geoPoint(spot));
        return decided(
            question,
            hider ? measureBorder(seeker, hider) : undefined,
        );
    });
}

function railMatchJudge(question: Matching, rail: PointIndex<BoardStop>) {
    const seeker = rail.nearestMiles(question.at);
    if (!Number.isFinite(seeker)) return undefined;
    const candidates = rail.within(question.at, seeker + STATION_TIE_MILES);
    const [only] = candidates;
    return atSpot((spot) => {
        const nearest = rail.nearestMiles(spot);
        const hider = rail.within(
            spot,
            nearest + 2 * spot.miles + STATION_TIE_MILES,
        );
        return possible(
            ["same", hider.some((stop) => candidates.includes(stop))],
            [
                "different",
                candidates.length > 1 || hider.some((stop) => stop !== only),
            ],
        );
    });
}

function matchingJudge(question: Matching, ctx: Context): Judge | undefined {
    const { subject } = question;
    switch (subject.type) {
        case "county":
        case "municipality":
            return areaJudge(question, subject.type, ctx.areas);
        case "nearest-landmark":
            return landmarkJudge(question, subject.category, ctx);
        case "nearest-rail-station":
            return railMatchJudge(question, ctx.rail);
        case "route": {
            const { routeId } = subject;
            if (!ctx.routeIds.has(routeId)) return undefined;
            return atStop((stop) =>
                stop.routeIds.includes(routeId) ? "same" : "different",
            );
        }
        case "shared-route": {
            const reference = ctx.stopById.get(subject.referenceStopId);
            if (!reference) return undefined;
            return atStop((stop) =>
                stop.routeIds.some((id) => reference.routeIds.includes(id))
                    ? "same"
                    : "different",
            );
        }
        case "station-name-length": {
            const reference = ctx.stopById.get(subject.referenceStopId);
            if (!reference) return undefined;
            return atStop(({ name }) =>
                name.length < reference.name.length
                    ? "shorter"
                    : name.length > reference.name.length
                      ? "longer"
                      : "same",
            );
        }
    }
}

function measuringJudge(question: Measuring, ctx: Context): Judge | undefined {
    const { subject } = question;
    switch (subject.type) {
        case "nearest-landmark":
            return landmarkJudge(question, subject.category, ctx);
        case "county-border":
            return borderJudge(question, "county", ctx.borders);
        case "municipality-border":
            return borderJudge(question, "municipality", ctx.borders);
        case "nearest-rail-station":
            return stopMeasureJudge(question, ctx.rail);
        case "nearest-eligible-stop":
            return stopMeasureJudge(question, ctx.stops);
    }
}

function stopMeasureJudge(
    question: Measuring,
    index: PointIndex<BoardStop>,
): Judge | undefined {
    const seeker = index.nearestMiles(question.at);
    if (!Number.isFinite(seeker)) return undefined;
    return atSpot((spot) => compare(index.nearestMiles(spot), spot, seeker));
}

function tentaclesJudge({ center, miles, choices }: Tentacles): Judge {
    const sides = choices.map((near, i) =>
        choices.flatMap((far, j) => (i === j ? [] : [bisector(near, far)])),
    );
    return atSpot((spot) => {
        const distance = distanceMiles(spot, center);
        const outside: [Outcome, boolean] = [
            "outside",
            distance + spot.miles >= miles - TIE_MILES,
        ];
        if (distance - spot.miles > miles + TIE_MILES) {
            return possible(outside);
        }
        const point = unit(spot);
        return possible(
            outside,
            ...sides.map((row, index): [Outcome, boolean] => [
                index,
                row.every((side) => side(point) >= -spot.miles - TIE_MILES),
            ]),
        );
    });
}

export function judge(question: Question, ctx: Context): Judge | undefined {
    switch (question.kind) {
        case "radius":
            return atSpot((spot) => {
                const distance = distanceMiles(spot, question.center);
                return possible(
                    [
                        "inside",
                        distance - spot.miles <= question.miles + TIE_MILES,
                    ],
                    [
                        "outside",
                        distance + spot.miles >= question.miles - TIE_MILES,
                    ],
                );
            });
        case "thermometer": {
            const side = bisector(question.to, question.from);
            return atSpot((spot) => {
                const miles = side(unit(spot));
                return possible(
                    ["hotter", miles >= -spot.miles - TIE_MILES],
                    ["colder", miles <= spot.miles + TIE_MILES],
                );
            });
        }
        case "matching":
            return matchingJudge(question, ctx);
        case "measuring":
            return measuringJudge(question, ctx);
        case "tentacles":
            return tentaclesJudge(question);
        case "manual":
            return undefined;
    }
}
