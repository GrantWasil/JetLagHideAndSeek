import "@/live/session.css";

import {
    useCallback,
    useEffect,
    useMemo,
    useState,
    useSyncExternalStore,
} from "react";

import {
    type Action,
    type Invite,
    type PollResult,
    pollSchema,
    type Snapshot,
    snapshotSchema,
} from "@/live/api";
import { type Board, parseBoard, starterSetup } from "@/live/board";
import type { GameApi, Poll, Result } from "@/live/client";
import { Confirmation } from "@/live/Confirmation";
import { createDayBoard, createPlan } from "@/live/plan";
import type { Command, TeamId, TeamView } from "@/live/protocol";
import {
    checkDuplicate,
    type CommandReceipt,
    createGame,
    decide,
    type GameState,
    phaseAt,
    projectView,
    type Rejection,
} from "@/live/round";
import { RoundScreen } from "@/live/RoundScreen";
import type { CommandBody, Review } from "@/live/screen";
import { browserEnvironment, GameSession } from "@/live/session";
import { Confirmer } from "@/live/session/confirm";
import { commandOperation, prepareAction } from "@/live/session/operations";
import { type Catalog, CATALOG_PATH, parseCatalog } from "@/live/transit";

const TOKENS: Record<TeamId, string> = {
    a: "A".repeat(43),
    b: "B".repeat(42) + "A",
};
const GAME_ID = "0b6f1c2e-6a59-4c1f-9d7e-3a2b1c0d9e8f";

class LocalGame {
    state: GameState;
    boards: Map<string, Board>;
    expiresAt: number | undefined;
    receipts = new Map<string, CommandReceipt>();
    sent: { team: TeamId; body: CommandBody }[] = [];
    offset: number;
    offline = false;
    boardDelayMs = 0;

    constructor(
        readonly catalog: Catalog,
        params: URLSearchParams,
    ) {
        const [first, ...rest] = (params.get("days") ?? "").split(",");
        const template = {
            ...starterSetup(catalog, "small", first),
            routeIds: catalog.routes.map((route) => route.id),
            startStopId: params.get("start") ?? undefined,
        };
        const suggestion = params.has("suggest")
            ? ({
                  limit: 40,
                  start:
                      params.get("suggest") === "spaced" ? "spaced" : "varied",
                  chosenRoutesOnly: true,
              } as const)
            : undefined;
        const created = createPlan(catalog, template, {
            suggestion,
            days: [first, ...rest].map((date) => {
                const day = { date, startMinute: 600, endMinute: 1020 };
                if (!suggestion) return day;
                const all = createDayBoard(catalog, template, day);
                if (!all.ok) throw new Error("no stops that day");
                const stopIds = all.board.stops.slice(0, 20).map((s) => s.id);
                return { ...day, stopIds };
            }),
        });
        if (!created.ok) throw new Error(JSON.stringify(created.issues));
        this.boards = created.boards;
        this.state = {
            ...createGame(),
            plan: created.plan,
            publicName: params.get("name") ?? undefined,
        };
        const expires = params.get("expires");
        this.expiresAt = expires ? Date.parse(expires) : undefined;
        const now = params.get("now");
        this.offset = now ? Date.parse(now) - Date.now() : 0;
    }

    now = () => Date.now() + this.offset;

    get plan() {
        if (!this.state.plan) throw new Error("no plan");
        return this.state.plan;
    }

    snapshot(team: TeamId): Snapshot {
        const { expiresAt } = this;
        const snapshot = {
            view: { ...projectView(this.state, team, this.now()), expiresAt },
            photoIds: [],
            applicationServerKey: null,
        };
        return snapshotSchema.parse(JSON.parse(JSON.stringify(snapshot)));
    }

    poll(team: TeamId, poll?: Poll): PollResult {
        const same =
            poll?.since ===
                projectView(this.state, team, this.now()).revision &&
            poll.phase === phaseAt(this.state, this.now()) &&
            poll.plan === this.plan.version;
        return same
            ? pollSchema.parse({ unchanged: true, serverNow: this.now() })
            : this.snapshot(team);
    }

    command(team: TeamId, command: Command): Rejection | null {
        const id = `${team}:${command.id}`;
        if (checkDuplicate(this.receipts.get(id), team, command) !== "new")
            return null;
        const { template, suggestion } = this.plan;
        const made =
            command.type === "save-day"
                ? createDayBoard(
                      this.catalog,
                      template,
                      command.day,
                      suggestion,
                  )
                : undefined;
        const dayBoard = made?.ok ? made.board : undefined;
        const board = this.boards.get(this.plan.current.key);
        const result = decide({
            rules: {
                size: template.size,
                hidingMinutes: template.hidingMinutes,
                radiusMiles: template.radiusMiles,
                eligibleStopIds: new Set(board?.stops.map((stop) => stop.id)),
                dayBoard,
            },
            state: this.state,
            team,
            command,
            now: this.now(),
        });
        if (!result.ok) return result.reason;
        this.state = result.state;
        this.receipts.set(id, result.receipt);
        if (command.type === "save-day" && dayBoard) {
            const key = `${this.plan.version}-${command.day.date}`;
            this.boards.set(key, dayBoard);
        }
        return null;
    }

    api(team: TeamId): GameApi {
        const answer = <T,>(value: T): Result<T> =>
            this.offline
                ? { ok: false, failure: { kind: "offline" } }
                : { ok: true, value, at: performance.now() };
        const reject = (reason: Rejection): Result<never> => ({
            ok: false,
            failure: { kind: "rejected", status: 409, message: reason },
        });
        const unused = () => Promise.reject(new Error("not in this harness"));
        return {
            snapshot: async (_: Invite, poll?: Poll) =>
                answer(this.poll(team, poll)),
            board: async (_, __, key) => {
                const { current, days } = this.plan;
                const requested = key ?? current.key;
                const board = this.boards.get(requested);
                if (window.livePlay?.failNextBoard) {
                    window.livePlay.failNextBoard = false;
                    return {
                        ok: false,
                        failure: { kind: "server", status: 503 },
                    };
                }
                await new Promise((done) =>
                    setTimeout(done, this.boardDelayMs),
                );
                if (
                    !board ||
                    (requested !== current.key &&
                        !days.some((day) => day.key === requested))
                )
                    return reject("stale-plan");
                return answer(parseBoard(JSON.parse(JSON.stringify(board))));
            },
            command: async (_, { command }: Action) => {
                if (this.offline) return answer(this.snapshot(team));
                const { id, expectedRevision, by, ...body } = command;
                void [id, expectedRevision, by];
                this.sent.push({ team, body });
                const reason = this.command(team, command);
                return reason ? reject(reason) : answer(this.snapshot(team));
            },
            photo: unused,
            subscribe: unused,
            unsubscribe: unused,
            create: unused,
        };
    }
}

export function DaysHarness({ params }: { params: URLSearchParams }) {
    const [game, setGame] = useState<LocalGame>();
    useEffect(() => {
        void fetch(CATALOG_PATH)
            .then((response) => response.json())
            .then((raw) => setGame(new LocalGame(parseCatalog(raw), params)));
    }, [params]);
    return game ? <Phone game={game} params={params} /> : <p>Loading days…</p>;
}

function Phone({ game, params }: { game: LocalGame; params: URLSearchParams }) {
    const team: TeamId = params.get("team") === "b" ? "b" : "a";
    const confirmer = useMemo(() => new Confirmer(), []);
    const session = useMemo(
        () =>
            new GameSession(
                { gameId: GAME_ID, token: TOKENS[team] },
                browserEnvironment(game.api(team)),
            ),
        [game, team],
    );
    const dialog = useSyncExternalStore(
        confirmer.subscribe,
        confirmer.getState,
    );
    const state = useSyncExternalStore(session.subscribe, session.getState);
    const [, tick] = useState(0);
    const [reviews] = useState<Review[]>([]);

    useEffect(() => {
        const stopChecks = session.subscribe(() => confirmer.check());
        const timer = setInterval(() => tick(Date.now()), 1000);
        session.start();
        window.livePlay = {
            ready: true,
            sent: game.sent,
            reviews,
            photo: () => null,
            failPhotos: 0,
            act: (who, body) => {
                const { revision } = projectView(game.state, who, game.now());
                const problem = game.command(who, {
                    ...body,
                    id: crypto.randomUUID(),
                    expectedRevision: revision,
                } as Command);
                session.refresh();
                return problem;
            },
            advance: (ms) => {
                game.offset += ms;
                session.refresh();
            },
            setConnected: (connected) => {
                game.offline = !connected;
                session.refresh();
            },
            view: (who): TeamView => game.snapshot(who).view,
            delayBoards: (ms) => {
                game.boardDelayMs = ms;
            },
        };
        return () => {
            stopChecks();
            clearInterval(timer);
        };
    }, [game, session, confirmer, reviews]);

    const onCommand = useCallback(
        (body: CommandBody, review: Review) => {
            reviews.push(review);
            return confirmer.ask(
                commandOperation(session, review, (view) =>
                    prepareAction(
                        view,
                        body,
                        crypto.randomUUID(),
                        undefined,
                        undefined,
                    ),
                ),
            );
        },
        [session, confirmer, reviews],
    );
    const note = (title: string) => () =>
        void reviews.push({ title, detail: "", confirm: "" });

    if (state.stage !== "ready") return <p>Opening game…</p>;
    const { view, photoIds } = state.snapshot;
    return (
        <div className="live-shell">
            <div className="live-stage">
                <RoundScreen
                    key={`${view.team}:${view.roundNumber}`}
                    board={state.board}
                    view={view}
                    photoIds={photoIds}
                    now={session.serverNow() ?? view.serverNow}
                    connected={state.link === "online"}
                    busy={dialog !== null}
                    onCommand={onCommand}
                    onTeam={note("team")}
                    onGames={note("games")}
                    loadDayBoard={session.loadDayBoard}
                    loadPhoto={() => Promise.reject(new Error("no photos"))}
                />
            </div>
            <Confirmation
                dialog={dialog}
                offline={false}
                onConfirm={() => void confirmer.confirm()}
                onCancel={() => confirmer.cancel()}
            />
        </div>
    );
}
