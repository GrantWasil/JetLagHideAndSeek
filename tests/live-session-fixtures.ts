import { readFileSync } from "node:fs";

import type { Action, Invite, PollResult, Snapshot } from "@/live/api";
import { type Board, createBoard, starterSetup } from "@/live/board";
import type { Failure, GameApi, Poll, Result } from "@/live/client";
import type { TeamId } from "@/live/protocol";
import {
    checkDuplicate,
    type CommandReceipt,
    createGame,
    decide,
    type GameState,
    phaseAt,
    projectView,
    visibleRevision,
} from "@/live/round";
import { GameSession } from "@/live/session";
import { parseCatalog } from "@/live/transit";

export const catalog = parseCatalog(
    JSON.parse(readFileSync("public-live/live/denver-transit.json", "utf8")),
);
export const setup = {
    ...starterSetup(catalog, "small", catalog.validFrom),
    hidingMinutes: 1,
};
const built = createBoard(catalog, setup);
if (!built.ok) throw new Error("sample board must resolve");
export const board: Board = built.board;

export const GAME_ID = "0b6f1c2e-6a59-4c1f-9d7e-3a2b1c0d9e8f";
export const TOKENS: Record<TeamId, string> = {
    a: "A".repeat(42) + "A",
    b: "B".repeat(42) + "A",
};
export const invites: Record<TeamId, Invite> = {
    a: { gameId: GAME_ID, token: TOKENS.a },
    b: { gameId: GAME_ID, token: TOKENS.b },
};

export class FakeServer {
    state: GameState = createGame();
    now = 1_700_000_000_000;
    receipts = new Map<string, CommandReceipt>();
    rules = {
        hidingMinutes: setup.hidingMinutes,
        eligibleStopIds: new Set(board.stops.map((stop) => stop.id)),
    };

    teamOf(invite: Invite): TeamId {
        return invite.token === TOKENS.a ? "a" : "b";
    }

    snapshot(team: TeamId): Snapshot {
        return {
            view: projectView(this.state, team, this.now),
            photoIds: [],
            applicationServerKey: null,
        };
    }

    poll(team: TeamId, poll?: Poll): PollResult {
        if (
            poll &&
            poll.since === visibleRevision(this.state, team) &&
            poll.phase === phaseAt(this.state, this.now)
        ) {
            return { unchanged: true, serverNow: this.now };
        }
        return this.snapshot(team);
    }

    command(team: TeamId, action: Action): Result<Snapshot> {
        const { command } = action;
        const key = `${team}:${command.id}`;
        const status = checkDuplicate(this.receipts.get(key), team, command);
        if (status === "duplicate") {
            return { ok: true, value: this.snapshot(team), at: 0 };
        }
        if (status === "conflict") return rejected(409, "id reused");
        const decision = decide({
            rules: this.rules,
            state: this.state,
            team,
            command,
            now: this.now,
        });
        if (!decision.ok) {
            return rejected(
                409,
                decision.reason === "stale-revision"
                    ? "The game changed. Check the latest state and try again."
                    : "That is not possible in the current phase.",
            );
        }
        this.state = decision.state;
        this.receipts.set(key, decision.receipt);
        return { ok: true, value: this.snapshot(team), at: 0 };
    }
}

function rejected<T>(status: number, message: string): Result<T> {
    return { ok: false, failure: { kind: "rejected", status, message } };
}

type Call = {
    kind: "board" | "snapshot" | "command" | "photo";
    invite: Invite;
    poll?: Poll;
    action?: Action;
    deliver: () => void;
};

export class FakeApi
    implements Pick<GameApi, "board" | "snapshot" | "command" | "photo">
{
    hold = new Set<Call["kind"]>();
    calls: Call[] = [];
    failures: Record<Call["kind"], Failure[]> = {
        board: [],
        snapshot: [],
        command: [],
        photo: [],
    };
    clock: () => number;

    constructor(
        readonly server: FakeServer,
        clock: () => number,
    ) {
        this.clock = clock;
    }

    #respond<T>(
        kind: Call["kind"],
        invite: Invite,
        compute: () => Result<T>,
        extra: Partial<Call> = {},
    ): Promise<Result<T>> {
        const failure = this.failures[kind].shift();
        const result: Result<T> = failure ? { ok: false, failure } : compute();
        const at = this.clock();
        return new Promise((resolve) => {
            const deliver = () =>
                resolve(result.ok ? { ...result, at } : result);
            this.calls.push({ kind, invite, deliver, ...extra });
            if (!this.hold.has(kind)) deliver();
        });
    }

    pending(kind?: Call["kind"]): Call[] {
        return this.calls.filter((call) => !kind || call.kind === kind);
    }

    board(invite: Invite) {
        return this.#respond("board", invite, () => ({
            ok: true as const,
            value: board,
            at: 0,
        }));
    }

    snapshot(invite: Invite, poll?: Poll) {
        return this.#respond(
            "snapshot",
            invite,
            () => ({
                ok: true as const,
                value: this.server.poll(this.server.teamOf(invite), poll),
                at: 0,
            }),
            { poll },
        );
    }

    command(invite: Invite, action: Action) {
        return this.#respond(
            "command",
            invite,
            () => this.server.command(this.server.teamOf(invite), action),
            { action },
        );
    }

    photo(invite: Invite) {
        return this.#respond<Blob>("photo", invite, () =>
            rejected(404, "Not found."),
        );
    }
}

export class FakeEnvironment {
    time = 0;
    shown = true;
    timers: { due: number; run: () => void; live: boolean }[] = [];
    api: FakeApi;

    constructor(server: FakeServer) {
        this.api = new FakeApi(server, () => this.time);
    }

    session(invite: Invite): GameSession {
        return new GameSession(invite, {
            api: this.gameApi,
            monotonic: this.monotonic,
            setTimer: this.setTimer,
            visible: this.visible,
        });
    }

    get gameApi(): GameApi {
        const unsupported = () => {
            throw new Error("not used in these tests");
        };
        return {
            board: (invite) => this.api.board(invite),
            snapshot: (invite, poll) => this.api.snapshot(invite, poll),
            command: (invite, action) => this.api.command(invite, action),
            photo: (invite) => this.api.photo(invite),
            subscribe: unsupported,
            unsubscribe: unsupported,
            create: unsupported,
        };
    }

    monotonic = () => this.time;
    visible = () => this.shown;
    setTimer = (run: () => void, ms: number) => {
        const timer = { due: this.time + ms, run, live: true };
        this.timers.push(timer);
        return () => {
            timer.live = false;
        };
    };

    nextTimer(): number | null {
        const live = this.timers.filter((timer) => timer.live);
        return live.length
            ? Math.min(...live.map((t) => t.due)) - this.time
            : null;
    }

    async advance(ms: number): Promise<void> {
        const end = this.time + ms;
        for (;;) {
            const due = this.timers
                .filter((timer) => timer.live && timer.due <= end)
                .sort((a, b) => a.due - b.due)[0];
            if (!due) break;
            this.time = due.due;
            due.live = false;
            due.run();
            await settle();
        }
        this.time = end;
        await settle();
    }
}

export async function settle(): Promise<void> {
    for (let i = 0; i < 10; i++) await Promise.resolve();
}
