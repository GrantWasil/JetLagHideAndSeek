import { z } from "zod";

import type { Board, Size } from "./board";
import { publicNameSchema } from "./directory";
import { canAsk, replacements, requiredReplacement } from "./inquiry";
import {
    byDate,
    dayRef,
    type GamePlan,
    gamePlanSchema,
    matchesDay,
    MAX_PLAY_DAYS,
} from "./plan";
import {
    type Adjustment,
    answerFits,
    type Command,
    exchangeRecordSchema,
    type FinishedRound,
    finishedRoundSchema,
    lockRecordSchema,
    MAX_QUESTIONS_PER_ROUND,
    MAX_SCORE_ENTRIES,
    MAX_ZONE_CHANGES,
    type MoveRecord,
    openMove,
    type Pause,
    type Phase,
    type Role,
    scoreShape,
    stationIdSchema,
    type TeamId,
    teamIdSchema,
    type TeamView,
    timestampSchema,
    usesResponseCard,
    zoneShape,
    type ZoneSize,
} from "./protocol";
import { isLate, isPaused, stoppages } from "./scoring";

const exchanges = z.array(exchangeRecordSchema).max(MAX_QUESTIONS_PER_ROUND);

const zoneHistory = {
    /** Kept from the first move on, because each new lock has a later time. */
    seekingStartedAt: timestampSchema.optional(),
    ...zoneShape,
};

const roundSchema = z.discriminatedUnion("stage", [
    z.object({ stage: z.literal("lobby") }).strict(),
    z
        .object({
            stage: z.literal("active"),
            startedAt: timestampSchema,
            deadline: timestampSchema,
            lock: lockRecordSchema.optional(),
            /** The stop the hiders are leaving. Only set during a move. */
            leftStationId: stationIdSchema.optional(),
            moveReminderSent: z.literal(true).optional(),
            exchanges,
            ...scoreShape,
            ...zoneHistory,
        })
        .strict(),
    z
        .object({
            stage: z.literal("finished"),
            startedAt: timestampSchema,
            deadline: timestampSchema,
            lock: lockRecordSchema,
            exchanges,
            ...scoreShape,
            ...zoneHistory,
            finishedAt: timestampSchema,
        })
        .strict(),
]);

export const gameStateSchema = z
    .object({
        revision: timestampSchema,
        publicRevision: timestampSchema,
        roundNumber: timestampSchema.min(1),
        hidingTeam: teamIdSchema,
        round: roundSchema,
        history: z.array(finishedRoundSchema),
        publicName: publicNameSchema.optional(),
        plan: gamePlanSchema.optional(),
    })
    .strict()
    .refine((state) => state.publicRevision <= state.revision, {
        message: "Public revision cannot exceed revision",
    });

export type GameState = z.infer<typeof gameStateSchema>;
type Round = GameState["round"];

export type RoundRules = {
    size?: Size;
    hidingMinutes: number;
    eligibleStopIds: ReadonlySet<string>;
    /** The game's full zone. Without it, nobody can resize a zone. */
    radiusMiles?: number;
    dayBoard?: Board;
};

export type Rejection =
    | "stale-revision"
    | "wrong-role"
    | "wrong-phase"
    | "ineligible-stop"
    | "already-locked"
    | "same-stop"
    | "moving"
    | "zone-size"
    | "zone-limit"
    | "question-pending"
    | "replacement-pending"
    | "unavailable-question"
    | "question-limit"
    | "not-pending-question"
    | "incompatible-answer"
    | "card-expired"
    | "paused"
    | "not-paused"
    | "score-limit"
    | "unknown-round"
    | "unknown-adjustment"
    | "no-plan"
    | "stale-plan"
    | "stale-schedule"
    | "unknown-day"
    | "date-taken"
    | "plan-full"
    | "last-day"
    | "unchecked-day";

export type CommandReceipt = {
    commandId: string;
    signature: string;
    revision: number;
};

export type Decision =
    | { ok: true; state: GameState; receipt: CommandReceipt }
    | { ok: false; reason: Rejection };

export type DecideInput = {
    rules: RoundRules;
    state: GameState;
    team: TeamId;
    command: Command;
    now: number;
};

const MINUTE_MS = 60_000;
const MAX_HIDING_MINUTES = 24 * 60;

export function createGame(): GameState {
    return {
        revision: 0,
        publicRevision: 0,
        roundNumber: 1,
        hidingTeam: "a",
        round: { stage: "lobby" },
        history: [],
    };
}

export function roleOf(state: GameState, team: TeamId): Role {
    return team === state.hidingTeam ? "hider" : "seeker";
}

function otherTeam({ hidingTeam }: GameState): TeamId {
    return hidingTeam === "a" ? "b" : "a";
}

export function visibleRevision(state: GameState, team: TeamId): number {
    return roleOf(state, team) === "hider"
        ? state.revision
        : state.publicRevision;
}

function seekingStartedAt(round: Round): number | undefined {
    if (round.stage === "lobby") return undefined;
    if (round.seekingStartedAt !== undefined) return round.seekingStartedAt;
    return round.lock && Math.max(round.deadline, round.lock.lockedAt);
}

function closeMove(
    moves: readonly MoveRecord[],
    endedAt: number,
): MoveRecord[] {
    return moves.map((move) =>
        move.endedAt === undefined ? { ...move, endedAt } : move,
    );
}

/** A private early lock becomes a shared end to Move at the card deadline, even if the alarm is late. */
export function resumeMove(state: GameState, now: number): GameState {
    const { round } = state;
    if (round.stage !== "active" || !round.lock || !round.moves) return state;
    const move = openMove(round);
    if (!move || now < move.deadline) return state;
    const revision = state.revision + 1;
    return {
        ...state,
        round: { ...round, moves: closeMove(round.moves, move.deadline) },
        revision,
        publicRevision: revision,
    };
}

/** Raising the size takes back any smaller one, so a typo can't rule out the real stop. */
function resizeZone(
    sizes: readonly ZoneSize[],
    fullMiles: number,
    next: ZoneSize,
): ZoneSize[] {
    const kept = sizes.filter((size) => size.radiusMiles > next.radiusMiles);
    return next.radiusMiles === fullMiles ? kept : [...kept, next];
}

export function phaseAt(state: GameState, now: number): Phase {
    const { round } = state;
    if (round.stage === "lobby") return "lobby";
    if (round.stage === "finished") return "finished";
    const seekingAt = seekingStartedAt(round);
    return seekingAt !== undefined && now >= seekingAt ? "seeking" : "hiding";
}

function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(",")}]`;
    }
    if (value !== null && typeof value === "object") {
        const entries = Object.entries(value)
            .filter(([, entry]) => entry !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(
                ([key, entry]) =>
                    `${JSON.stringify(key)}:${canonicalJson(entry)}`,
            );
        return `{${entries.join(",")}}`;
    }
    return JSON.stringify(value);
}

export function commandSignature(team: TeamId, command: Command): string {
    return canonicalJson({ team, command });
}

export function checkDuplicate(
    receipt: CommandReceipt | undefined,
    team: TeamId,
    command: Command,
): "new" | "duplicate" | "conflict" {
    if (!receipt) return "new";
    return receipt.signature === commandSignature(team, command)
        ? "duplicate"
        : "conflict";
}

type DayEdit = Extract<Command, { type: "save-day" | "remove-day" }>;
type RoundCommand = Exclude<Command, DayEdit>;

function editPlan(
    { plan, round }: GameState,
    command: DayEdit,
    board: Board | undefined,
): GamePlan | Rejection {
    if (!plan) return "no-plan";
    if (command.expectedPlanVersion !== plan.version) return "stale-plan";
    const target =
        command.type === "remove-day" ? command.date : command.replaces;
    const days = plan.days.filter((day) => day.date !== target);
    if (target !== undefined && days.length === plan.days.length) {
        return "unknown-day";
    }
    const version = plan.version + 1;
    if (command.type === "save-day") {
        const { day, feedVersion } = command;
        if (days.some(({ date }) => date === day.date)) return "date-taken";
        if (days.length >= MAX_PLAY_DAYS) return "plan-full";
        if (!board) return "unchecked-day";
        if (board.feedVersion !== feedVersion) return "stale-schedule";
        if (!matchesDay(plan, day, board)) return "unchecked-day";
        days.push(dayRef(day, version, board));
        days.sort(byDate);
    }
    if (days.length === 0) return "last-day";
    const current = round.stage === "lobby" ? days[0] : plan.current;
    return { ...plan, days, version, current };
}

function planForStart(
    plan: GamePlan | undefined,
    { dayKey, expectedPlanVersion }: Extract<Command, { type: "start" }>,
): GamePlan | undefined | Rejection {
    if (!plan) {
        const dated = dayKey !== undefined || expectedPlanVersion !== undefined;
        return dated ? "no-plan" : undefined;
    }
    const current = plan.days.find((day) => day.key === dayKey);
    return current && expectedPlanVersion === plan.version
        ? { ...plan, current }
        : "stale-plan";
}

function endPause(pauses: readonly Pause[], now: number): Pause[] {
    return pauses.map((pause) =>
        pause.endedAt === undefined ? { ...pause, endedAt: now } : pause,
    );
}

function scoreFields({
    pauses,
    adjustments,
}: Pick<FinishedRound, "pauses" | "adjustments">) {
    return {
        ...(pauses && { pauses }),
        ...(adjustments && { adjustments }),
    };
}

type ScoreEdit = Extract<Command, { type: "adjust" | "revoke-adjustment" }>;

function editAdjustments(
    entries: readonly Adjustment[] = [],
    command: ScoreEdit,
    team: TeamId,
    now: number,
): Adjustment[] | Rejection {
    const signed = { team, at: now, ...(command.by && { by: command.by }) };
    if (command.type === "adjust") {
        if (entries.length >= MAX_SCORE_ENTRIES) return "score-limit";
        const { amount, reason } = command;
        const seq = entries.length + 1;
        return [...entries, { ...signed, seq, amount, reason }];
    }
    const entry = entries.find(({ seq }) => seq === command.seq);
    if (!entry || entry.revoked) return "unknown-adjustment";
    return entries.map((item) =>
        item === entry ? { ...item, revoked: signed } : item,
    );
}

type Change = {
    next: Pick<GameState, "roundNumber" | "hidingTeam" | "round" | "history">;
    plan?: GamePlan;
    isPublic: boolean;
};

function transition(
    rules: RoundRules,
    state: GameState,
    role: Role,
    command: RoundCommand,
    now: number,
): Change | Rejection {
    const { round } = state;
    const phase = phaseAt(state, now);
    const keep = {
        roundNumber: state.roundNumber,
        hidingTeam: state.hidingTeam,
        history: state.history,
    };

    switch (command.type) {
        case "start": {
            if (role !== "hider") return "wrong-role";
            if (round.stage !== "lobby") return "wrong-phase";
            const plan = planForStart(state.plan, command);
            if (typeof plan === "string") return plan;
            const { hidingMinutes } = rules;
            if (
                !Number.isInteger(hidingMinutes) ||
                hidingMinutes < 1 ||
                hidingMinutes > MAX_HIDING_MINUTES
            ) {
                throw new RangeError(`Invalid hidingMinutes: ${hidingMinutes}`);
            }
            return {
                next: {
                    ...keep,
                    round: {
                        stage: "active",
                        startedAt: now,
                        deadline: now + hidingMinutes * MINUTE_MS,
                        exchanges: [],
                    },
                },
                plan,
                isPublic: true,
            };
        }
        case "lock": {
            if (role !== "hider") return "wrong-role";
            if (round.stage !== "active") return "wrong-phase";
            if (round.lock) return "already-locked";
            if (!rules.eligibleStopIds.has(command.stationId)) {
                return "ineligible-stop";
            }
            const { leftStationId, ...settled } = round;
            if (command.stationId === leftStationId) return "same-stop";
            delete settled.moveReminderSent;
            const move = openMove(round);
            const ready = now >= (move?.deadline ?? round.deadline);
            return {
                next: {
                    ...keep,
                    round: {
                        ...settled,
                        lock: {
                            stationId: command.stationId,
                            lockedAt: now,
                            ...(command.by && { lockedBy: command.by }),
                        },
                        ...(move &&
                            ready &&
                            round.moves && {
                                moves: closeMove(round.moves, now),
                            }),
                    },
                },
                isPublic: ready,
            };
        }
        case "move": {
            if (role !== "hider") return "wrong-role";
            if (phase !== "seeking" || round.stage !== "active") {
                return "wrong-phase";
            }
            if (!round.lock || openMove(round)) return "moving";
            if (isPaused(round.pauses)) return "paused";
            if (rules.eligibleStopIds.size < 2) return "same-stop";
            if ((round.moves?.length ?? 0) >= MAX_ZONE_CHANGES)
                return "zone-limit";
            const last = round.exchanges.at(-1);
            if (last && !last.reply) return "question-pending";
            if (requiredReplacement(round.exchanges))
                return "replacement-pending";
            return {
                next: {
                    ...keep,
                    round: {
                        ...round,
                        lock: undefined,
                        zoneSizes: undefined,
                        leftStationId: round.lock.stationId,
                        seekingStartedAt: seekingStartedAt(round),
                        moves: [
                            ...(round.moves ?? []),
                            {
                                startedAt: now,
                                deadline: now + command.minutes * MINUTE_MS,
                                lastSeq: last?.seq ?? 0,
                            },
                        ],
                    },
                },
                isPublic: true,
            };
        }
        case "resize-zone": {
            if (role !== "hider") return "wrong-role";
            if (phase !== "seeking" || round.stage !== "active") {
                return "wrong-phase";
            }
            if (openMove(round)) return "moving";
            if (isPaused(round.pauses)) return "paused";
            const { radiusMiles: fullMiles } = rules;
            const { radiusMiles } = command;
            const { zoneSizes = [], ...rest } = round;
            const current = zoneSizes.at(-1)?.radiusMiles ?? fullMiles;
            if (
                fullMiles === undefined ||
                radiusMiles > fullMiles ||
                radiusMiles === current
            ) {
                return "zone-size";
            }
            const sizes = resizeZone(zoneSizes, fullMiles, {
                radiusMiles,
                changedAt: now,
                lastSeq: round.exchanges.length,
            });
            if (sizes.length > MAX_ZONE_CHANGES) return "zone-limit";
            return {
                next: {
                    ...keep,
                    round: {
                        ...rest,
                        ...(sizes.length > 0 && { zoneSizes: sizes }),
                    },
                },
                isPublic: true,
            };
        }
        case "ask": {
            if (role !== "seeker") return "wrong-role";
            if (phase !== "seeking" || round.stage !== "active") {
                return "wrong-phase";
            }
            if (openMove(round)) return "moving";
            const last = round.exchanges.at(-1);
            if (last && !last.reply) return "question-pending";
            if (isPaused(round.pauses)) return "paused";
            if (round.exchanges.length >= MAX_QUESTIONS_PER_ROUND) {
                return "question-limit";
            }
            if (
                !canAsk(
                    command.question,
                    round.exchanges,
                    rules.size ?? "small",
                )
            )
                return "unavailable-question";
            return {
                next: {
                    ...keep,
                    round: {
                        ...round,
                        exchanges: [
                            ...round.exchanges,
                            {
                                seq: round.exchanges.length + 1,
                                question: command.question,
                                askedAt: now,
                                ...(command.by && { askedBy: command.by }),
                            },
                        ],
                    },
                },
                isPublic: true,
            };
        }
        case "answer": {
            if (role !== "hider") return "wrong-role";
            if (phase !== "seeking" || round.stage !== "active") {
                return "wrong-phase";
            }
            const pending = round.exchanges.at(-1);
            if (
                !pending ||
                pending.reply ||
                pending.seq !== command.questionSeq
            ) {
                return "not-pending-question";
            }
            if (isPaused(round.pauses)) return "paused";
            if (!answerFits(pending.question, command.answer)) {
                return "incompatible-answer";
            }
            if (
                usesResponseCard(command.answer) &&
                isLate(pending, now, stoppages(round))
            )
                return "card-expired";
            let replacementId: string | undefined;
            if (command.answer.type === "randomize") {
                const pool = replacements(
                    round.exchanges,
                    rules.size ?? "small",
                );
                if (!pool.length) return "unavailable-question";
                replacementId =
                    pool[Math.floor(Math.random() * pool.length)].id;
            }
            return {
                next: {
                    ...keep,
                    round: {
                        ...round,
                        exchanges: [
                            ...round.exchanges.slice(0, -1),
                            {
                                ...pending,
                                reply: {
                                    answer: command.answer,
                                    ...(replacementId && { replacementId }),
                                    answeredAt: now,
                                    ...(command.by && {
                                        answeredBy: command.by,
                                    }),
                                },
                            },
                        ],
                    },
                },
                isPublic: true,
            };
        }
        case "finish": {
            if (phase !== "seeking" || round.stage !== "active") {
                return "wrong-phase";
            }
            if (!round.lock || openMove(round)) return "moving";
            return {
                next: {
                    ...keep,
                    round: {
                        ...round,
                        stage: "finished",
                        lock: round.lock,
                        finishedAt: now,
                        ...(round.pauses && {
                            pauses: endPause(round.pauses, now),
                        }),
                    },
                },
                isPublic: true,
            };
        }
        case "pause":
        case "resume": {
            if (phase !== "seeking" || round.stage !== "active") {
                return "wrong-phase";
            }
            if (openMove(round)) return "moving";
            const { pauses = [] } = round;
            const paused = isPaused(pauses);
            if (command.type === "resume") {
                if (!paused) return "not-paused";
                return {
                    next: {
                        ...keep,
                        round: { ...round, pauses: endPause(pauses, now) },
                    },
                    isPublic: true,
                };
            }
            if (paused) return "paused";
            if (pauses.length >= MAX_SCORE_ENTRIES) return "score-limit";
            return {
                next: {
                    ...keep,
                    round: {
                        ...round,
                        pauses: [...pauses, { startedAt: now }],
                    },
                },
                isPublic: true,
            };
        }
        case "adjust":
        case "revoke-adjustment": {
            if (phase === "hiding") return "wrong-phase";
            if (round.stage === "active" && openMove(round)) return "moving";
            const current = command.roundNumber === state.roundNumber;
            if (current && round.stage === "lobby") return "wrong-phase";
            const target = current
                ? round
                : state.history.find(
                      (past) => past.roundNumber === command.roundNumber,
                  );
            if (!target || !("exchanges" in target)) return "unknown-round";
            const team = role === "hider" ? state.hidingTeam : otherTeam(state);
            const adjustments = editAdjustments(
                target.adjustments,
                command,
                team,
                now,
            );
            if (typeof adjustments === "string") return adjustments;
            return {
                next: {
                    ...keep,
                    round: target === round ? { ...round, adjustments } : round,
                    history: state.history.map((past) =>
                        past === target ? { ...past, adjustments } : past,
                    ),
                },
                isPublic: true,
            };
        }
        case "swap": {
            if (round.stage !== "finished") return "wrong-phase";
            const finished: FinishedRound = {
                roundNumber: state.roundNumber,
                hidingTeam: state.hidingTeam,
                startedAt: round.startedAt,
                deadline: round.deadline,
                seekingStartedAt:
                    seekingStartedAt(round) ??
                    Math.max(round.deadline, round.lock.lockedAt),
                finishedAt: round.finishedAt,
                exchanges: round.exchanges,
                ...scoreFields(round),
                ...(round.moves && { moves: round.moves }),
            };
            return {
                next: {
                    roundNumber: state.roundNumber + 1,
                    hidingTeam: otherTeam(state),
                    round: { stage: "lobby" },
                    history: [...state.history, finished],
                },
                plan: state.plan && {
                    ...state.plan,
                    current: state.plan.days[0],
                },
                isPublic: true,
            };
        }
    }
}

function receiptFor(
    team: TeamId,
    command: Command,
    revision: number,
): CommandReceipt {
    return {
        commandId: command.id,
        signature: commandSignature(team, command),
        revision,
    };
}

function publicDetails({ publicName, plan }: GameState) {
    return {
        ...(publicName !== undefined && { publicName }),
        ...(plan && { plan }),
    };
}

export function decide({
    rules,
    state,
    team,
    command,
    now,
}: DecideInput): Decision {
    if (!Number.isSafeInteger(now) || now < 0) {
        throw new RangeError(`Invalid server time: ${now}`);
    }
    state = resumeMove(state, now);
    if (command.expectedRevision !== visibleRevision(state, team)) {
        return { ok: false, reason: "stale-revision" };
    }
    if (command.type === "save-day" || command.type === "remove-day") {
        const plan = editPlan(state, command, rules.dayBoard);
        if (typeof plan === "string") return { ok: false, reason: plan };
        return {
            ok: true,
            state: { ...state, plan },
            receipt: receiptFor(team, command, state.revision),
        };
    }
    const change = transition(rules, state, roleOf(state, team), command, now);
    if (typeof change === "string") return { ok: false, reason: change };

    const revision = state.revision + 1;
    const plan = change.plan ?? state.plan;
    return {
        ok: true,
        state: {
            ...change.next,
            revision,
            publicRevision: change.isPublic ? revision : state.publicRevision,
            ...publicDetails({ ...state, plan }),
        },
        receipt: receiptFor(team, command, revision),
    };
}

export function projectView(
    state: GameState,
    team: TeamId,
    now: number,
): TeamView {
    state = resumeMove(state, now);
    const { round } = state;
    const phase = phaseAt(state, now);
    const seekingAt = seekingStartedAt(round);
    const base = {
        team,
        revision: visibleRevision(state, team),
        serverNow: now,
        roundNumber: state.roundNumber,
        hidingTeam: state.hidingTeam,
        phase,
        ...(round.stage === "lobby"
            ? { exchanges: [] }
            : {
                  startedAt: round.startedAt,
                  deadline: round.deadline,
                  exchanges: round.exchanges,
                  ...scoreFields(round),
                  ...(round.moves && { moves: round.moves }),
                  ...(round.zoneSizes && { zoneSizes: round.zoneSizes }),
              }),
        ...(phase === "seeking" || phase === "finished"
            ? { seekingStartedAt: seekingAt }
            : {}),
        ...(round.stage === "finished" ? { finishedAt: round.finishedAt } : {}),
        history: state.history,
        ...publicDetails(state),
    };
    if (roleOf(state, team) === "seeker") return { ...base, role: "seeker" };
    if (round.stage === "active" && round.leftStationId !== undefined) {
        return { ...base, role: "hider", leftStationId: round.leftStationId };
    }
    return round.stage === "lobby" || !round.lock
        ? { ...base, role: "hider" }
        : { ...base, role: "hider", lock: round.lock };
}
