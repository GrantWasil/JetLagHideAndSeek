import type { Rejection } from "@/live/round";

type Entry = { status: number; error: string };

const REJECTIONS = {
    "stale-revision": {
        status: 409,
        error: "The game changed. Check the latest state and try again.",
    },
    "wrong-role": {
        status: 409,
        error: "Your team cannot do that in its current role.",
    },
    "wrong-phase": {
        status: 409,
        error: "That is not possible in the current phase.",
    },
    "ineligible-stop": {
        status: 409,
        error: "That stop is not on this game's board.",
    },
    "already-locked": {
        status: 409,
        error: "Your team already locked a stop this round.",
    },
    "move-time": {
        status: 409,
        error: "Wait for the Move countdown to finish before locking your new stop.",
    },
    "same-stop": {
        status: 409,
        error: "Choose a different stop from the one you left.",
    },
    moving: {
        status: 409,
        error: "The hiders are moving. Wait until they lock a new stop.",
    },
    "zone-size": {
        status: 409,
        error: "Choose a different radius, no larger than this game's zones.",
    },
    "zone-limit": {
        status: 409,
        error: "This round has reached the limit for that type of zone change.",
    },
    "question-pending": {
        status: 409,
        error: "Wait for the current question to be answered.",
    },
    "replacement-pending": {
        status: 409,
        error: "Wait for the seekers to ask the replacement question and answer it before you move.",
    },
    "unavailable-question": {
        status: 409,
        error: "That question is unavailable. Check the catalog for a required replacement or a removed question.",
    },
    "question-limit": {
        status: 409,
        error: "This round has reached its question limit.",
    },
    "not-pending-question": {
        status: 409,
        error: "That question is not waiting for an answer.",
    },
    "incompatible-answer": {
        status: 409,
        error: "That answer does not fit the question.",
    },
    "card-expired": {
        status: 409,
        error: "The card window has closed. Send an answer instead. Late replies earn no draw.",
    },
    paused: {
        status: 409,
        error: "The round is paused. Resume it first.",
    },
    "not-paused": {
        status: 409,
        error: "The round is not paused.",
    },
    "score-limit": {
        status: 409,
        error: "This round has reached its limit for pauses or score changes.",
    },
    "unknown-round": {
        status: 409,
        error: "That round is not in this game.",
    },
    "unknown-adjustment": {
        status: 409,
        error: "That score change is no longer active.",
    },
    "no-plan": {
        status: 409,
        error: "This game does not have planned dates.",
    },
    "stale-plan": {
        status: 409,
        error: "The planned dates changed. Check the latest dates and try again.",
    },
    "stale-schedule": {
        status: 409,
        error: "The transit schedule changed. Reload and review that date again.",
    },
    "unknown-day": {
        status: 409,
        error: "That date is not planned in this game.",
    },
    "date-taken": {
        status: 409,
        error: "That date is already planned.",
    },
    "plan-full": {
        status: 409,
        error: "A game can have at most 21 planned dates.",
    },
    "last-day": {
        status: 409,
        error: "Keep at least one planned date.",
    },
    "unchecked-day": {
        status: 409,
        error: "Review the stops for that date, then save it again.",
    },
} satisfies Record<Rejection, Entry>;

export const FAILURES = {
    ...REJECTIONS,
    "not-found": { status: 404, error: "Not found." },
    "method-not-allowed": { status: 405, error: "Method not allowed." },
    "unexpected-query": {
        status: 400,
        error: "This request does not take query parameters.",
    },
    "invalid-poll": {
        status: 400,
        error: "Poll with both since and phase.",
    },
    "cross-site": {
        status: 403,
        error: "Cross-site requests are not allowed.",
    },
    "not-json": { status: 400, error: "Send a JSON body." },
    "too-large": { status: 413, error: "The request is too large." },
    "invalid-request": { status: 400, error: "The request is not valid." },
    unauthorized: { status: 401, error: "Open the game with a team invite." },
    forbidden: {
        status: 403,
        error: "This invite does not belong to this game.",
    },
    "photo-too-large": {
        status: 413,
        error: "The photo is larger than 480 KB.",
    },
    "not-jpeg": { status: 400, error: "The photo must be a JPEG." },
    "photo-metadata": {
        status: 400,
        error: "Remove photo metadata such as location before sending.",
    },
    "photo-too-wide": {
        status: 400,
        error: "Photos can be at most 1280 pixels on the longest side.",
    },
    "unsupported-push": {
        status: 400,
        error: "This browser's notification service is not supported.",
    },
    "game-not-found": { status: 404, error: "This game does not exist." },
    "game-expired": { status: 410, error: "This game has expired." },
    "game-exists": {
        status: 409,
        error: "A different game already uses this id.",
    },
    "stale-feed": {
        status: 409,
        error: "The transit schedule changed. Reload and set up the game again.",
    },
    "date-outside-feed": {
        status: 400,
        error: "Choose a date the transit schedule covers.",
    },
    "unknown-transit": {
        status: 400,
        error: "The setup names a line or stop the schedule does not have.",
    },
    "empty-game": {
        status: 400,
        error: "No stops are eligible. Widen the border or add lines.",
    },
    "changed-day": {
        status: 409,
        error: "The RTD schedule changed. In Game, tap the pencil next to this date under Play days. Review and save the stops, then start again.",
    },
    "schedule-unavailable": {
        status: 503,
        error: "The transit schedule is unavailable. Try again later.",
    },
    "command-id-reused": {
        status: 409,
        error: "That action id was already used for a different action.",
    },
    "server-error": { status: 500, error: "Something went wrong. Try again." },
} satisfies Record<string, Entry>;

export type Failure = keyof typeof FAILURES;

export type Outcome<T> =
    | { ok: true; value: T }
    | { ok: false; failure: Failure };

export const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
export const fail = <T>(failure: Failure): Outcome<T> => ({
    ok: false,
    failure,
});
