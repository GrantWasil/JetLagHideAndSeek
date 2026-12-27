import type { Analysis } from "@/live/analysis";
import type { Board } from "@/live/board";
import { type LandmarkCategory, MAX_TENTACLE_CHOICES } from "@/live/protocol";
import type { CatalogEntry, DraftFill, MapFill } from "@/live/questionBook";

import { type Draft, type DraftEnv, fillDraft, toQuestion } from "./draft";
import type { DataStatus } from "./hooks";
import { CATEGORY_LABEL } from "./questions";
export { CATALOG, type CatalogEntry, type CatalogGroup } from "../questionBook";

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
    if (action.type !== "map")
        return {
            fill: {
                kind: "manual",
                text: action.text,
                requestPhoto: !!action.photo,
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
        const level =
            fill.measure === "county-border"
                ? "county"
                : fill.measure === "municipality-border"
                  ? "municipality"
                  : undefined;
        if (level && analysis.borders?.(level, draft.point) === null) {
            const line =
                level === "county" ? "county line" : "city or town limit";
            return {
                fill: {
                    kind: "manual",
                    text: `Is there any ${line} in play? If none qualifies, reply with a null answer.`,
                    requestPhoto: false,
                },
                note: `No ${line} mapped inside this game. Confirm on your agreed map.`,
            };
        }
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
