import {
    type Action,
    actionSchema,
    type CreateRequest,
    MAX_PHOTO_BASE64_LENGTH,
} from "@/live/api";
import type { Setup } from "@/live/board";
import { failureText, type GameApi } from "@/live/client";
import { MAX_COMMAND_BYTES, type TeamView } from "@/live/protocol";
import type { CommandBody, Review } from "@/live/screen";
import type { GameSession } from "@/live/session";

import type { Operation } from "./confirm";
import type { Store } from "./store";

export function prepareAction(
    view: TeamView,
    body: CommandBody,
    id: string,
    by: string | undefined,
    photo: string | undefined,
): Action | string {
    if (photo !== undefined && photo.length > MAX_PHOTO_BASE64_LENGTH) {
        return "The photo is larger than 480 KB. Choose a smaller photo.";
    }
    const parsed = actionSchema.safeParse({
        command: {
            ...body,
            id,
            expectedRevision: view.revision,
            ...(by && { by }),
        },
        ...(photo !== undefined && { photo }),
    });
    if (
        !parsed.success ||
        new TextEncoder().encode(JSON.stringify(parsed.data.command))
            .byteLength > MAX_COMMAND_BYTES
    ) {
        return "This action can't be sent as it is. Check it and try again.";
    }
    return parsed.data;
}

export function commandOperation(
    session: GameSession,
    review: Review,
    prepare: (view: TeamView) => Action | string,
): Operation {
    const state = session.getState();
    if (state.stage !== "ready") {
        const message = "The game isn't loaded yet.";
        return {
            review,
            problem: message,
            run: async () => ({ kind: "failed", message }),
        };
    }
    const { view } = state.snapshot;
    const action = prepare(view);
    if (typeof action === "string") {
        return {
            review,
            problem: action,
            run: async () => ({ kind: "failed", message: action }),
        };
    }
    return {
        review,
        run: () => session.send(action),
        stale() {
            const current = session.getState();
            return (
                current.stage !== "ready" ||
                current.snapshot.view.revision !== view.revision ||
                current.snapshot.view.phase !== view.phase
            );
        },
    };
}

export function createOperation(
    api: GameApi,
    store: Store,
    request: CreateRequest,
    review: Review,
): Operation {
    return {
        review,
        async run() {
            store.saveCreation({ request, created: false });
            const result = await api.create(request);
            if (result.ok) {
                store.saveCreation({ request, created: true });
                return { kind: "done" };
            }
            const message = failureText(result.failure);
            if (result.failure.kind === "rejected") {
                store.forgetCreation();
                return { kind: "failed", message };
            }
            return { kind: "retry", message };
        },
    };
}

const DAY = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
});

const plural = (count: number, word: string) =>
    `${count} ${word}${count === 1 ? "" : "s"}`;

export function createReview(setup: Setup, stops?: number): Review {
    const size = setup.size === "small" ? "Small" : "Medium";
    const day = DAY.format(new Date(`${setup.date}T12:00:00Z`));
    const eligible = stops === undefined ? "" : ` and ${plural(stops, "stop")}`;
    return {
        title: "Create this game?",
        detail: `${size} game for ${day} with ${plural(setup.routeIds.length, "line")}${eligible}, a ${setup.hidingMinutes}-minute hiding period and ${setup.radiusMiles}-mile hiding zones. The date, border, lines and stops are locked once the game exists, and both teams play on the same board. Next you get one invite link for each team.`,
        confirm: "Create game",
    };
}
