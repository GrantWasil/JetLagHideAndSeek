import {
    type DirectoryPage,
    directorySchema,
    type Listing,
} from "@/live/directory";
import { retryDelay } from "@/live/session/view";

const REFRESH_MS = 30_000;
const TIMEOUT_MS = 10_000;

export async function fetchDirectory(
    after: string | null,
): Promise<DirectoryPage> {
    const query = after === null ? "" : `?after=${encodeURIComponent(after)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const response = await fetch(`/api/directory${query}`, {
            cache: "no-store",
            credentials: "omit",
            redirect: "error",
            signal: controller.signal,
        });
        if (!response.ok) throw new Error("The games list is unavailable");
        return directorySchema.parse(await response.json());
    } finally {
        clearTimeout(timer);
    }
}

export interface FeedState {
    /** Null until a load succeeds. */
    listings: Listing[] | null;
    more: boolean;
    /** The player asked for the load in progress. */
    waiting: boolean;
    failed: boolean;
}

export interface FeedEnvironment {
    page(after: string | null): Promise<DirectoryPage>;
    setTimer(run: () => void, ms: number): () => void;
    visible(): boolean;
}

/** Keeps the public list current while the page is visible. */
export class DirectoryFeed {
    #env: FeedEnvironment;
    #state: FeedState = {
        listings: null,
        more: false,
        waiting: true,
        failed: false,
    };
    #listeners = new Set<() => void>();
    #pages = 1;
    #failures = 0;
    #busy = false;
    #stopped = false;
    #cancelTimer = () => {};

    constructor(env: FeedEnvironment) {
        this.#env = env;
    }

    subscribe = (listener: () => void): (() => void) => {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    };

    getState = (): FeedState => this.#state;

    start(): void {
        this.#stopped = false;
        this.refresh();
    }

    stop(): void {
        this.#stopped = true;
        this.#cancelTimer();
    }

    refresh(): void {
        if (!this.#busy && !this.#stopped) void this.#load();
    }

    reload(): void {
        this.#emit({ ...this.#state, waiting: true });
        this.refresh();
    }

    showMore(): void {
        this.#pages++;
        this.reload();
    }

    #emit(state: FeedState): void {
        this.#state = state;
        for (const listener of this.#listeners) listener();
    }

    async #load(): Promise<void> {
        this.#busy = true;
        this.#cancelTimer();
        try {
            const listings: Listing[] = [];
            let next: string | null = null;
            for (let page = 0; page < this.#pages; page++) {
                const result: DirectoryPage = await this.#env.page(next);
                listings.push(...result.games);
                next = result.next;
                if (next === null) break;
            }
            this.#failures = 0;
            this.#emit({
                listings,
                more: next !== null,
                waiting: false,
                failed: false,
            });
        } catch {
            this.#failures++;
            this.#emit({ ...this.#state, waiting: false, failed: true });
        }
        this.#busy = false;
        if (this.#stopped || !this.#env.visible()) return;
        this.#cancelTimer = this.#env.setTimer(
            () => this.refresh(),
            this.#failures === 0 ? REFRESH_MS : retryDelay(this.#failures),
        );
    }
}
