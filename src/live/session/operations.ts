import {
    type Action,
    actionSchema,
    type CreateRequest,
    type Invite,
    MAX_PHOTO_BASE64_LENGTH,
} from "@/live/api";
import type { Preview, Setup } from "@/live/board";
import { failureText, type GameApi } from "@/live/client";
import {
    type Command,
    MAX_COMMAND_BYTES,
    type TeamId,
    type TeamView,
} from "@/live/protocol";
import type { CommandBody, Review } from "@/live/screen";
import type { GameSession } from "@/live/session";

import type { Operation } from "./confirm";
import { sameInvite } from "./invite";
import type { Store } from "./store";

export function rememberTeam(
    store: Store,
    api: Pick<GameApi, "unsubscribe">,
    invite: Invite,
    team: TeamId,
    name?: string,
): void {
    const previous = store
        .savedGames()
        .find((game) => game.invite.gameId === invite.gameId)?.invite;
    if (previous && !sameInvite(previous, invite)) {
        const left = team === "a" ? "b" : "a";
        const prefs = store.prefs(invite.gameId, left);
        if (prefs?.alerts) {
            store.savePrefs(invite.gameId, left, { ...prefs, alerts: false });
            void api.unsubscribe(previous, prefs.deviceId);
        }
    }
    store.saveInvite(invite, { team, name });
    store.forgetCreation(invite.gameId);
}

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

function planMoved(command: Command, { plan }: TeamView): boolean {
    switch (command.type) {
        case "start":
        case "save-day":
        case "remove-day":
            return command.expectedPlanVersion !== plan?.version;
        default:
            return false;
    }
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
            const latest = session.latestView();
            return (
                session.getState().stage !== "ready" ||
                latest?.revision !== view.revision ||
                latest.phase !== view.phase ||
                planMoved(action.command, latest)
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
                store.forgetCreation(request.gameId);
                return { kind: "failed", message };
            }
            return { kind: "retry", message };
        },
    };
}

const DAY = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
});

const plural = (count: number, word: string) =>
    `${count} ${word}${count === 1 ? "" : "s"}`;

export function createReview(
    setup: Setup,
    preview?: Pick<Preview, "stops" | "startStop">,
): Review {
    const size = setup.size === "small" ? "Small" : "Medium";
    const day = DAY.format(new Date(`${setup.date}T12:00:00Z`));
    const eligible = preview
        ? ` · ${plural(preview.stops.length, "stop")}`
        : "";
    const start = preview?.startStop && `\nStart: ${preview.startStop.name}`;
    const locked = setup.startStopId
        ? "border, stops and start for both teams. Both teams will see the start as a star on their maps."
        : "border and stops for both teams.";
    return {
        title: "Create this game?",
        detail: `${size} · ${day}\n${plural(setup.routeIds.length, "line")}${eligible} · ${setup.radiusMiles} mi zones\n${setup.hidingMinutes}-minute hiding period${start ?? ""}\n\nThis locks the settings, ${locked} You’ll get one invite link for each team.`,
        confirm: "Create game",
    };
}
