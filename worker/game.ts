import { DurableObject } from "cloudflare:workers";

import { photoId, type PollResult, type Snapshot } from "@/live/api";
import {
    type Board,
    createBoard,
    type Issue,
    type IssueCode,
    parseBoard,
    type Setup,
} from "@/live/board";
import {
    createDayBoard,
    createPlan,
    type GamePlan,
    isDayCurrent,
    type PlanInput,
} from "@/live/plan";
import {
    type Command,
    GAME_LIFETIME_MS,
    openMove,
    type Phase,
    type TeamId,
} from "@/live/protocol";
import {
    checkDuplicate,
    createGame,
    decide,
    type GameState,
    gameStateSchema,
    phaseAt,
    projectView,
    resumeMove,
    type RoundRules,
    visibleRevision,
} from "@/live/round";
import { type Catalog, CATALOG_PATH, parseCatalog } from "@/live/transit";

import { DIRECTORY_NAME, type GameDirectory } from "./directory";
import { fail, type Failure, ok, type Outcome } from "./failures";
import { type ListingUpdate, publicStatus, retryDelay } from "./listing";
import {
    parsePushConfig,
    type PushConfig,
    type PushEnv,
    type PushNotice,
    sendPush,
    type StoredPushSubscription,
} from "./push";

export interface Env extends PushEnv {
    ASSETS: Fetcher;
    GAMES: DurableObjectNamespace<Game>;
    DIRECTORY: DurableObjectNamespace<GameDirectory>;
}

const MAX_DEVICES_PER_TEAM = 20;
const CATALOG_URL = `https://assets.invalid${CATALOG_PATH}`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS game (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    fingerprint TEXT NOT NULL,
    team_a TEXT NOT NULL,
    team_b TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    noticed_round INTEGER NOT NULL,
    state TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS board (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS receipts (
    team TEXT NOT NULL,
    command_id TEXT NOT NULL,
    signature TEXT NOT NULL,
    photo_digest TEXT,
    revision INTEGER NOT NULL,
    PRIMARY KEY (team, command_id)
);
CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, jpeg BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS subscriptions (
    device_id TEXT PRIMARY KEY,
    team TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS day_boards (key TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS listing (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    listing_id TEXT NOT NULL,
    delivered INTEGER NOT NULL,
    attempts INTEGER NOT NULL,
    retry_at INTEGER NOT NULL
);
`;

const ISSUE_FAILURES: Record<IssueCode, Failure> = {
    invalidSetup: "invalid-request",
    invalidDate: "invalid-request",
    invalidBoundary: "invalid-request",
    staleFeed: "stale-feed",
    dateOutsideFeed: "date-outside-feed",
    unknownRoute: "unknown-transit",
    unknownStop: "unknown-transit",
    emptyGame: "empty-game",
};

type GameRow = {
    fingerprint: string;
    team_a: string;
    team_b: string;
    expires_at: number;
    noticed_round: number;
    state: string;
};

type ReceiptRow = {
    signature: string;
    photo_digest: string | null;
    revision: number;
};

type SubscriptionRow = {
    device_id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
};

type ListingRow = {
    listing_id: string;
    delivered: number;
    attempts: number;
    retry_at: number;
};

type Access = { team: TeamId; state: GameState; expiresAt: number };

type CreateInput = {
    fingerprint: string;
    digests: Record<TeamId, string>;
    setup: Setup;
    plan?: PlanInput;
    listing?: { id: string; name: string };
};

type Photo = { jpeg: ArrayBuffer; digest: string };

type CommandInput =
    | { command: Command; photo?: undefined }
    | { command: Extract<Command, { type: "answer" }>; photo: Photo };

export type Poll = { since: number; phase: Phase; plan?: number };

const otherTeam = (team: TeamId): TeamId => (team === "a" ? "b" : "a");

const issueFailure = (issues: readonly Issue[]): Failure =>
    ISSUE_FAILURES[issues[0]?.code ?? "invalidSetup"];

const parseState = (game: GameRow): GameState =>
    gameStateSchema.parse(JSON.parse(game.state));

function seekingNoticeDue(
    state: GameState,
    noticedRound: number,
    now: number,
): boolean {
    return (
        noticedRound < state.roundNumber && phaseAt(state, now) === "seeking"
    );
}

function moveNoticeDue({ round }: GameState, now: number): boolean {
    if (round.stage !== "active" || round.moveReminderSent) return false;
    const move = openMove(round);
    return !!move && now >= move.deadline;
}

function deadlineAhead(
    { round, roundNumber }: GameState,
    noticedRound: number,
    now: number,
): number {
    if (round.stage !== "active") return Infinity;
    const move = openMove(round);
    if (move && move.deadline > now) return move.deadline;
    const waiting = noticedRound < roundNumber && round.deadline > now;
    return waiting ? round.deadline : Infinity;
}

export class Game extends DurableObject<Env> {
    readonly #sql: SqlStorage;
    readonly #push: Promise<PushConfig | null>;
    #rules: { key: string | undefined; rules: RoundRules } | undefined;

    constructor(ctx: DurableObjectState, env: Env) {
        super(ctx, env);
        this.#sql = ctx.storage.sql;
        this.#push = parsePushConfig(env).then((result) =>
            result.ok ? result.config : null,
        );
    }

    async create({
        fingerprint,
        digests,
        setup,
        plan,
        listing,
    }: CreateInput): Promise<Outcome<"created" | "replayed">> {
        const push = await this.#push;
        const prior = this.#prior(fingerprint);
        if (prior) return prior;
        const catalog = await this.#catalog();
        if (!catalog) return fail("schedule-unavailable");
        const result = plan
            ? createPlan(catalog, setup, plan)
            : createBoard(catalog, setup);
        if (!result.ok) return fail(issueFailure(result.issues));
        const state: GameState = {
            ...createGame(),
            ...(listing && { publicName: listing.name }),
            ...("plan" in result && { plan: result.plan }),
        };
        const now = Date.now();
        const game: GameRow = {
            fingerprint,
            team_a: digests.a,
            team_b: digests.b,
            expires_at: now + GAME_LIFETIME_MS,
            noticed_round: 0,
            state: JSON.stringify(state),
        };
        const outcome = this.ctx.storage.transactionSync(() => {
            const raced = this.#prior(fingerprint);
            if (raced) return raced;
            this.#sql.exec(SCHEMA);
            this.#sql.exec(
                `INSERT INTO game (singleton, fingerprint, team_a, team_b, expires_at, noticed_round, state)
                 VALUES (1, ?, ?, ?, ?, ?, ?)`,
                game.fingerprint,
                game.team_a,
                game.team_b,
                game.expires_at,
                game.noticed_round,
                game.state,
            );
            if ("plan" in result) {
                for (const [key, board] of result.boards) {
                    this.#saveDayBoard(key, board);
                }
            } else {
                this.#sql.exec(
                    "INSERT INTO board (singleton, json) VALUES (1, ?)",
                    JSON.stringify(result.board),
                );
            }
            if (listing) {
                this.#sql.exec(
                    `INSERT INTO listing (singleton, listing_id, delivered, attempts, retry_at)
                     VALUES (1, ?, -1, 0, ?)`,
                    listing.id,
                    now,
                );
            }
            return ok<"created" | "replayed">("created");
        });
        if (outcome.ok && outcome.value === "created") {
            await this.#runDue(push, now);
        }
        return outcome;
    }

    async board(digest: string, key?: string): Promise<Outcome<string>> {
        const access = await this.#access(digest);
        if (!access.ok) return access;
        const { plan } = access.value.state;
        if (key !== undefined && !plan) return fail("no-plan");
        const json = this.#boardJson(key ?? plan?.current.key);
        return json === undefined ? fail("stale-plan") : ok(json);
    }

    async snapshot(digest: string, poll?: Poll): Promise<Outcome<PollResult>> {
        const push = await this.#push;
        const access = await this.#access(digest);
        if (!access.ok) return access;
        const { team, state } = access.value;
        const now = Date.now();
        // A poll can beat the alarm, even when the seeker's view is unchanged.
        // Run the same storage-backed check before returning an unchanged poll.
        if (moveNoticeDue(state, now)) {
            this.ctx.waitUntil(this.#runDue(push, now));
        }
        if (
            poll &&
            poll.since === visibleRevision(resumeMove(state, now), team) &&
            poll.phase === phaseAt(state, now) &&
            (poll.plan === undefined || poll.plan === state.plan?.version)
        ) {
            return ok({ unchanged: true, serverNow: now });
        }
        return ok(this.#snapshot(access.value, now, push));
    }

    async command(
        digest: string,
        input: CommandInput,
    ): Promise<Outcome<Snapshot>> {
        const push = await this.#push;
        const access = await this.#access(digest);
        if (!access.ok) return access;
        const { plan } = access.value.state;
        const { command } = input;
        const result = this.#apply(digest, input, push);
        const unchecked = !result.ok && result.failure === "unchecked-day";
        if (!unchecked || !plan) return result;
        let checkedDay: Outcome<Board>;
        if (command.type === "save-day") {
            checkedDay = await this.#prepareDay(plan, command);
        } else if (command.type === "start") {
            checkedDay = await this.#confirmDay(plan, command.dayKey);
        } else {
            return result;
        }
        return this.#apply(digest, input, push, checkedDay);
    }

    /** Stays synchronous so that no other command can land between reading the game and saving it. */
    #apply(
        digest: string,
        input: CommandInput,
        push: PushConfig | null,
        checkedDay?: Outcome<Board>,
    ): Outcome<Snapshot> {
        const access = this.#read(digest);
        if (!access.ok) return access;
        const { team } = access.value;
        const { command } = input;
        const now = Date.now();
        const state = this.#resumeMove(access.value.state, now, push);
        const photoDigest = input.photo?.digest ?? null;

        const receipt = this.#sql
            .exec<ReceiptRow>(
                "SELECT signature, photo_digest, revision FROM receipts WHERE team = ? AND command_id = ?",
                team,
                command.id,
            )
            .toArray()[0];
        if (receipt) {
            const status = checkDuplicate(
                { commandId: command.id, ...receipt },
                team,
                command,
            );
            return status === "duplicate" &&
                receipt.photo_digest === photoDigest
                ? ok(this.#snapshot(access.value, now, push))
                : fail("command-id-reused");
        }

        const board =
            command.type === "save-day" && checkedDay?.ok
                ? checkedDay.value
                : undefined;
        const decision = decide({
            rules: { ...this.#roundRules(state), dayBoard: board },
            state,
            team,
            command,
            now,
        });
        if (!decision.ok) {
            const { reason } = decision;
            return reason === "unchecked-day" && checkedDay?.ok === false
                ? checkedDay
                : fail(reason);
        }
        const next = decision.state;
        if (command.type === "start" && next.plan && !checkedDay?.ok) {
            return checkedDay ?? fail("unchecked-day");
        }

        this.ctx.storage.transactionSync(() => {
            this.#sql.exec("UPDATE game SET state = ?", JSON.stringify(next));
            this.#sql.exec(
                "INSERT INTO receipts (team, command_id, signature, photo_digest, revision) VALUES (?, ?, ?, ?, ?)",
                team,
                command.id,
                decision.receipt.signature,
                photoDigest,
                decision.receipt.revision,
            );
            if (input.photo) {
                this.#sql.exec(
                    "INSERT INTO photos (id, jpeg) VALUES (?, ?)",
                    photoId(state.roundNumber, input.command.questionSeq),
                    input.photo.jpeg,
                );
            }
            if (next.plan && next.plan !== state.plan) {
                this.#keepDayBoards(next.plan, board);
            }
            if (
                next.publicName !== undefined &&
                publicStatus(next).sequence !== publicStatus(state).sequence
            ) {
                this.#sql.exec(
                    "UPDATE listing SET attempts = 0, retry_at = ?",
                    now,
                );
            }
        });

        if (command.type === "ask") {
            this.#notify(push, next.hidingTeam, "question");
        } else if (command.type === "move") {
            this.#notify(push, otherTeam(next.hidingTeam), "move");
        } else if (
            command.type === "lock" &&
            state.round.stage === "active" &&
            state.round.leftStationId &&
            next.round.stage === "active" &&
            !openMove(next.round)
        ) {
            this.#notify(push, otherTeam(next.hidingTeam), "move-over");
        } else if (command.type === "answer") {
            this.#notify(push, otherTeam(next.hidingTeam), "answer");
        }
        this.ctx.waitUntil(this.#runDue(push, now));
        return ok(this.#snapshot({ ...access.value, state: next }, now, push));
    }

    async photo(digest: string, id: string): Promise<Outcome<ArrayBuffer>> {
        const access = await this.#access(digest);
        if (!access.ok) return access;
        const row = this.#sql
            .exec<{
                jpeg: ArrayBuffer;
            }>("SELECT jpeg FROM photos WHERE id = ?", id)
            .toArray()[0];
        return row ? ok(row.jpeg) : fail("not-found");
    }

    async subscribe(
        digest: string,
        deviceId: string,
        subscription: StoredPushSubscription,
    ): Promise<Outcome<null>> {
        const access = await this.#access(digest);
        if (!access.ok) return access;
        const { team } = access.value;
        this.ctx.storage.transactionSync(() => {
            this.#sql.exec(
                "DELETE FROM subscriptions WHERE device_id = ? OR endpoint = ?",
                deviceId,
                subscription.endpoint,
            );
            this.#sql.exec(
                "INSERT INTO subscriptions (device_id, team, endpoint, p256dh, auth, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                deviceId,
                team,
                subscription.endpoint,
                subscription.keys.p256dh,
                subscription.keys.auth,
                Date.now(),
            );
            this.#sql.exec(
                `DELETE FROM subscriptions WHERE team = ? AND device_id NOT IN (
                    SELECT device_id FROM subscriptions WHERE team = ?
                    ORDER BY updated_at DESC, rowid DESC LIMIT ?
                )`,
                team,
                team,
                MAX_DEVICES_PER_TEAM,
            );
        });
        return ok(null);
    }

    async unsubscribe(
        digest: string,
        deviceId: string,
    ): Promise<Outcome<null>> {
        const access = await this.#access(digest);
        if (!access.ok) return access;
        this.#sql.exec(
            "DELETE FROM subscriptions WHERE team = ? AND device_id = ?",
            access.value.team,
            deviceId,
        );
        return ok(null);
    }

    async alarm(): Promise<void> {
        const push = await this.#push;
        const game = this.#game();
        if (!game) return;
        const now = Date.now();
        if (now >= game.expires_at) {
            await this.#expire();
            return;
        }
        await this.#runDue(push, now);
    }

    #resumeMove(
        state: GameState,
        now: number,
        push: PushConfig | null,
    ): GameState {
        const resumed = resumeMove(state, now);
        if (resumed !== state) {
            this.#sql.exec(
                "UPDATE game SET state = ?",
                JSON.stringify(resumed),
            );
            this.#notify(push, otherTeam(state.hidingTeam), "move-over");
        }
        return resumed;
    }

    #runDue(push: PushConfig | null, now: number): Promise<void> {
        const game = this.#game();
        if (!game) return Promise.resolve();
        const state = this.#resumeMove(parseState(game), now, push);
        const { round } = state;
        if (moveNoticeDue(state, now)) {
            this.#sql.exec(
                "UPDATE game SET state = ?",
                JSON.stringify({
                    ...state,
                    round: { ...round, moveReminderSent: true },
                }),
            );
            this.#notify(push, state.hidingTeam, "move-due");
        }
        let noticed = game.noticed_round;
        if (seekingNoticeDue(state, noticed, now)) {
            noticed = state.roundNumber;
            this.#sql.exec("UPDATE game SET noticed_round = ?", noticed);
            this.#notify(push, otherTeam(state.hidingTeam), "hiding-over");
        }
        return this.ctx.storage.setAlarm(
            Math.min(
                game.expires_at,
                deadlineAhead(state, noticed, now),
                this.#publishDue(game, state, now),
            ),
        );
    }

    #publishDue(game: GameRow, state: GameState, now: number): number {
        const { publicName: name } = state;
        if (name === undefined) return Infinity;
        const listing = this.#sql
            .exec<ListingRow>(
                "SELECT listing_id, delivered, attempts, retry_at FROM listing",
            )
            .one();
        const { status, sequence } = publicStatus(state);
        if (listing.delivered >= sequence) return Infinity;
        if (listing.retry_at > now) return listing.retry_at;
        const retryAt = now + retryDelay(listing.attempts);
        this.#sql.exec(
            "UPDATE listing SET attempts = attempts + 1, retry_at = ?",
            retryAt,
        );
        this.ctx.waitUntil(
            this.#publish({
                listingId: listing.listing_id,
                name,
                status,
                sequence,
                expiresAt: game.expires_at,
            }),
        );
        return retryAt;
    }

    async #publish(update: ListingUpdate): Promise<void> {
        try {
            await this.env.DIRECTORY.getByName(DIRECTORY_NAME).publish(update);
        } catch {
            return;
        }
        const push = await this.#push;
        if (!this.#hasTable("listing")) return;
        this.#sql.exec(
            "UPDATE listing SET delivered = MAX(delivered, ?)",
            update.sequence,
        );
        await this.#runDue(push, Date.now());
    }

    #hasTable(name: string): boolean {
        return (
            this.#sql
                .exec(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
                    name,
                )
                .toArray().length > 0
        );
    }

    #game(): GameRow | undefined {
        if (!this.#hasTable("game")) return undefined;
        return this.#sql
            .exec<GameRow>(
                "SELECT fingerprint, team_a, team_b, expires_at, noticed_round, state FROM game",
            )
            .toArray()[0];
    }

    #tombstoned(): boolean {
        return this.#hasTable("expired");
    }

    #prior(fingerprint: string): Outcome<"created" | "replayed"> | null {
        if (this.#tombstoned()) return fail("game-expired");
        const game = this.#game();
        if (!game) return null;
        if (Date.now() >= game.expires_at) return fail("game-expired");
        return game.fingerprint === fingerprint
            ? ok("replayed")
            : fail("game-exists");
    }

    async #access(digest: string): Promise<Outcome<Access>> {
        const game = this.#game();
        if (game && Date.now() >= game.expires_at) await this.#expire();
        return this.#read(digest);
    }

    #read(digest: string): Outcome<Access> {
        const game = this.#game();
        if (!game) {
            return fail(this.#tombstoned() ? "game-expired" : "game-not-found");
        }
        if (Date.now() >= game.expires_at) return fail("game-expired");
        const team =
            digest === game.team_a ? "a" : digest === game.team_b ? "b" : null;
        if (!team) return fail("forbidden");
        return ok({
            team,
            state: parseState(game),
            expiresAt: game.expires_at,
        });
    }

    async #expire(): Promise<void> {
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
        this.#rules = undefined;
        this.#sql.exec(
            "CREATE TABLE IF NOT EXISTS expired (at INTEGER NOT NULL)",
        );
        this.#sql.exec("INSERT INTO expired (at) VALUES (?)", Date.now());
    }

    async #catalog(): Promise<Catalog | null> {
        try {
            const response = await this.env.ASSETS.fetch(CATALOG_URL);
            if (!response.ok) return null;
            return parseCatalog(await response.json());
        } catch {
            return null;
        }
    }

    async #prepareDay(
        { template, suggestion }: GamePlan,
        { day, feedVersion }: Extract<Command, { type: "save-day" }>,
    ): Promise<Outcome<Board>> {
        const catalog = await this.#catalog();
        if (!catalog) return fail("schedule-unavailable");
        if (feedVersion !== catalog.feedVersion) return fail("stale-schedule");
        const result = createDayBoard(catalog, template, day, suggestion);
        return result.ok ? ok(result.board) : fail(issueFailure(result.issues));
    }

    async #confirmDay(
        plan: GamePlan,
        key: string | undefined,
    ): Promise<Outcome<Board>> {
        // An edit can delete this board while the schedule loads.
        const saved = this.#savedBoard(key);
        const catalog = await this.#catalog();
        if (!catalog) return fail("schedule-unavailable");
        return isDayCurrent(catalog, plan, saved)
            ? ok(saved)
            : fail("changed-day");
    }

    #saveDayBoard(key: string, board: Board): void {
        this.#sql.exec(
            "INSERT INTO day_boards (key, json) VALUES (?, ?)",
            key,
            JSON.stringify(board),
        );
    }

    #keepDayBoards({ days, current }: GamePlan, saved?: Board): void {
        const added = days.find((day) => day.date === saved?.setup.date);
        if (added && saved) this.#saveDayBoard(added.key, saved);
        this.#sql.exec(
            "DELETE FROM day_boards WHERE key NOT IN (SELECT value FROM json_each(?))",
            JSON.stringify([current, ...days].map((day) => day.key)),
        );
    }

    #boardJson(key: string | undefined): string | undefined {
        const rows =
            key === undefined
                ? this.#sql.exec<{ json: string }>("SELECT json FROM board")
                : this.#sql.exec<{ json: string }>(
                      "SELECT json FROM day_boards WHERE key = ?",
                      key,
                  );
        return rows.toArray()[0]?.json;
    }

    #savedBoard(key: string | undefined): Board {
        const json = this.#boardJson(key);
        if (json === undefined) throw new Error("The board is missing");
        return parseBoard(JSON.parse(json));
    }

    #roundRules({ plan }: GameState): RoundRules {
        const key = plan?.current.key;
        if (!this.#rules || this.#rules.key !== key) {
            const board = this.#savedBoard(key);
            this.#rules = {
                key,
                rules: {
                    size: board.setup.size,
                    hidingMinutes: board.setup.hidingMinutes,
                    radiusMiles: board.setup.radiusMiles,
                    eligibleStopIds: new Set(
                        board.stops.map((stop) => stop.id),
                    ),
                },
            };
        }
        return this.#rules.rules;
    }

    #snapshot(
        { team, state, expiresAt }: Access,
        now: number,
        push: PushConfig | null,
    ): Snapshot {
        const view = projectView(state, team, now);
        return {
            view: state.plan ? { ...view, expiresAt } : view,
            photoIds: this.#sql
                .exec<{ id: string }>("SELECT id FROM photos ORDER BY rowid")
                .toArray()
                .map((row) => row.id),
            applicationServerKey: push?.applicationServerKey ?? null,
        };
    }

    #notify(push: PushConfig | null, team: TeamId, notice: PushNotice): void {
        if (!push) return;
        const rows = this.#sql
            .exec<SubscriptionRow>(
                "SELECT device_id, endpoint, p256dh, auth FROM subscriptions WHERE team = ?",
                team,
            )
            .toArray();
        this.ctx.waitUntil(
            Promise.all(
                rows.map(async ({ device_id, endpoint, p256dh, auth }) => {
                    const result = await sendPush(
                        push,
                        {
                            deviceId: device_id,
                            endpoint,
                            keys: { p256dh, auth },
                        },
                        notice,
                    );
                    if (result === "expired") {
                        this.#sql.exec(
                            "DELETE FROM subscriptions WHERE device_id = ? AND endpoint = ?",
                            device_id,
                            endpoint,
                        );
                    }
                }),
            ),
        );
    }
}
