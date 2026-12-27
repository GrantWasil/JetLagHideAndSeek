import {
    type Action,
    type Invite,
    photoIdSchema,
    type PollResult,
    type Snapshot,
} from "@/live/api";
import type { Board } from "@/live/board";
import {
    type Ending,
    ending,
    type Failure,
    failureText,
    type GameApi,
} from "@/live/client";
import { openMove, type TeamView } from "@/live/protocol";
import { STALE_REVIEW } from "@/live/session/confirm";
import {
    type BoardKey,
    boardKey,
    type ClockSample,
    merge,
    POLL_MS,
    pollFor,
    retryDelay,
    serverTime,
} from "@/live/session/view";

export type Link = "online" | "checking" | "offline" | "unreachable";

export type SessionState =
    | { stage: "joining"; link: Link; problem?: string }
    | {
          stage: "ready";
          board: Board;
          snapshot: Snapshot;
          link: Link;
      }
    | { stage: "ended"; status: Ending; message: string };

export type SendOutcome =
    | { kind: "done" }
    | { kind: "retry"; message: string }
    | { kind: "failed"; message: string };

export interface Environment {
    api: GameApi;
    monotonic(): number;
    setTimer(run: () => void, ms: number): () => void;
    visible(): boolean;
}

export function browserEnvironment(api: GameApi): Environment {
    return {
        api,
        monotonic: () => performance.now(),
        setTimer(run, ms) {
            const timer = setTimeout(run, ms);
            return () => clearTimeout(timer);
        },
        visible: () => document.visibilityState === "visible",
    };
}

const DEADLINE_GRACE_MS = 300;
const AWAY_MS = 2 * POLL_MS;
const MAX_STALE_KEYS = 3;
const CLOSED = "This game is no longer open on this phone.";

type CatchUp = {
    key: BoardKey;
    request: AbortController | null;
    failures: number;
    staleKeys: number;
};

export class GameSession {
    readonly invite: Invite;
    #env: Environment;
    #state: SessionState = { stage: "joining", link: "checking" };
    #listeners = new Set<() => void>();
    #latest: Snapshot | null = null;
    #boards = new Map<BoardKey, Board>();
    #catchUp: CatchUp | null = null;
    #unconfirmed: string | null = null;
    #clock: ClockSample | null = null;
    #syncedAt: number | null = null;
    #failures = 0;
    #requested = 0;
    #reported = 0;
    #busy = false;
    #again = false;
    #stopped = false;
    #hiddenAt: number | null = null;
    #cancelPoll = () => {};
    #cancelDeadline = () => {};
    #abort = new AbortController();

    constructor(invite: Invite, env: Environment) {
        this.invite = invite;
        this.#env = env;
    }

    subscribe = (listener: () => void): (() => void) => {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    };

    getState = (): SessionState => this.#state;

    serverNow(): number | null {
        return this.#clock && serverTime(this.#clock, this.#env.monotonic());
    }

    syncedAt(): number | null {
        return this.#syncedAt;
    }

    latestView(): TeamView | null {
        return this.#latest?.view ?? null;
    }

    start(): void {
        void this.#sync();
    }

    stop(): void {
        this.#stopped = true;
        this.#halt();
    }

    refresh(): void {
        if (this.#over) return;
        if (this.#busy) {
            this.#again = true;
            return;
        }
        void this.#sync();
    }

    hidden(): void {
        this.#hiddenAt = this.#env.monotonic();
        this.#cancelPoll();
    }

    shown(): void {
        const away =
            this.#hiddenAt !== null &&
            this.#env.monotonic() - this.#hiddenAt > AWAY_MS;
        this.#hiddenAt = null;
        if (away) this.#setLink("checking");
        this.refresh();
    }

    wentOffline(): void {
        this.#setLink("offline");
    }

    async send(action: Action): Promise<SendOutcome> {
        if (this.#state.stage !== "ready" || this.#stopped) {
            return { kind: "failed", message: CLOSED };
        }
        const { id } = action.command;
        if (this.#catchUp && id !== this.#unconfirmed) {
            return { kind: "failed", message: STALE_REVIEW };
        }
        const result = await this.#env.api.command(this.invite, action);
        if (this.#stopped) return { kind: "failed", message: CLOSED };
        if (result.ok) {
            this.#receive(++this.#requested, result.at, result.value);
            return { kind: "done" };
        }
        const { failure } = result;
        if (this.#end(failure)) {
            return { kind: "failed", message: failureText(failure) };
        }
        if (failure.kind === "rejected") {
            if (failure.status === 409) this.refresh();
            return { kind: "failed", message: failure.message };
        }
        if (failure.kind === "offline") this.#setLink("offline");
        this.#unconfirmed = id;
        return { kind: "retry", message: failureText(failure) };
    }

    loadDayBoard = async (key: string, signal: AbortSignal): Promise<Board> => {
        const saved = this.#boards.get(key);
        if (saved) return saved;
        const result = await this.#env.api.board(this.invite, signal, key);
        if (!result.ok) throw new Error("The saved stops didn’t load.");
        return result.value;
    };

    async loadPhoto(id: string): Promise<Blob> {
        if (!photoIdSchema.safeParse(id).success) {
            throw new Error("That photo is not part of this game.");
        }
        const result = await this.#env.api.photo(this.invite, id);
        if (result.ok) return result.value;
        switch (result.failure.kind) {
            case "rejected":
                throw new Error("That photo is not available.");
            case "offline":
                throw new Error(
                    "You're offline. Try again when you reconnect.",
                );
            default:
                throw new Error("The photo didn't load. Try again.");
        }
    }

    #emit(state: SessionState): void {
        this.#state = state;
        for (const listener of this.#listeners) listener();
    }

    #setLink(link: Link): void {
        const state = this.#state;
        if (state.stage !== "ended" && state.link !== link) {
            this.#emit({ ...state, link });
        }
    }

    get #over(): boolean {
        return this.#stopped || this.#state.stage === "ended";
    }

    #halt(): void {
        this.#abort.abort();
        this.#catchUp?.request?.abort();
        this.#cancelPoll();
        this.#cancelDeadline();
    }

    #end(failure: Failure): boolean {
        const status = ending(failure);
        if (status === null || failure.kind !== "rejected") return false;
        this.#halt();
        this.#emit({ stage: "ended", status, message: failure.message });
        return true;
    }

    #lost(failure: Failure): void {
        const offline = failure.kind === "offline";
        const link = offline ? "offline" : "unreachable";
        if (this.#state.stage !== "joining") {
            this.#setLink(link);
            return;
        }
        this.#emit({
            stage: "joining",
            link,
            problem: offline
                ? "You're offline. The game opens when you reconnect."
                : "The game didn't load. Trying again.",
        });
    }

    #reached(seq: number): void {
        this.#reported = Math.max(this.#reported, seq);
        this.#failures = 0;
    }

    #failed(seq: number, failure: Failure): void {
        if (seq < this.#reported) return;
        this.#reported = seq;
        this.#failures++;
        this.#lost(failure);
    }

    #receive(seq: number, at: number, result: PollResult): void {
        if (this.#over) return;
        const snapshot = "unchanged" in result ? null : result;
        const known = this.latestView();
        if (snapshot && known && snapshot.view.team !== known.team) {
            this.#failed(seq, { kind: "invalid" });
            return;
        }
        const { serverNow } = "unchanged" in result ? result : result.view;
        if (!this.#clock || serverNow > this.#clock.serverNow) {
            this.#clock = { serverNow, at };
        }
        if (snapshot) this.#latest = merge(this.#latest, snapshot);
        this.#reached(seq);
        this.#publish("online");
        this.#watchDeadline();
    }

    #publish(link: Link): void {
        const snapshot = this.#latest;
        if (!snapshot) return;
        const key = boardKey(snapshot.view);
        const board = this.#boards.get(key);
        if (!board) {
            void this.#loadBoard(key);
            this.#setLink("checking");
            return;
        }
        this.#catchUp?.request?.abort();
        this.#catchUp = null;
        this.#syncedAt = this.#clock?.serverNow ?? null;
        this.#forgetOldBoards(snapshot.view);
        const state = this.#state;
        if (
            state.stage !== "ready" ||
            state.snapshot !== snapshot ||
            state.link !== link
        ) {
            this.#emit({ stage: "ready", board, snapshot, link });
        }
    }

    #forgetOldBoards({ plan }: TeamView): void {
        if (!plan) return;
        const planned = new Set<BoardKey>(
            [plan.current, ...plan.days].map((day) => day.key),
        );
        for (const key of this.#boards.keys()) {
            if (!planned.has(key)) this.#boards.delete(key);
        }
    }

    async #loadBoard(key: BoardKey): Promise<void> {
        const previous = this.#catchUp;
        const same = previous !== null && previous.key === key;
        if (same && previous.request) return;
        previous?.request?.abort();
        const request = new AbortController();
        const catchUp: CatchUp = {
            key,
            request,
            failures: same ? previous.failures : 0,
            staleKeys: previous?.staleKeys ?? 0,
        };
        this.#catchUp = catchUp;
        const result = await this.#env.api.board(
            this.invite,
            request.signal,
            key,
        );
        if (this.#over || this.#catchUp !== catchUp) return;
        catchUp.request = null;
        if (result.ok) {
            this.#boards.set(key, result.value);
            this.#reached(++this.#requested);
            this.#publish(this.#busy ? "checking" : "online");
            this.#schedule();
            return;
        }
        const { failure } = result;
        if (this.#end(failure)) return;
        if (
            failure.kind === "rejected" &&
            failure.status === 409 &&
            catchUp.staleKeys < MAX_STALE_KEYS
        ) {
            catchUp.staleKeys++;
            this.refresh();
            return;
        }
        catchUp.failures++;
        this.#lost(failure);
        this.#schedule();
    }

    async #sync(): Promise<void> {
        this.#cancelPoll();
        this.#busy = true;
        const seq = ++this.#requested;
        const known = this.latestView();
        const result = await this.#env.api.snapshot(
            this.invite,
            known ? pollFor(known) : undefined,
            this.#abort.signal,
        );
        this.#busy = false;
        if (this.#over) return;
        if (result.ok) this.#receive(seq, result.at, result.value);
        else if (this.#end(result.failure)) return;
        else this.#failed(seq, result.failure);
        if (this.#again) {
            this.#again = false;
            void this.#sync();
            return;
        }
        this.#schedule();
    }

    #schedule(): void {
        this.#cancelPoll();
        if (this.#stopped || !this.#env.visible()) return;
        const failures = Math.max(this.#failures, this.#catchUp?.failures ?? 0);
        this.#cancelPoll = this.#env.setTimer(
            () => this.refresh(),
            retryDelay(failures),
        );
    }

    #watchDeadline(): void {
        this.#cancelDeadline();
        const view = this.latestView();
        const now = this.serverNow();
        if (!view || now === null) return;
        const deadline =
            view.phase === "hiding" ? view.deadline : openMove(view)?.deadline;
        if (deadline === undefined || now > deadline) {
            return;
        }
        this.#cancelDeadline = this.#env.setTimer(
            () => this.refresh(),
            deadline - now + DEADLINE_GRACE_MS,
        );
    }
}
