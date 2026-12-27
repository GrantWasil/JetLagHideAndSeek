import {
    type Context,
    context,
    type Geography,
    type Hider,
    judge,
    type Outcome,
} from "./analysis/judges";
import { nearbyPlaces } from "./analysis/places";
import { type Basis, because, unsure } from "./analysis/reasons";
import { type Coordinate, distanceMiles, TIE_MILES } from "./analysis/sphere";
import type { Board, BoardStop } from "./board";
import { loadAreas, loadLandmarks } from "./geography";
import {
    type Answer,
    answerFits,
    type LandmarkCategory,
    outcomesOf,
    type Question,
} from "./protocol";
import { CATALOG_PATH } from "./transit";

export type { Coordinate, Geography };
export { distanceMiles };

export type NamedPoint = Coordinate & { name: string };
/** `zoneMiles` is the zone's radius when the question was asked. */
export type Evidence = {
    question: Question;
    answer: Answer;
    zoneMiles?: number;
};

export interface Suggestion {
    answer: Answer | null;
    reason: string;
}

export interface Analysis extends Pick<Context, "areas" | "borders"> {
    possibleIds(evidence: readonly Evidence[]): ReadonlySet<string>;
    suggest(
        question: Question,
        stationId: string,
        position?: Coordinate & { accuracyMiles: number },
    ): Suggestion;
    places(
        category: LandmarkCategory,
        center: Coordinate,
        miles: number,
    ): NamedPoint[];
    available(question: Question): boolean;
    /** The same board, with this radius for the zone and for evidence that has none. */
    withZone(miles: number): Analysis;
}

export const DATA_SOURCES =
    `Stops and routes: RTD GTFS schedule (${CATALOG_PATH}, https://www.rtd-denver.com/files/gtfs/google_transit_Sep26_Jan27_Merged.zip). ` +
    "Counties and cities: U.S. Census Bureau TIGERweb, public domain (/live/denver-areas.json, https://tigerweb.geo.census.gov/). " +
    "Landmarks: © OpenStreetMap contributors, ODbL 1.0 (/live/denver-landmarks.json, https://www.openstreetmap.org/copyright, https://opendatacommons.org/licenses/odbl/1-0/), not complete or authoritative. " +
    "Answers are worked out on this phone.";

const MEMO_LIMIT = 256;

const maskKey = (question: Question, outcome: Outcome, miles: number) =>
    JSON.stringify([question, outcome, miles]);

function outcomeOf(question: Question, answer: Answer): Outcome | undefined {
    if (!answerFits(question, answer)) return undefined;
    if (answer.type === "code") return answer.code;
    return answer.type === "choice" ? answer.index : undefined;
}

function answerOf(outcome: Outcome): Answer {
    return typeof outcome === "number"
        ? { type: "choice", index: outcome }
        : { type: "code", code: outcome };
}

export function createAnalysis(board: Board, geography?: Geography): Analysis {
    const ctx = context(board, geography);
    const masks = new Map<string, Uint8Array>();

    const zoneAt = (stop: BoardStop, miles: number): Hider => ({
        stop,
        spot: { lat: stop.lat, lng: stop.lng, miles },
    });

    const maskFor = (key: string, question: Question, miles: number) => {
        const cached = masks.get(key);
        if (cached !== undefined) return cached;
        const verdict = judge(question, ctx);
        if (!verdict) return null;
        const choices = outcomesOf(question).map((answer) => ({
            answer,
            mask: new Uint8Array(board.stops.length),
        }));
        board.stops.forEach((stop, i) => {
            const possible = verdict.outcomes(zoneAt(stop, miles));
            for (const { answer, mask } of choices) {
                if (possible.includes(answer)) mask[i] = 1;
            }
        });
        for (const { answer, mask } of choices)
            masks.set(maskKey(question, answer, miles), mask);
        for (const old of masks.keys()) {
            if (masks.size <= MEMO_LIMIT) break;
            masks.delete(old);
        }
        return masks.get(key);
    };

    const analysisAt = (radius: number): Analysis => {
        let last: { key: string; ids: ReadonlySet<string> } | undefined;
        return {
            areas: ctx.areas,
            borders: ctx.borders,
            possibleIds(evidence) {
                const asked = evidence.flatMap((item) => {
                    const { question, answer, zoneMiles = radius } = item;
                    const outcome = outcomeOf(question, answer);
                    return outcome === undefined
                        ? []
                        : [
                              {
                                  key: maskKey(question, outcome, zoneMiles),
                                  question,
                                  zoneMiles,
                              },
                          ];
                });
                const key = asked.map((item) => item.key).join("\n");
                if (last?.key === key) return last.ids;
                const keep = new Uint8Array(board.stops.length).fill(1);
                for (const item of asked) {
                    const mask = maskFor(
                        item.key,
                        item.question,
                        item.zoneMiles,
                    );
                    if (mask)
                        for (let i = 0; i < keep.length; i++)
                            keep[i] &= mask[i];
                }
                const ids = new Set(
                    board.stops
                        .filter((_, i) => keep[i])
                        .map((stop) => stop.id),
                );
                last = { key, ids };
                return ids;
            },

            suggest(question, stationId, position) {
                const stop = ctx.stopById.get(stationId);
                if (!stop) {
                    return {
                        answer: null,
                        reason: "Your stop is not on this board.",
                    };
                }
                if (question.kind === "manual") {
                    return { answer: null, reason: "Write your answer." };
                }
                const verdict = judge(question, ctx);
                if (!verdict) {
                    return {
                        answer: null,
                        reason: "No map data for this question. Choose an answer.",
                    };
                }
                let basis: Basis = "zone";
                let hider = zoneAt(stop, radius);
                if (position && !verdict.usesStop) {
                    const { lat, lng, accuracyMiles } = position;
                    if (
                        !Number.isFinite(lat) ||
                        !Number.isFinite(lng) ||
                        !(accuracyMiles > 0 && accuracyMiles <= radius)
                    ) {
                        return {
                            answer: null,
                            reason: "Your GPS is not precise enough. Choose an answer.",
                        };
                    }
                    if (distanceMiles(position, stop) > radius + TIE_MILES) {
                        return {
                            answer: null,
                            reason: "Your GPS position is outside your zone. Choose an answer.",
                        };
                    }
                    basis = "GPS area";
                    hider = { stop, spot: { lat, lng, miles: accuracyMiles } };
                }
                const outcomes = verdict.outcomes(hider);
                if (outcomes.length !== 1) {
                    return { answer: null, reason: unsure(question, basis) };
                }
                const [outcome] = outcomes;
                const reference =
                    question.kind === "matching" &&
                    "referenceStopId" in question.subject
                        ? ctx.stopById.get(question.subject.referenceStopId)
                        : undefined;
                return {
                    answer: answerOf(outcome),
                    reason: because(question, outcome, basis, stop, reference),
                };
            },

            places(category, center, miles) {
                return nearbyPlaces(ctx.landmarks.get(category), center, miles);
            },

            available(question) {
                return judge(question, ctx) !== undefined;
            },

            withZone: analysisAt,
        };
    };
    return analysisAt(board.setup.radiusMiles);
}

export async function loadAnalysis(board: Board): Promise<Analysis> {
    const [areas, landmarks] = await Promise.all([
        loadAreas(),
        loadLandmarks(),
    ]);
    return createAnalysis(board, { areas, landmarks });
}
