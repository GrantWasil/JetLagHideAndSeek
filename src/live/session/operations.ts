import {
    type Action,
    actionSchema,
    type CreateRequest,
    type Invite,
    MAX_PHOTO_BASE64_LENGTH,
} from "@/live/api";
import type { Preview, Setup } from "@/live/board";
import { failureText, type GameApi } from "@/live/client";
import type { PlayDay } from "@/live/plan";
import { removalTime, removalWarning } from "@/live/play/days";
import {
    type Command,
    GAME_LIFETIME_DAYS,
    GAME_LIFETIME_MS,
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
    const { gameId } = request;
    const confirmed = () =>
        store
            .creations()
            .some((other) => other.created && other.request.gameId === gameId);
    return {
        review,
        async run() {
            const joined = store
                .savedGames()
                .some(({ invite }) => invite.gameId === gameId);
            if (!joined) store.saveCreation({ request, created: confirmed() });
            const result = await api.create(request);
            if (result.ok) {
                store.saveCreation({ request, created: true });
                return { kind: "done" };
            }
            const message = failureText(result.failure);
            if (result.failure.kind === "rejected") {
                if (!confirmed()) store.forgetCreation(gameId);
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

const shortDate = (date: string) => DAY.format(new Date(`${date}T12:00:00Z`));

function clockTime(minute: number): string {
    if (minute % (24 * 60) === 0) return "midnight";
    const hour = Math.floor(minute / 60);
    const past = minute % 60;
    const time = `${hour % 12 || 12}${past ? `:${String(past).padStart(2, "0")}` : ""}`;
    return `${time} ${hour < 12 ? "AM" : "PM"}`;
}

export interface PlannedReview {
    publicName?: string;
    days: readonly (PlayDay & { count?: number })[];
    /** Left out for a retry, because the game may already exist. */
    now?: number;
}

export function createReview(
    setup: Setup,
    preview?: Pick<Preview, "stops" | "startStop">,
    planned?: PlannedReview,
): Review {
    const size = setup.size === "small" ? "Small" : "Medium";
    const lines = plural(setup.routeIds.length, "line");
    const rules = `${setup.radiusMiles} mi zones\n${setup.hidingMinutes}-minute hiding period`;
    const start = preview?.startStop
        ? `\nStart: ${preview.startStop.name}`
        : "";
    const title = "Create this game?";
    const confirm = "Create game";
    const links = "You’ll get one invite link for each team.";
    const star = "Both teams will see the start as a star on their maps.";

    if (planned) {
        const named = planned.publicName
            ? `${planned.publicName}\nAnyone can see this name and the game’s status until the game is removed. You can’t change the name later. Joining takes a team link.\n\n`
            : "";
        const days = planned.days.map(
            ({ date, startMinute, endMinute, count }) =>
                `${shortDate(date)} · ${clockTime(startMinute)} – ${clockTime(endMinute)} · ${count === undefined ? "every eligible stop" : plural(count, "stop")}`,
        );
        const locked = setup.startStopId
            ? `hiding time and start for both teams. ${star}`
            : "and hiding time for both teams.";
        const removedAt =
            planned.now === undefined
                ? undefined
                : planned.now + GAME_LIFETIME_MS;
        const lifetime = removedAt
            ? `you create it, about ${removalTime(removedAt)}`
            : "it’s created";
        return {
            title,
            detail: `${named}${days.join("\n")}\nTimes are Denver time.\n\n${size} · ${lines} · ${rules}${start}\n\nThis locks the border, lines, zones, ${locked} Either team can change the dates and times later. ${links}\n\nThe game is removed ${GAME_LIFETIME_DAYS} days after ${lifetime}. Playing or changing dates doesn’t add time.`,
            warning: removedAt
                ? removalWarning(
                      "The game will be removed",
                      planned.days,
                      removedAt,
                  )
                : undefined,
            confirm,
        };
    }

    const eligible = preview
        ? ` · ${plural(preview.stops.length, "stop")}`
        : "";
    const locked = setup.startStopId
        ? `border, stops and start for both teams. ${star}`
        : "border and stops for both teams.";
    return {
        title,
        detail: `${size} · ${shortDate(setup.date)}\n${lines}${eligible} · ${rules}${start}\n\nThis locks the settings, ${locked} ${links}`,
        confirm,
    };
}
