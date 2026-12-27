import {
    type Coordinate,
    distanceMiles,
    type NamedPoint,
} from "@/live/analysis";
import type { Board, BoardStop } from "@/live/board";
import {
    type LandmarkCategory,
    MAX_QUESTION_MILES,
    MAX_TENTACLE_CHOICES,
    type Question,
    type QuestionKind,
    questionSchema,
} from "@/live/protocol";
import {
    DENVER_BORDERS,
    DENVER_DIVISIONS,
    type DraftFill,
    entries,
} from "@/live/questionBook";

import {
    type Atlas,
    CATEGORY_LABEL,
    type Outcome,
    outcomesOf,
} from "./questions";
import { formatMiles, nearestStop, stopsByDistance } from "./stops";

export interface Pin {
    lat: number;
    lng: number;
    label: string;
    stopId?: string;
}

export type MatchTopic =
    | "route"
    | "shared-route"
    | "station-name-length"
    | "nearest-rail-station"
    | "county"
    | "municipality"
    | "nearest-landmark";

export type MeasureTopic =
    | "nearest-rail-station"
    | "nearest-eligible-stop"
    | "county-border"
    | "municipality-border"
    | "nearest-landmark";

export type Target = "point" | "end" | "choice";

export interface CustomPlace {
    id: number;
    name: string;
    lat: number;
    lng: number;
}

export interface Draft {
    catalogId?: string;
    kind: QuestionKind;
    point: Pin;
    end: Pin;
    miles: string;
    match: MatchTopic;
    measure: MeasureTopic;
    category: LandmarkCategory;
    routeId: string;
    source: "nearby" | "custom";
    custom: CustomPlace[];
    text: string;
    requestPhoto: boolean;
    target: Target;
    nextPlace: number;
    rule?:
        | { kind: "manual" | "tentacles" }
        | { kind: "thermometer"; minMiles: number };
}

export const KINDS: QuestionKind[] = [
    "radius",
    "thermometer",
    "matching",
    "measuring",
    "tentacles",
    "manual",
];

export const MATCH_TOPICS: { id: MatchTopic; label: string }[] = [
    { id: "route", label: "Route at their stop" },
    { id: "shared-route", label: "Shares a route with a stop" },
    { id: "station-name-length", label: "Stop name length" },
    { id: "nearest-rail-station", label: "Nearest rail station" },
    { id: "county", label: DENVER_DIVISIONS.county },
    { id: "municipality", label: DENVER_DIVISIONS.municipality },
    { id: "nearest-landmark", label: "Nearest place" },
];

export const MEASURE_TOPICS: { id: MeasureTopic; label: string }[] = [
    { id: "nearest-rail-station", label: "Rail station" },
    { id: "nearest-eligible-stop", label: "Stop in the game" },
    { id: "county-border", label: DENVER_BORDERS.county },
    { id: "municipality-border", label: DENVER_BORDERS.municipality },
    { id: "nearest-landmark", label: "Place" },
];

export const CATEGORIES = Object.keys(CATEGORY_LABEL) as LandmarkCategory[];

export function stopPin(stop: BoardStop): Pin {
    return { lat: stop.lat, lng: stop.lng, label: stop.name, stopId: stop.id };
}

export function needsStop(draft: Pick<Draft, "kind" | "match">): boolean {
    return (
        draft.kind === "matching" &&
        (draft.match === "shared-route" ||
            draft.match === "station-name-length")
    );
}

const END_MIN_MILES = 0.5;

export function startPins(board: Board): { start: Pin; end: Pin } {
    const [west, east, south, north] = board.setup.boundary.reduce(
        ([w, e, s, n], [lng, lat]) => [
            Math.min(w, lng),
            Math.max(e, lng),
            Math.min(s, lat),
            Math.max(n, lat),
        ],
        [Infinity, -Infinity, Infinity, -Infinity],
    );
    const middle = { lat: (south + north) / 2, lng: (west + east) / 2 };
    const start =
        board.stops.find(
            (stop) => stop.mode === "rail" && stop.name === "Union Station",
        ) ??
        nearestStop(
            board.stops.filter((stop) => stop.mode === "rail"),
            middle,
        ) ??
        board.stops[0];
    const ranked = stopsByDistance(board.stops, start, board.stops.length);
    const end =
        ranked.find(({ miles }) => miles >= END_MIN_MILES)?.stop ??
        ranked.at(-1)?.stop ??
        start;
    return { start: stopPin(start), end: stopPin(end) };
}

export function initialDraft(board: Board): Draft {
    const { start, end } = startPins(board);
    return {
        kind: "radius",
        point: start,
        end,
        miles: "1",
        match: "route",
        measure: "nearest-rail-station",
        category: "museum",
        routeId: start.stopId
            ? (board.stops.find((stop) => stop.id === start.stopId)
                  ?.routeIds[0] ?? "")
            : "",
        source: "nearby",
        custom: [],
        text: "",
        requestPhoto: false,
        target: "point",
        nextPlace: 1,
    };
}

export type DraftAction =
    | { type: "kind"; kind: QuestionKind }
    | { type: "pin"; pin: Pin }
    | { type: "target"; target: Target }
    | { type: "miles"; value: string }
    | { type: "match"; topic: MatchTopic; stop?: Pin }
    | { type: "measure"; topic: MeasureTopic }
    | { type: "category"; category: LandmarkCategory }
    | { type: "route"; routeId: string }
    | { type: "source"; source: Draft["source"] }
    | { type: "rename"; id: number; name: string }
    | { type: "remove"; id: number }
    | { type: "text"; text: string }
    | { type: "requestPhoto"; on: boolean }
    | { type: "swap" };

function placePin(draft: Draft, pin: Pin): Draft {
    if (draft.target === "end") return { ...draft, end: pin, target: "point" };
    if (draft.target === "choice") {
        if (draft.custom.length >= MAX_TENTACLE_CHOICES) {
            return { ...draft, target: "point" };
        }
        const name = pin.stopId ? pin.label : `Place ${draft.nextPlace}`;
        return {
            ...draft,
            custom: [
                ...draft.custom,
                {
                    id: draft.nextPlace,
                    name: name.slice(0, 80),
                    lat: pin.lat,
                    lng: pin.lng,
                },
            ],
            nextPlace: draft.nextPlace + 1,
            target: "point",
        };
    }
    return { ...draft, point: pin };
}

export function reduceDraft(draft: Draft, action: DraftAction): Draft {
    const next = editDraft(draft, action);
    if (!draft.catalogId) return next;
    if (
        action.type === "pin" ||
        action.type === "target" ||
        action.type === "swap" ||
        action.type === "text" ||
        (action.type === "miles" && draft.catalogId === "radar-choose")
    )
        return next;
    return { ...next, catalogId: undefined, rule: undefined };
}

function editDraft(draft: Draft, action: DraftAction): Draft {
    switch (action.type) {
        case "kind":
            return {
                ...draft,
                kind: action.kind,
                target: "point",
                rule: undefined,
            };
        case "pin":
            return placePin(draft, action.pin);
        case "target":
            return { ...draft, target: action.target };
        case "miles":
            return { ...draft, miles: action.value };
        case "match":
            return {
                ...draft,
                match: action.topic,
                point: action.stop ?? draft.point,
            };
        case "measure":
            return { ...draft, measure: action.topic };
        case "category":
            return { ...draft, category: action.category };
        case "route":
            return { ...draft, routeId: action.routeId };
        case "source":
            return {
                ...draft,
                source: action.source,
                target: action.source === "custom" ? draft.target : "point",
            };
        case "rename":
            return {
                ...draft,
                custom: draft.custom.map((place) =>
                    place.id === action.id
                        ? { ...place, name: action.name }
                        : place,
                ),
            };
        case "remove":
            return {
                ...draft,
                custom: draft.custom.filter((place) => place.id !== action.id),
            };
        case "text":
            return { ...draft, text: action.text };
        case "requestPhoto":
            return { ...draft, requestPhoto: action.on };
        case "swap":
            return { ...draft, point: draft.end, end: draft.point };
    }
}

export function fillDraft(
    draft: Draft,
    fill: DraftFill,
    catalogId?: string,
): Draft {
    const base = {
        ...draft,
        catalogId,
        target: "point" as const,
        rule: undefined,
    };
    switch (fill.kind) {
        case "thermometer":
            return { ...base, kind: fill.kind, rule: fill };
        case "manual":
        case "tentacles":
            return { ...base, ...fill, rule: { kind: fill.kind } };
        default:
            return { ...base, ...fill };
    }
}

export interface DraftEnv {
    nearby(
        category: LandmarkCategory,
        center: Pin,
        miles: number,
    ): NamedPoint[];
    railNear(point: Pin): BoardStop | undefined;
    atlas: Atlas;
}

export type Parsed =
    | { ok: true; question: Question }
    | { ok: false; problem: string };

export function parseMiles(text: string): number | null {
    const value = text.trim();
    if (!/^(\d+\.?\d*|\.\d+)$/.test(value)) return null;
    const miles = Number(value);
    return miles > 0 && miles <= MAX_QUESTION_MILES ? miles : null;
}

const coordinate = ({ lat, lng }: Pin) => ({ lat, lng });

function milesProblem(text: string): string {
    return text.trim()
        ? `Use a distance above 0 and up to ${MAX_QUESTION_MILES} miles.`
        : "Enter a distance in miles.";
}

function tentacleChoices(
    draft: Draft,
    miles: number,
    env: DraftEnv,
): NamedPoint[] | string {
    if (draft.source === "nearby") {
        const found = env.nearby(draft.category, draft.point, miles);
        if (
            draft.rule?.kind === "tentacles" &&
            found.length > MAX_TENTACLE_CHOICES
        ) {
            return `Found ${found.length} ${CATEGORY_LABEL[draft.category].many}. The map can list only ${MAX_TENTACLE_CHOICES}. Move the center or ask manually.`;
        }
        return found.length > 0
            ? found.slice(0, MAX_TENTACLE_CHOICES)
            : `No ${CATEGORY_LABEL[draft.category].many} within ${formatMiles(miles)} here. Try a longer distance or name your own places.`;
    }
    if (draft.custom.length === 0) {
        return "Add at least one place: tap Add place, then the map.";
    }
    const names = draft.custom.map((place) => place.name.trim());
    if (names.some((name) => !name)) return "Name every place.";
    if (new Set(names).size !== names.length) {
        return "Give each place a different name.";
    }
    return draft.custom.map((place, i) => ({
        name: names[i],
        lat: place.lat,
        lng: place.lng,
    }));
}

function matchingQuestion(
    draft: Draft,
    at: Coordinate,
    env: DraftEnv,
): Question | string {
    switch (draft.match) {
        case "route": {
            const route = env.atlas.routeById.get(draft.routeId);
            if (!route) return "Choose a route.";
            return {
                kind: "matching",
                at,
                subject: { type: "route", routeId: route.id },
            };
        }
        case "shared-route":
        case "station-name-length":
            if (!draft.point.stopId) {
                return "Pick a stop on the map or in the list.";
            }
            return {
                kind: "matching",
                at,
                subject: {
                    type: draft.match,
                    referenceStopId: draft.point.stopId,
                },
            };
        case "nearest-rail-station": {
            const rail = env.railNear(draft.point);
            return {
                kind: "matching",
                at,
                subject: {
                    type: "nearest-rail-station",
                    ...(rail && {
                        reference: {
                            lat: rail.lat,
                            lng: rail.lng,
                            name: rail.name.slice(0, 80),
                        },
                    }),
                },
            };
        }
        case "county":
        case "municipality":
            return {
                kind: "matching",
                at,
                subject: { type: draft.match },
            };
        case "nearest-landmark":
            return {
                kind: "matching",
                at,
                subject: {
                    type: "nearest-landmark",
                    category: draft.category,
                },
            };
    }
}

function build(draft: Draft, env: DraftEnv): Question | string {
    const at = coordinate(draft.point);
    switch (draft.kind) {
        case "radius": {
            const miles = parseMiles(draft.miles);
            if (miles === null) return milesProblem(draft.miles);
            return { kind: "radius", center: at, miles };
        }
        case "thermometer":
            if (
                draft.rule?.kind === "thermometer" &&
                distanceMiles(draft.point, draft.end) < draft.rule.minMiles
            ) {
                return `Move the end pin at least ${formatMiles(draft.rule.minMiles)} from the start.`;
            }
            if (
                draft.point.lat === draft.end.lat &&
                draft.point.lng === draft.end.lng
            ) {
                return "Move the end point away from the start.";
            }
            return {
                kind: "thermometer",
                from: at,
                to: coordinate(draft.end),
            };
        case "matching":
            return matchingQuestion(draft, at, env);
        case "measuring":
            return {
                kind: "measuring",
                at,
                subject:
                    draft.measure === "nearest-landmark"
                        ? { type: "nearest-landmark", category: draft.category }
                        : { type: draft.measure },
            };
        case "tentacles": {
            const miles = parseMiles(draft.miles);
            if (miles === null) return milesProblem(draft.miles);
            const choices = tentacleChoices(draft, miles, env);
            if (typeof choices === "string") return choices;
            return { kind: "tentacles", center: at, miles, choices };
        }
        case "manual": {
            const text = draft.text.trim();
            if (!text) return "Write your question.";
            if (draft.rule?.kind === "manual" && text.includes("___"))
                return "Fill in each blank (___) before sending.";
            return {
                kind: "manual",
                text,
                ...(draft.requestPhoto && { requestPhoto: true }),
            };
        }
    }
}

export function toQuestion(draft: Draft, env: DraftEnv): Parsed {
    const built = build(draft, env);
    if (typeof built === "string") return { ok: false, problem: built };
    const parsed = questionSchema.safeParse(
        draft.catalogId ? { ...built, catalogId: draft.catalogId } : built,
    );
    return parsed.success
        ? { ok: true, question: parsed.data }
        : { ok: false, problem: "Finish the question first." };
}

function pinAt(point: { lat: number; lng: number }, atlas: Atlas): Pin {
    return { lat: point.lat, lng: point.lng, label: atlas.name(point) };
}

export function fromQuestion(
    question: Question,
    base: Draft,
    atlas: Atlas,
): Draft {
    const entry = entries.get(question.catalogId ?? "");
    const fill =
        entry && entry.from !== "large" && entry.action.type === "map"
            ? entry.action.fill
            : undefined;
    const draft: Draft = {
        ...base,
        catalogId: question.catalogId,
        kind: question.kind,
        target: "point" as const,
        rule: fill?.kind === "thermometer" ? fill : undefined,
    };
    switch (question.kind) {
        case "radius":
            return {
                ...draft,
                point: pinAt(question.center, atlas),
                miles: String(question.miles),
            };
        case "thermometer":
            return {
                ...draft,
                point: pinAt(question.from, atlas),
                end: pinAt(question.to, atlas),
            };
        case "matching": {
            const { subject } = question;
            const point = pinAt(question.at, atlas);
            switch (subject.type) {
                case "route":
                    return {
                        ...draft,
                        point,
                        match: "route",
                        routeId: subject.routeId,
                    };
                case "shared-route":
                case "station-name-length": {
                    const stop = atlas.stopById.get(subject.referenceStopId);
                    return {
                        ...draft,
                        match: subject.type,
                        point: stop ? stopPin(stop) : point,
                    };
                }
                case "nearest-landmark":
                    return {
                        ...draft,
                        point,
                        match: subject.type,
                        category: subject.category,
                    };
                default:
                    return { ...draft, point, match: subject.type };
            }
        }
        case "measuring": {
            const { subject } = question;
            return {
                ...draft,
                point: pinAt(question.at, atlas),
                measure: subject.type,
                ...(subject.type === "nearest-landmark" && {
                    category: subject.category,
                }),
            };
        }
        case "tentacles":
            return {
                ...draft,
                point: pinAt(question.center, atlas),
                miles: String(question.miles),
                source: "custom",
                custom: question.choices.map((choice, i) => ({
                    id: base.nextPlace + i,
                    ...choice,
                })),
                nextPlace: base.nextPlace + question.choices.length,
            };
        case "manual":
            return {
                ...draft,
                text: question.text,
                requestPhoto: question.requestPhoto ?? false,
            };
    }
}

export interface Trial {
    id: number;
    question: Question;
    outcome: Outcome;
    on: boolean;
}

export interface Plan {
    draft: Draft;
    outcome: Outcome | null;
    trials: Trial[];
    confirmedOnly: boolean;
    nextTrial: number;
}

export type PlanAction =
    | { type: "edit"; action: DraftAction }
    | { type: "fill"; fill: DraftFill; catalogId?: string }
    | { type: "outcome"; outcome: Outcome | null }
    | { type: "save"; question: Question; outcome: Outcome }
    | { type: "toggle"; id: number }
    | { type: "discard"; id: number }
    | { type: "reopen"; id: number; atlas: Atlas }
    | { type: "fresh"; board: Board }
    | { type: "confirmedOnly"; on: boolean }
    | { type: "sent"; question: Question }
    | { type: "moved" };

export function initialPlan(board: Board): Plan {
    return {
        draft: initialDraft(board),
        outcome: null,
        trials: [],
        confirmedOnly: false,
        nextTrial: 1,
    };
}

export function sameQuestion(a: Question, b: Question): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

export function reducePlan(plan: Plan, action: PlanAction): Plan {
    switch (action.type) {
        case "edit":
            return {
                ...plan,
                draft: reduceDraft(plan.draft, action.action),
                confirmedOnly: false,
            };
        case "fill":
            return {
                ...plan,
                draft: fillDraft(plan.draft, action.fill, action.catalogId),
                outcome: null,
                confirmedOnly: false,
            };
        case "outcome":
            return { ...plan, outcome: action.outcome, confirmedOnly: false };
        case "save":
            return {
                ...plan,
                outcome: null,
                trials: [
                    ...plan.trials,
                    {
                        id: plan.nextTrial,
                        question: action.question,
                        outcome: action.outcome,
                        on: true,
                    },
                ],
                nextTrial: plan.nextTrial + 1,
                confirmedOnly: false,
            };
        case "toggle":
            return {
                ...plan,
                trials: plan.trials.map((trial) =>
                    trial.id === action.id
                        ? { ...trial, on: !trial.on }
                        : trial,
                ),
                confirmedOnly: false,
            };
        case "discard":
            return {
                ...plan,
                trials: plan.trials.filter((trial) => trial.id !== action.id),
            };
        case "reopen": {
            const trial = plan.trials.find((item) => item.id === action.id);
            if (!trial) return plan;
            return {
                ...plan,
                draft: fromQuestion(trial.question, plan.draft, action.atlas),
                outcome: trial.outcome,
                trials: plan.trials.filter((item) => item.id !== action.id),
                confirmedOnly: false,
            };
        }
        case "fresh": {
            const fresh = initialDraft(action.board);
            return {
                ...plan,
                draft: {
                    ...fresh,
                    kind: plan.draft.kind,
                    point: plan.draft.point,
                    nextPlace: plan.draft.nextPlace,
                },
                outcome: null,
            };
        }
        case "confirmedOnly":
            return { ...plan, confirmedOnly: action.on };
        case "moved":
            return { ...plan, outcome: null, trials: [], confirmedOnly: false };
        case "sent":
            return {
                ...plan,
                trials: plan.trials.filter(
                    (trial) => !sameQuestion(trial.question, action.question),
                ),
            };
    }
}

export function validOutcome(
    question: Question | null,
    outcome: Outcome | null,
): Outcome | null {
    if (!question || outcome === null) return null;
    return outcomesOf(question).includes(outcome) ? outcome : null;
}

export function railNear(stops: readonly BoardStop[]) {
    const rail = stops.filter((stop) => stop.mode === "rail");
    return (point: Pin) => nearestStop(rail, point);
}
