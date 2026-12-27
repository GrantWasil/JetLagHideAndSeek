import type { Analysis } from "@/live/analysis";
import { type Board, ringContains, type Size } from "@/live/board";
import { type LandmarkCategory, MAX_TENTACLE_CHOICES } from "@/live/protocol";

import {
    DENVER_BORDERS,
    DENVER_DIVISIONS,
    type Draft,
    type DraftEnv,
    type DraftFill,
    fillDraft,
    toQuestion,
} from "./draft";
import type { DataStatus } from "./hooks";
import { CATEGORY_LABEL } from "./questions";

type MapFill = Exclude<DraftFill, { kind: "manual" }>;

type CatalogAction =
    | { type: "map"; fill: MapFill }
    | { type: "manual"; text: string; photo?: true }
    | { type: "airport"; text: string }
    | { type: "none"; reason: string };

export type CatalogEntry = {
    id: string;
    label: string;
    note?: string;
} & ({ from: Size; action: CatalogAction } | { from: "large" });

export interface CatalogGroup {
    id:
        | "matching"
        | "measuring"
        | "radar"
        | "thermometer"
        | "tentacles"
        | "photos";
    label: string;
    entries: readonly CatalogEntry[];
}

const LANDMARKS: readonly [LandmarkCategory, string][] = [
    ["peak", "Mountain"],
    ["park", "Park"],
    ["theme_park", "Amusement park"],
    ["zoo", "Zoo"],
    ["golf_course", "Golf course"],
    ["museum", "Museum"],
    ["cinema", "Movie theater"],
    ["hospital", "Hospital"],
    ["library", "Library"],
    ["consulate", "Foreign consulate"],
];

const airport = (id: string, text: string): CatalogEntry => ({
    id,
    label: "Commercial airport",
    from: "small",
    action: { type: "airport", text },
    note: "Only count commercial airports inside the border.",
});

const NO_MAP_DATA = "Check this in your map app.";

const map = (
    id: string,
    label: string,
    fill: MapFill,
    note?: string,
    from: Size = "small",
): CatalogEntry => ({ id, label, from, note, action: { type: "map", fill } });

const manual = (
    id: string,
    label: string,
    text: string,
    note?: string,
): CatalogEntry => ({
    id,
    label,
    from: "small",
    note,
    action: { type: "manual", text },
});

const none = (id: string, label: string, reason: string): CatalogEntry => ({
    id,
    label,
    from: "small",
    action: { type: "none", reason },
});

const largeOnly = (id: string, label: string): CatalogEntry => ({
    id,
    label,
    from: "large",
});

const photo = (
    id: string,
    label: string,
    from: Size,
    text: string,
): CatalogEntry => ({
    id,
    label,
    from,
    action: { type: "manual", text, photo: true },
});

const UNDEFINED_DIVISION =
    "Denver uses only two divisions, county and municipality.";

const matching: CatalogEntry[] = [
    manual(
        "match-transit-line",
        "Transit line",
        "We're riding the ___ toward ___. Does this service stop at your station?",
        "Ask while you're aboard and moving.",
    ),
    manual(
        "match-name-length",
        "Station name length",
        "Does your station's name have the same number of characters as ours, ___? Count spaces and punctuation, as your map app writes it.",
        "Your map app's name can differ from RTD's.",
    ),
    manual(
        "match-street",
        "Street or path",
        "Is the street or path nearest you the same as ours, ___? Where the name changes, a new street starts.",
        NO_MAP_DATA,
    ),
    map("match-admin-1", DENVER_DIVISIONS.county, {
        kind: "matching",
        match: "county",
    }),
    map(
        "match-admin-2",
        DENVER_DIVISIONS.municipality,
        { kind: "matching", match: "municipality" },
        "Cities and towns count separately. Unincorporated areas are grouped by county.",
    ),
    ...LANDMARKS.map(([category, label]) =>
        map(`match-${category}`, label, {
            kind: "matching",
            match: "nearest-landmark",
            category,
        }),
    ),
    manual(
        "match-aquarium",
        "Aquarium",
        "Is your nearest aquarium the same as ours, ___?",
        NO_MAP_DATA,
    ),
    airport(
        "match-airport",
        "Is your nearest commercial airport the same as ours, ___?",
    ),
    none("match-admin-3", "3rd division", UNDEFINED_DIVISION),
    none("match-admin-4", "4th division", UNDEFINED_DIVISION),
    none(
        "match-landmass",
        "Landmass",
        "The Denver area is all one landmass, so the answer is always yes.",
    ),
];

const measuring: CatalogEntry[] = [
    map(
        "measure-rail",
        "Rail station",
        { kind: "measuring", measure: "nearest-rail-station" },
        "The map counts only rail stations in this game.",
    ),
    map(
        "measure-admin-1",
        DENVER_BORDERS.county,
        { kind: "measuring", measure: "county-border" },
        "Each team uses its nearest county line inside the game.",
    ),
    map(
        "measure-admin-2",
        DENVER_BORDERS.municipality,
        { kind: "measuring", measure: "municipality-border" },
        "Use your nearest city or town limit inside the game, even from unincorporated land.",
    ),
    manual(
        "measure-elevation",
        "Sea level",
        "Is your elevation closer to sea level than ours? We're at ___ ft.",
        "Read it from your phone's compass or map app.",
    ),
    manual(
        "measure-water",
        "Body of water",
        "Are you closer to a named body of water than we are? We're ___ mi from ___. Pools don't count.",
        NO_MAP_DATA,
    ),
    ...LANDMARKS.map(([category, label]) =>
        map(`measure-${category}`, label, {
            kind: "measuring",
            measure: "nearest-landmark",
            category,
        }),
    ),
    manual(
        "measure-aquarium",
        "Aquarium",
        "Are you closer to an aquarium than we are? We're ___ mi from ___.",
        NO_MAP_DATA,
    ),
    airport(
        "measure-airport",
        "Are you closer to a commercial airport than we are? We're ___ mi from ___.",
    ),
    none(
        "measure-high-speed",
        "High-speed train line",
        "Denver has no high-speed line, so there is nothing to measure.",
    ),
    none(
        "measure-international",
        "International border",
        "No Denver game reaches one, so there is nothing to measure.",
    ),
    none(
        "measure-coast",
        "Coastline",
        "Denver is far inland, so there is nothing to measure.",
    ),
];

const radar: CatalogEntry[] = [
    ...["0.25", "0.5", "1", "3", "5", "10", "25", "50"].map((miles) =>
        map(`radar-${miles}`, `${miles} mi`, { kind: "radius", miles }),
    ),
    manual(
        "radar-100",
        "100 mi",
        "Are you within 100 mi of us? We're at ___.",
        "The map stops at 50 mi.",
    ),
    map(
        "radar-choose",
        "Choose a distance",
        { kind: "radius", miles: "" },
        "Up to 50 mi on the map.",
    ),
];

const thermometer: CatalogEntry[] = [
    ...[0.5, 3, 10].map((minMiles) =>
        map(
            `thermometer-${minMiles}`,
            `${minMiles} mi`,
            { kind: "thermometer", minMiles },
            `End at least ${minMiles} mi from your start, in a straight line.`,
            minMiles === 10 ? "medium" : "small",
        ),
    ),
    largeOnly("thermometer-50", "50 mi"),
];

const nearby = (category: LandmarkCategory, label: string) =>
    map(
        `tentacles-${category}`,
        label,
        { kind: "tentacles", category, miles: "1", source: "nearby" },
        "Within 1 mi of your pin.",
        "medium",
    );

const tentacles: CatalogEntry[] = [
    nearby("museum", "Museums"),
    nearby("library", "Libraries"),
    nearby("cinema", "Movie theaters"),
    nearby("hospital", "Hospitals"),
    largeOnly("tentacles-theme_park", "Amusement parks within 15 mi"),
    largeOnly("tentacles-zoo", "Zoos within 15 mi"),
    largeOnly("tentacles-aquarium", "Aquariums within 15 mi"),
    largeOnly("tentacles-metro", "Metro lines within 15 mi"),
];

const photos: CatalogEntry[] = [
    photo(
        "photo-tree",
        "Tree",
        "small",
        "Send a photo of a tree. Fit the whole tree in the frame.",
    ),
    photo(
        "photo-sky",
        "Sky",
        "small",
        "Send a photo of the sky. Lay your phone on the ground and shoot straight up without zoom.",
    ),
    photo(
        "photo-you",
        "You",
        "small",
        "Send a selfie. Hold your phone upright at arm's length and don't zoom.",
    ),
    photo(
        "photo-widest-street",
        "Widest street",
        "small",
        "Send a photo of the widest street in your zone. Show both sides of it.",
    ),
    photo(
        "photo-tallest-structure",
        "Tallest structure in sight",
        "small",
        "Send a photo of the structure that looks tallest from where you are. Show both sides, with its top in the upper third.",
    ),
    photo(
        "photo-station-building",
        "Building seen from the station",
        "small",
        "Send a photo of any building you can see from just outside your station. Show the roof and both sides, with its top in the upper third.",
    ),
    photo(
        "photo-station-tallest",
        "Tallest building seen from the station",
        "medium",
        "Send a photo of the tallest-looking building from outside your station, excluding the station itself. Show the roof and both sides, with its top in the upper third.",
    ),
    photo(
        "photo-trace-street",
        "Trace of the nearest street or path",
        "medium",
        "Trace the street or path nearest you from one intersection to the next, as your map app draws it. Send a picture of the trace alone.",
    ),
    photo(
        "photo-two-buildings",
        "Two buildings",
        "medium",
        "Send a photo of two buildings. Show the ground floor and up to four stories.",
    ),
    photo(
        "photo-restaurant",
        "Restaurant interior",
        "medium",
        "Send a photo of the inside of a restaurant, taken through its window from outside without zoom.",
    ),
    photo(
        "photo-platform",
        "Train platform",
        "medium",
        "Send a close-up of a train platform with three details we could use to identify the spot.",
    ),
    photo(
        "photo-park",
        "Park",
        "medium",
        "Send a photo of a park. Hold your phone upright, don't zoom, and stand at least 5 ft from anything in the way.",
    ),
    photo(
        "photo-grocery",
        "Grocery store aisle",
        "medium",
        "Send a photo looking straight down a grocery store aisle from its end, without zoom.",
    ),
    photo(
        "photo-worship",
        "Place of worship",
        "medium",
        "Send a close-up of a place of worship with three details we could use to identify the spot.",
    ),
    largeOnly("photo-streets", "Half a mile of streets, traced"),
    largeOnly("photo-mountain", "Tallest mountain seen from the station"),
    largeOnly("photo-water", "Biggest body of water in the zone"),
    largeOnly("photo-five-buildings", "Five buildings"),
];

export const CATALOG: readonly CatalogGroup[] = [
    { id: "matching", label: "Matching", entries: matching },
    { id: "measuring", label: "Measuring", entries: measuring },
    { id: "radar", label: "Radar", entries: radar },
    { id: "thermometer", label: "Thermometer", entries: thermometer },
    { id: "tentacles", label: "Tentacles", entries: tentacles },
    { id: "photos", label: "Photos", entries: photos },
];

export function manualTentacle(
    category: LandmarkCategory,
    miles: string,
): DraftFill {
    return {
        kind: "manual",
        text: `Which ${CATEGORY_LABEL[category].one} within ${miles} mi of us is closest to you? We're at ___. If you're more than ${miles} mi from us, say so.`,
        requestPhoto: false,
    };
}

export interface CatalogContext {
    board: Board;
    draft: Draft;
    env: DraftEnv;
    analysis: Analysis;
    placesStatus: DataStatus;
}

export const PLACE_DATA_GAP: Record<Exclude<DataStatus, "ready">, string> = {
    loading: "Place data is still loading.",
    failed: "Place data didn't load.",
};

function manualMeasure(fill: Extract<MapFill, { kind: "measuring" }>): string {
    const nearest = (thing: string) =>
        `Are you closer to your nearest ${thing} than we are to ours? Our distance is ___ mi.`;
    switch (fill.measure) {
        case "nearest-rail-station":
            return nearest("rail station");
        case "nearest-landmark":
            return nearest(CATEGORY_LABEL[fill.category].one);
        case "county-border":
            return "Are you closer to a county border than we are? We're ___ mi from the nearest one inside the game.";
        case "municipality-border":
            return "Are you closer to a city or town limit than we are? We're ___ mi from the nearest one inside the game.";
    }
}

type Prepared = { fill: DraftFill; note?: string } | { reason: string };

const DEN: [number, number] = [-104.6737, 39.8561];

export function prepare(
    entry: CatalogEntry,
    { board, draft, env, analysis, placesStatus }: CatalogContext,
): Prepared {
    if (entry.from === "large")
        return {
            reason: "Large games only. Denver supports Small and Medium.",
        };
    const { action, from, note } = entry;
    if (from === "medium" && board.setup.size === "small")
        return { reason: "Medium and Large games only." };
    if (action.type === "none") return { reason: action.reason };
    if (action.type === "airport" && !ringContains(board.setup.boundary, DEN))
        return {
            reason: "Denver International Airport is outside this game's border.",
        };
    if (action.type !== "map")
        return {
            fill: {
                kind: "manual",
                text: action.text,
                requestPhoto: action.type === "manual" && !!action.photo,
            },
            note,
        };
    const { fill } = action;
    if (fill.kind === "radius" || fill.kind === "thermometer")
        return { fill, note };
    const missing =
        placesStatus === "ready" ? undefined : PLACE_DATA_GAP[placesStatus];
    if (fill.kind === "tentacles") {
        const count = env.nearby(
            fill.category,
            draft.point,
            Number(fill.miles),
        ).length;
        if (missing || count === 0 || count > MAX_TENTACLE_CHOICES) {
            return {
                fill: manualTentacle(fill.category, fill.miles),
                note:
                    missing ??
                    (count === 0
                        ? "No places mapped in range of this pin."
                        : `${count} places found. The map can list only ${MAX_TENTACLE_CHOICES}.`),
            };
        }
        return { fill, note };
    }
    const parsed = toQuestion(fillDraft(draft, fill), env);
    if (parsed.ok && analysis.available(parsed.question)) return { fill, note };
    const rail =
        fill.kind === "measuring" && fill.measure === "nearest-rail-station";
    let text: string;
    if (fill.kind === "measuring") {
        text = manualMeasure(fill);
    } else if (fill.match === "nearest-landmark") {
        text = `Is your nearest ${CATEGORY_LABEL[fill.category].one} the same as ours, ___?`;
    } else {
        const division =
            fill.match === "county" ? "county" : "city or unincorporated area";
        text = `Are you in the same ${division} as us? We're in ___.`;
    }
    return {
        fill: { kind: "manual", text, requestPhoto: false },
        note: rail
            ? "No rail stations on this board."
            : (missing ?? "No map comparison for this pin."),
    };
}
