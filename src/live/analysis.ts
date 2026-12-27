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
import type { Board } from "./board";
import { loadAreas, loadLandmarks } from "./geography";
import {
    type Answer,
    answerFits,
    type LandmarkCategory,
    type Question,
} from "./protocol";
import { CATALOG_PATH } from "./transit";

export type { Coordinate, Geography };
export { distanceMiles };

export type NamedPoint = Coordinate & { name: string };
export type Evidence = { question: Question; answer: Answer };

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
}

export const DATA_SOURCES =
    `Stops and routes: RTD GTFS schedule (${CATALOG_PATH}, https://www.rtd-denver.com/files/gtfs/google_transit_Sep26_Jan27_Merged.zip). ` +
    "Counties and cities: U.S. Census Bureau TIGERweb, public domain (/live/denver-areas.json, https://tigerweb.geo.census.gov/). " +
    "Landmarks: © OpenStreetMap contributors, ODbL 1.0 (/live/denver-landmarks.json, https://www.openstreetmap.org/copyright, https://opendatacommons.org/licenses/odbl/1-0/), not complete or authoritative. " +
    "Answers are worked out on this phone.";

const MEMO_LIMIT = 256;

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
    const radius = board.setup.radiusMiles;
    const zones: Hider[] = board.stops.map((stop) => ({
        stop,
        spot: { lat: stop.lat, lng: stop.lng, miles: radius },
    }));
    const masks = new Map<string, Uint8Array | null>();
    let last: { key: string; ids: ReadonlySet<string> } | undefined;

    const maskFor = (key: string, question: Question, outcome: Outcome) => {
        const cached = masks.get(key);
        if (cached !== undefined) return cached;
        const verdict = judge(question, ctx);
        const mask = verdict
            ? Uint8Array.from(zones, (zone) =>
                  verdict.outcomes(zone).includes(outcome) ? 1 : 0,
              )
            : null;
        for (const old of masks.keys()) {
            if (masks.size < MEMO_LIMIT) break;
            masks.delete(old);
        }
        masks.set(key, mask);
        return mask;
    };

    return {
        areas: ctx.areas,
        borders: ctx.borders,
        possibleIds(evidence) {
            const asked = evidence.flatMap(({ question, answer }) => {
                const outcome = outcomeOf(question, answer);
                return outcome === undefined
                    ? []
                    : [
                          {
                              key: JSON.stringify([question, outcome]),
                              question,
                              outcome,
                          },
                      ];
            });
            const key = asked.map((item) => item.key).join("\n");
            if (last?.key === key) return last.ids;
            const keep = new Uint8Array(zones.length).fill(1);
            for (const item of asked) {
                const mask = maskFor(item.key, item.question, item.outcome);
                if (mask)
                    for (let i = 0; i < keep.length; i++) keep[i] &= mask[i];
            }
            const ids = new Set(
                zones.filter((_, i) => keep[i]).map(({ stop }) => stop.id),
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
            let hider: Hider = {
                stop,
                spot: { lat: stop.lat, lng: stop.lng, miles: radius },
            };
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
    };
}

export async function loadAnalysis(board: Board): Promise<Analysis> {
    const [areas, landmarks] = await Promise.all([
        loadAreas(),
        loadLandmarks(),
    ]);
    return createAnalysis(board, { areas, landmarks });
}
