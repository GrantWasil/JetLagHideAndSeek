import type { Review } from "@/live/screen";

export type Outcome =
    | { kind: "done" }
    | { kind: "retry"; message: string }
    | { kind: "failed"; message: string };

export interface Operation {
    review: Review;
    run(): Promise<Outcome>;
    stale?(): boolean;
    problem?: string;
}

export type Dialog =
    | { stage: "review"; review: Review }
    | { stage: "sending"; review: Review }
    | { stage: "retry"; review: Review; message: string }
    | { stage: "failed"; review: Review; message: string };

export const STALE_REVIEW =
    "The game changed while you were reviewing, so nothing was sent. Check the latest game and try again if it still applies.";
export const CHANGED_AFTER_SEND =
    "The game changed after you sent this. Try again to check whether it went through. It won't happen twice.";
const UNCONFIRMED =
    "We couldn't confirm that it went through. Trying again won't repeat it.";

export class Confirmer {
    #dialog: Dialog | null = null;
    #op: Operation | null = null;
    #resolve: ((confirmed: boolean) => void) | null = null;
    #listeners = new Set<() => void>();

    subscribe = (listener: () => void): (() => void) => {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    };

    getState = (): Dialog | null => this.#dialog;

    ask(
        op: Operation,
        { now = false }: { now?: boolean } = {},
    ): Promise<boolean> {
        if (this.#op) return Promise.resolve(false);
        this.#op = op;
        const promise = new Promise<boolean>((resolve) => {
            this.#resolve = resolve;
        });
        this.#show(
            op.problem
                ? { stage: "failed", review: op.review, message: op.problem }
                : { stage: "review", review: op.review },
        );
        if (now) void this.confirm();
        return promise;
    }

    async confirm(): Promise<void> {
        const op = this.#op;
        const dialog = this.#dialog;
        if (!op || (dialog?.stage !== "review" && dialog?.stage !== "retry")) {
            return;
        }
        if (dialog.stage === "review" && op.stale?.()) {
            this.#show({
                stage: "failed",
                review: op.review,
                message: STALE_REVIEW,
            });
            return;
        }
        this.#show({ stage: "sending", review: op.review });
        let outcome: Outcome;
        try {
            outcome = await op.run();
        } catch {
            outcome = { kind: "retry", message: UNCONFIRMED };
        }
        if (this.#op !== op) return;
        if (outcome.kind === "done") {
            this.#finish(true);
            return;
        }
        this.#show({
            stage: outcome.kind === "retry" ? "retry" : "failed",
            review: op.review,
            message: outcome.message,
        });
    }

    cancel(): void {
        if (this.#op && this.#dialog?.stage !== "sending") this.#finish(false);
    }

    abandon(): void {
        if (this.#op) this.#finish(false);
    }

    check(): void {
        const op = this.#op;
        const dialog = this.#dialog;
        if (!op?.stale?.() || !dialog) return;
        if (dialog.stage === "review") {
            this.#show({
                stage: "failed",
                review: op.review,
                message: STALE_REVIEW,
            });
        } else if (
            dialog.stage === "retry" &&
            dialog.message !== CHANGED_AFTER_SEND
        ) {
            this.#show({
                stage: "retry",
                review: op.review,
                message: CHANGED_AFTER_SEND,
            });
        }
    }

    #show(dialog: Dialog | null): void {
        this.#dialog = dialog;
        for (const listener of this.#listeners) listener();
    }

    #finish(confirmed: boolean): void {
        const resolve = this.#resolve;
        this.#op = null;
        this.#resolve = null;
        this.#show(null);
        resolve?.(confirmed);
    }
}
