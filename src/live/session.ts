import {
    type Action,
    type Invite,
    photoIdSchema,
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
import type { TeamId } from "@/live/protocol";
import {
    arrival,
    type ClockSample,
    merge,
    POLL_MS,
    retryDelay,
    serverTime,
} from "@/live/session/view";

export type Link = "online" | "checking" | "offline" | "unreachable";

export type Notice = { id: number; text: string };

export type SessionState =
    | { stage: "joining"; link: Link; problem?: string }
    | {
          stage: "ready";
          board: Board;
          snapshot: Snapshot;
          link: Link;
          notice?: Notice;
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
const CLOSED = "This game is no longer open on this phone.";

export class GameSession {
    readonly invite: Invite;
    #env: Environment;
    #state: SessionState = { stage: "joining", link: "checking" };
    #listeners = new Set<() => void>();
    #board: Board | null = null;
    #team: TeamId | null = null;
    #clock: ClockSample | null = null;
    #baseline: Snapshot | null = null;
    #sending = 0;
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
    #notices = 0;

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
        return this.#clock?.serverNow ?? null;
    }

    start(): void {
        void this.#join();
    }

    stop(): void {
        this.#stopped = true;
        this.#abort.abort();
        this.#cancelPoll();
        this.#cancelDeadline();
    }

    refresh(): void {
        if (this.#stopped) return;
        if (this.#busy) {
            this.#again = true;
            return;
        }
        if (this.#state.stage === "joining") void this.#join();
        else if (this.#state.stage === "ready") void this.#poll();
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

    dismissNotice(): void {
        const state = this.#state;
        if (state.stage === "ready" && state.notice) {
            this.#emit({ ...state, notice: undefined });
        }
    }

    async send(action: Action): Promise<SendOutcome> {
        if (this.#state.stage !== "ready" || this.#stopped) {
            return { kind: "failed", message: CLOSED };
        }
        this.#sending++;
        const result = await this.#env.api.command(this.invite, action);
        this.#sending--;
        if (this.#stopped) return { kind: "failed", message: CLOSED };
        if (result.ok) {
            this.#succeeded(
                ++this.#requested,
                result.at,
                result.value.view.serverNow,
            );
            this.#apply(result.value, true);
            return { kind: "done" };
        }
        const { failure } = result;
        if (this.#end(failure)) {
            return { kind: "failed", message: failureText(failure) };
        }
        this.#announceSinceBaseline();
        if (failure.kind === "rejected") {
            if (failure.status === 409) this.refresh();
            return { kind: "failed", message: failure.message };
        }
        if (failure.kind === "offline") this.#setLink("offline");
        return { kind: "retry", message: failureText(failure) };
    }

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

    #end(failure: Failure): boolean {
        const status = ending(failure);
        if (status === null || failure.kind !== "rejected") return false;
        this.#cancelPoll();
        this.#cancelDeadline();
        this.#emit({ stage: "ended", status, message: failure.message });
        return true;
    }

    #succeeded(seq: number, at: number, serverNow: number): void {
        if (!this.#clock || serverNow > this.#clock.serverNow) {
            this.#clock = { serverNow, at };
        }
        if (seq < this.#reported) return;
        this.#reported = seq;
        this.#failures = 0;
        this.#setLink("online");
    }

    #failed(seq: number, failure: Failure): void {
        if (seq < this.#reported) return;
        this.#reported = seq;
        this.#failures++;
        this.#setLink(failure.kind === "offline" ? "offline" : "unreachable");
    }

    async #join(): Promise<void> {
        this.#busy = true;
        const seq = ++this.#requested;
        const signal = this.#abort.signal;
        const known = this.#board;
        const [board, snapshot] = await Promise.all([
            known
                ? { ok: true as const, value: known, at: 0 }
                : this.#env.api.board(this.invite, signal),
            this.#env.api.snapshot(this.invite, undefined, signal),
        ]);
        this.#busy = false;
        if (this.#stopped) return;
        if (board.ok) this.#board = board.value;
        if (!board.ok || !snapshot.ok || "unchanged" in snapshot.value) {
            const failure: Failure = !board.ok
                ? board.failure
                : !snapshot.ok
                  ? snapshot.failure
                  : { kind: "invalid" };
            if (this.#end(failure)) return;
            this.#failed(seq, failure);
            this.#emit({
                stage: "joining",
                link: failure.kind === "offline" ? "offline" : "unreachable",
                problem:
                    failure.kind === "offline"
                        ? "You're offline. The game opens when you reconnect."
                        : "The game didn't load. Trying again.",
            });
            if (this.#again) {
                this.#again = false;
                void this.#join();
                return;
            }
            this.#schedule(retryDelay(this.#failures));
            return;
        }
        this.#team = snapshot.value.view.team;
        this.#succeeded(seq, snapshot.at, snapshot.value.view.serverNow);
        this.#baseline = snapshot.value;
        this.#emit({
            stage: "ready",
            board: board.value,
            snapshot: snapshot.value,
            link: "online",
        });
        this.#again = false;
        this.#afterSync();
    }

    async #poll(): Promise<void> {
        const state = this.#state;
        if (state.stage !== "ready") return;
        this.#cancelPoll();
        this.#busy = true;
        const seq = ++this.#requested;
        const { view } = state.snapshot;
        const result = await this.#env.api.snapshot(
            this.invite,
            { since: view.revision, phase: view.phase },
            this.#abort.signal,
        );
        this.#busy = false;
        if (this.#stopped) return;
        if (!result.ok) {
            if (!this.#end(result.failure)) this.#failed(seq, result.failure);
        } else if ("unchanged" in result.value) {
            this.#succeeded(seq, result.at, result.value.serverNow);
        } else if (result.value.view.team !== this.#team) {
            this.#failed(seq, { kind: "invalid" });
        } else {
            this.#succeeded(seq, result.at, result.value.view.serverNow);
            this.#apply(result.value, false);
        }
        if (this.#state.stage !== "ready") return;
        if (this.#again) {
            this.#again = false;
            void this.#poll();
            return;
        }
        this.#afterSync();
    }

    #apply(snapshot: Snapshot, own: boolean): void {
        const state = this.#state;
        if (state.stage !== "ready" || snapshot.view.team !== this.#team) {
            return;
        }
        const next = merge(state.snapshot, snapshot);
        let { notice } = state;
        if (this.#sending === 0) {
            const before = own ? snapshot : this.#baseline;
            const text = before && arrival(before.view, next.view);
            if (text) notice = { id: ++this.#notices, text };
            else if (own) notice = undefined;
            this.#baseline = next;
        }
        if (next !== state.snapshot || notice !== state.notice) {
            this.#emit({ ...state, snapshot: next, notice });
        }
        this.#watchDeadline();
    }

    #announceSinceBaseline(): void {
        const state = this.#state;
        if (state.stage !== "ready" || !this.#baseline) return;
        const text = arrival(this.#baseline.view, state.snapshot.view);
        this.#baseline = state.snapshot;
        if (text) {
            this.#emit({ ...state, notice: { id: ++this.#notices, text } });
        }
    }

    #afterSync(): void {
        this.#watchDeadline();
        this.#schedule(
            this.#failures === 0 ? POLL_MS : retryDelay(this.#failures),
        );
    }

    #schedule(delay: number): void {
        this.#cancelPoll();
        if (this.#stopped || !this.#env.visible()) return;
        this.#cancelPoll = this.#env.setTimer(() => this.refresh(), delay);
    }

    #watchDeadline(): void {
        this.#cancelDeadline();
        const state = this.#state;
        const now = this.serverNow();
        if (state.stage !== "ready" || now === null) return;
        const { phase, deadline } = state.snapshot.view;
        if (phase !== "hiding" || deadline === undefined || now > deadline) {
            return;
        }
        this.#cancelDeadline = this.#env.setTimer(
            () => this.refresh(),
            deadline - now + DEADLINE_GRACE_MS,
        );
    }
}
