import {
    type Analysis,
    type Coordinate,
    distanceMiles,
    type Evidence,
} from "@/live/analysis";
import type { Board, BoardRoute, BoardStop } from "@/live/board";
import { type AreaLevel, findArea } from "@/live/geography";
import {
    type Answer,
    type AnswerCode,
    answerCodes,
    answerFits,
    type ExchangeRecord,
    type LandmarkCategory,
    type Question,
    type QuestionKind,
} from "@/live/protocol";

import { formatMiles, placeName, routeLabel } from "./stops";

export type Outcome = AnswerCode | number;

export interface Atlas {
    readonly stops: readonly BoardStop[];
    readonly stopById: ReadonlyMap<string, BoardStop>;
    readonly routeById: ReadonlyMap<string, BoardRoute>;
    name(point: Coordinate): string;
    area(level: AreaLevel, point: Coordinate): string | undefined;
    borderMiles(level: AreaLevel, point: Coordinate): number | undefined;
}

export function atlasOf(board: Board, analysis?: Analysis): Atlas {
    const areas = analysis?.areas;
    const names = new Map<string, string>();
    return {
        stops: board.stops,
        stopById: new Map(board.stops.map((stop) => [stop.id, stop])),
        routeById: new Map(board.routes.map((route) => [route.id, route])),
        name(point) {
            const key = `${point.lat},${point.lng}`;
            let name = names.get(key);
            if (name === undefined) {
                name = placeName(board.stops, point);
                names.set(key, name);
            }
            return name;
        },
        area(level, point) {
            if (!areas) return undefined;
            const match = findArea(areas, level, point);
            if (match.status === "inside") return match.area.name;
            if (match.status === "border") {
                return match.candidates.map((area) => area.name).join(" or ");
            }
            return undefined;
        },
        borderMiles(level, point) {
            return analysis?.borders?.(level, point)?.miles;
        },
    };
}

export const KIND_LABEL: Record<QuestionKind, string> = {
    radius: "Radius",
    thermometer: "Thermometer",
    matching: "Matching",
    measuring: "Measuring",
    tentacles: "Tentacles",
    manual: "Photo or text",
};

export const CATEGORY_LABEL: Record<
    LandmarkCategory,
    { one: string; many: string }
> = {
    cinema: { one: "cinema", many: "cinemas" },
    consulate: { one: "consulate", many: "consulates" },
    golf_course: { one: "golf course", many: "golf courses" },
    hospital: { one: "hospital", many: "hospitals" },
    library: { one: "library", many: "libraries" },
    museum: { one: "museum", many: "museums" },
    park: { one: "park", many: "parks" },
    peak: { one: "mountain peak", many: "mountain peaks" },
    theme_park: { one: "theme park", many: "theme parks" },
    zoo: { one: "zoo", many: "zoos" },
};

export const NAME_LENGTH_RULE =
    "Count every character of the RTD stop name, including spaces, digits and punctuation.";

export interface Description {
    text: string;
    hint?: string;
}

type Matching = Extract<Question, { kind: "matching" }>;
type Measuring = Extract<Question, { kind: "measuring" }>;

function servedBy(route: BoardRoute | undefined, fallback: string): string {
    if (!route) return fallback;
    return route.mode === "rail"
        ? `the ${routeLabel(route)}`
        : routeLabel(route);
}

function describeMatching(q: Matching, atlas: Atlas): Description {
    const { subject } = q;
    const at = atlas.name(q.at);
    switch (subject.type) {
        case "county":
        case "municipality": {
            const area = atlas.area(subject.type, q.at);
            const unit =
                subject.type === "county"
                    ? "county"
                    : "city or unincorporated area";
            return {
                text: `Are you in the same ${unit} as ${at}?`,
                hint: area ? `That pin is in ${area}.` : undefined,
            };
        }
        case "nearest-landmark":
            return {
                text: `Is your nearest ${CATEGORY_LABEL[subject.category].one} the same as at ${at}?`,
            };
        case "nearest-rail-station":
            return {
                text: `Is your nearest rail station the same as at ${at}?`,
                hint: subject.reference
                    ? `Theirs is ${subject.reference.name}.`
                    : undefined,
            };
        case "route": {
            const route = atlas.routeById.get(subject.routeId);
            return {
                text: `Is your hiding stop served by ${servedBy(route, subject.name ?? `route ${subject.routeId}`)}?`,
                hint: route?.name,
            };
        }
        case "shared-route": {
            const stop = atlas.stopById.get(subject.referenceStopId);
            return {
                text: `Does your hiding stop share a route with ${stop?.name ?? `stop ${subject.referenceStopId}`}?`,
                hint: stop
                    ? `Its routes: ${stop.routeIds
                          .map((id) => atlas.routeById.get(id)?.code ?? id)
                          .join(", ")}.`
                    : undefined,
            };
        }
        case "station-name-length": {
            const stop = atlas.stopById.get(subject.referenceStopId);
            const name = stop
                ? `“${stop.name}” (${stop.name.length} characters)`
                : `stop ${subject.referenceStopId}`;
            return {
                text: `Is your hiding stop's name shorter than, the same length as, or longer than ${name}?`,
                hint: NAME_LENGTH_RULE,
            };
        }
    }
}

function describeMeasuring({ at, subject }: Measuring, atlas: Atlas) {
    const closerTo = (thing: string) =>
        `Are you closer to ${thing} than we are at ${atlas.name(at)}?`;
    const border = (level: AreaLevel, line: string): Description => {
        const miles = atlas.borderMiles(level, at);
        const theirs =
            miles === undefined
                ? ""
                : ` That pin is ${formatMiles(miles)} from its nearest one.`;
        return {
            text: closerTo(`a ${line}`),
            hint: `Use your nearest ${line} inside the game, from either side. The outline alone doesn't count.${theirs}`,
        };
    };
    switch (subject.type) {
        case "nearest-landmark":
            return {
                text: closerTo(`a ${CATEGORY_LABEL[subject.category].one}`),
            };
        case "nearest-rail-station":
            return { text: closerTo("a rail station") };
        case "nearest-eligible-stop":
            return { text: closerTo("a stop in the game") };
        case "county-border":
            return border("county", "county line");
        case "municipality-border":
            return border("municipality", "city or town limit");
    }
}

export function describe(question: Question, atlas: Atlas): Description {
    switch (question.kind) {
        case "radius":
            return {
                text: `Are you within ${formatMiles(question.miles)} of ${atlas.name(question.center)}?`,
            };
        case "thermometer":
            return {
                text: `We moved ${formatMiles(distanceMiles(question.from, question.to))} from ${atlas.name(question.from)} to ${atlas.name(question.to)}. Are you hotter or colder?`,
                hint: "Hotter means you are nearer the end than the start.",
            };
        case "matching":
            return describeMatching(question, atlas);
        case "measuring":
            return describeMeasuring(question, atlas);
        case "tentacles":
            return {
                text: `Within ${formatMiles(question.miles)} of ${atlas.name(question.center)}, which of these are you nearest: ${question.choices
                    .map((choice) => choice.name)
                    .join(", ")}?`,
                hint: "If you are outside the circle, say so.",
            };
        case "manual":
            return {
                text: question.text,
                hint: question.requestPhoto ? "Photo requested." : undefined,
            };
    }
}

export function outcomesOf(question: Question): Outcome[] {
    if (question.kind === "tentacles") {
        return [...question.choices.map((_, index) => index), "outside"];
    }
    return [...answerCodes(question)];
}

export function previewAnswers(
    question: Question | null,
    analysis: Analysis,
    evidence: readonly Evidence[],
) {
    const available = question !== null && analysis.available(question);
    const choices = new Map<Outcome, ReadonlySet<string>>();
    const seen = new Set<string>();
    const shared = new Set<string>();
    if (available) {
        for (const outcome of outcomesOf(question)) {
            const ids = analysis.possibleIds([
                ...evidence,
                { question, answer: answerFor(outcome) },
            ]);
            choices.set(outcome, ids);
            for (const id of ids) {
                if (seen.has(id)) shared.add(id);
                else seen.add(id);
            }
        }
    }
    return { available, choices, overlap: shared.size };
}

const CODE_LABEL: Record<AnswerCode, string> = {
    inside: "Inside",
    outside: "Outside",
    hotter: "Hotter",
    colder: "Colder",
    same: "Same",
    different: "Different",
    closer: "Closer",
    farther: "Farther",
    shorter: "Shorter",
    longer: "Longer",
};

export function outcomeLabel(question: Question, outcome: Outcome): string {
    if (typeof outcome === "number") {
        return question.kind === "tentacles"
            ? (question.choices[outcome]?.name ?? `Choice ${outcome + 1}`)
            : `Choice ${outcome + 1}`;
    }
    if (question.kind === "tentacles" && outcome === "outside") {
        return "Outside the circle";
    }
    if (question.kind === "matching") {
        const { type } = question.subject;
        if (type === "route") return outcome === "same" ? "Yes" : "No";
        if (type === "shared-route") {
            return outcome === "same"
                ? "Yes, shares a route"
                : "No shared route";
        }
        if (type === "station-name-length" && outcome === "same") {
            return "Same length";
        }
    }
    return CODE_LABEL[outcome];
}

export function answerFor(outcome: Outcome): Answer {
    return typeof outcome === "number"
        ? { type: "choice", index: outcome }
        : { type: "code", code: outcome };
}

export function answerText(question: Question, answer: Answer): string {
    switch (answer.type) {
        case "code":
            return outcomeLabel(question, answer.code);
        case "choice":
            return outcomeLabel(question, answer.index);
        case "text":
            return answer.text;
        case "null":
            return "Null · no eligible target";
        case "veto":
            return "Vetoed";
        case "remove":
            return "Vetoed for this round";
        case "randomize":
            return "Randomized";
        case "unable":
            return "Unable to answer";
    }
}

export function answerNote(answer: Answer): string | undefined {
    return "note" in answer ? answer.note : undefined;
}

export function confirmedEvidence(
    exchanges: readonly ExchangeRecord[],
): Evidence[] {
    return exchanges.flatMap(({ question, reply }) =>
        reply &&
        (reply.answer.type === "code" || reply.answer.type === "choice") &&
        answerFits(question, reply.answer)
            ? [{ question, answer: reply.answer }]
            : [],
    );
}

export interface Shapes {
    points: (Coordinate & { label: string })[];
    circles: (Coordinate & { miles: number })[];
    lines: Coordinate[][];
}

export const NO_SHAPES: Shapes = { points: [], circles: [], lines: [] };

const RADIANS = Math.PI / 180;
const DIVIDER_DEGREES = 0.6;

export function divider(a: Coordinate, b: Coordinate): Coordinate[] {
    const k = Math.cos(((a.lat + b.lat) / 2) * RADIANS);
    const [ax, ay, bx, by] = [a.lng * k, a.lat, b.lng * k, b.lat];
    const [dx, dy] = [bx - ax, by - ay];
    const length = Math.hypot(dx, dy);
    if (length === 0) return [];
    const [mx, my] = [(ax + bx) / 2, (ay + by) / 2];
    const [px, py] = [
        (-dy / length) * DIVIDER_DEGREES,
        (dx / length) * DIVIDER_DEGREES,
    ];
    return [
        { lat: my - py, lng: (mx - px) / k },
        { lat: my + py, lng: (mx + px) / k },
    ];
}

const at = (point: Coordinate, label: string) => ({
    lat: point.lat,
    lng: point.lng,
    label,
});

export function shapesOf(question: Question, atlas: Atlas): Shapes {
    switch (question.kind) {
        case "radius":
            return {
                points: [at(question.center, "Center")],
                circles: [{ ...question.center, miles: question.miles }],
                lines: [],
            };
        case "thermometer":
            return {
                points: [at(question.from, "Start"), at(question.to, "End")],
                circles: [],
                lines: [
                    [question.from, question.to],
                    divider(question.from, question.to),
                ],
            };
        case "matching": {
            const { subject } = question;
            if (subject.type === "route") return NO_SHAPES;
            if (
                subject.type === "shared-route" ||
                subject.type === "station-name-length"
            ) {
                const stop = atlas.stopById.get(subject.referenceStopId);
                return stop
                    ? { ...NO_SHAPES, points: [at(stop, stop.name)] }
                    : NO_SHAPES;
            }
            return { ...NO_SHAPES, points: [at(question.at, "Seekers")] };
        }
        case "measuring":
            return { ...NO_SHAPES, points: [at(question.at, "Seekers")] };
        case "tentacles":
            return {
                points: [
                    at(question.center, "Center"),
                    ...question.choices.map((choice) =>
                        at(choice, choice.name),
                    ),
                ],
                circles: [{ ...question.center, miles: question.miles }],
                lines: [],
            };
        case "manual":
            return NO_SHAPES;
    }
}

export function focusOf(question: Question): Coordinate | undefined {
    switch (question.kind) {
        case "radius":
        case "tentacles":
            return question.center;
        case "thermometer":
            return question.to;
        case "matching":
            return question.subject.type === "route" ? undefined : question.at;
        case "measuring":
            return question.at;
        case "manual":
            return undefined;
    }
}
