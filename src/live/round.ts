import { z } from "zod";

import {
    answerFits,
    type Command,
    exchangeRecordSchema,
    type FinishedRound,
    finishedRoundSchema,
    lockRecordSchema,
    MAX_QUESTIONS_PER_ROUND,
    type Phase,
    type Role,
    type TeamId,
    teamIdSchema,
    type TeamView,
    timestampSchema,
} from "./protocol";

const exchanges = z.array(exchangeRecordSchema).max(MAX_QUESTIONS_PER_ROUND);

const roundSchema = z.discriminatedUnion("stage", [
    z.object({ stage: z.literal("lobby") }).strict(),
    z
        .object({
            stage: z.literal("active"),
            startedAt: timestampSchema,
            deadline: timestampSchema,
            lock: lockRecordSchema.optional(),
            exchanges,
        })
        .strict(),
    z
        .object({
            stage: z.literal("finished"),
            startedAt: timestampSchema,
            deadline: timestampSchema,
            lock: lockRecordSchema,
            exchanges,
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
    })
    .strict()
    .refine((state) => state.publicRevision <= state.revision, {
        message: "Public revision cannot exceed revision",
    });

export type GameState = z.infer<typeof gameStateSchema>;
type Round = GameState["round"];

export type RoundRules = {
    hidingMinutes: number;
    eligibleStopIds: ReadonlySet<string>;
};

export type Rejection =
    | "stale-revision"
    | "wrong-role"
    | "wrong-phase"
    | "ineligible-stop"
    | "already-locked"
    | "question-pending"
    | "question-limit"
    | "not-pending-question"
    | "incompatible-answer";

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

export function visibleRevision(state: GameState, team: TeamId): number {
    return roleOf(state, team) === "hider"
        ? state.revision
        : state.publicRevision;
}

function seekingStartedAt(round: Round): number | undefined {
    if (round.stage === "lobby" || !round.lock) return undefined;
    return Math.max(round.deadline, round.lock.lockedAt);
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

type Change = {
    next: Pick<GameState, "roundNumber" | "hidingTeam" | "round" | "history">;
    isPublic: boolean;
};

function transition(
    rules: RoundRules,
    state: GameState,
    role: Role,
    command: Command,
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
            return {
                next: {
                    ...keep,
                    round: {
                        ...round,
                        lock: {
                            stationId: command.stationId,
                            lockedAt: now,
                            ...(command.by && { lockedBy: command.by }),
                        },
                    },
                },
                isPublic: now >= round.deadline,
            };
        }
        case "ask": {
            if (role !== "seeker") return "wrong-role";
            if (phase !== "seeking" || round.stage !== "active") {
                return "wrong-phase";
            }
            const last = round.exchanges.at(-1);
            if (last && !last.reply) return "question-pending";
            if (round.exchanges.length >= MAX_QUESTIONS_PER_ROUND) {
                return "question-limit";
            }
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
            if (!answerFits(pending.question, command.answer)) {
                return "incompatible-answer";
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
            if (
                phase !== "seeking" ||
                round.stage !== "active" ||
                !round.lock
            ) {
                return "wrong-phase";
            }
            return {
                next: {
                    ...keep,
                    round: {
                        ...round,
                        stage: "finished",
                        lock: round.lock,
                        finishedAt: now,
                    },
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
                seekingStartedAt: Math.max(round.deadline, round.lock.lockedAt),
                finishedAt: round.finishedAt,
                exchanges: round.exchanges,
            };
            return {
                next: {
                    roundNumber: state.roundNumber + 1,
                    hidingTeam: state.hidingTeam === "a" ? "b" : "a",
                    round: { stage: "lobby" },
                    history: [...state.history, finished],
                },
                isPublic: true,
            };
        }
    }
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
    if (command.expectedRevision !== visibleRevision(state, team)) {
        return { ok: false, reason: "stale-revision" };
    }
    const change = transition(rules, state, roleOf(state, team), command, now);
    if (typeof change === "string") return { ok: false, reason: change };

    const revision = state.revision + 1;
    return {
        ok: true,
        state: {
            ...change.next,
            revision,
            publicRevision: change.isPublic ? revision : state.publicRevision,
        },
        receipt: {
            commandId: command.id,
            signature: commandSignature(team, command),
            revision,
        },
    };
}

export function projectView(
    state: GameState,
    team: TeamId,
    now: number,
): TeamView {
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
              }),
        ...(phase === "seeking" || phase === "finished"
            ? { seekingStartedAt: seekingAt }
            : {}),
        ...(round.stage === "finished" ? { finishedAt: round.finishedAt } : {}),
        history: state.history,
    };
    if (roleOf(state, team) === "seeker") return { ...base, role: "seeker" };
    return round.stage === "lobby" || !round.lock
        ? { ...base, role: "hider" }
        : { ...base, role: "hider", lock: round.lock };
}
