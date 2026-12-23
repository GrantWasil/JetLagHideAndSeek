import type { z } from "zod";

import {
    type Action,
    apiErrorSchema,
    createdSchema,
    type CreateRequest,
    type Invite,
    MAX_PHOTO_BYTES,
    okSchema,
    type PollResult,
    pollSchema,
    type Snapshot,
    snapshotSchema,
} from "@/live/api";
import { type Board, parseBoard } from "@/live/board";
import type { Phase } from "@/live/protocol";

export type Failure =
    | { kind: "offline" }
    | { kind: "timeout" }
    | { kind: "network" }
    | { kind: "aborted" }
    | { kind: "invalid" }
    | { kind: "server"; status: number }
    | { kind: "rejected"; status: number; message: string };

export type Result<T> =
    | { ok: true; value: T; at: number }
    | { ok: false; failure: Failure };

export type Poll = { since: number; phase: Phase; plan?: number };

export interface GameApi {
    snapshot(
        invite: Invite,
        poll?: Poll,
        signal?: AbortSignal,
    ): Promise<Result<PollResult>>;
    board(
        invite: Invite,
        signal?: AbortSignal,
        key?: string,
    ): Promise<Result<Board>>;
    command(invite: Invite, action: Action): Promise<Result<Snapshot>>;
    photo(invite: Invite, id: string): Promise<Result<Blob>>;
    subscribe(
        invite: Invite,
        deviceId: string,
        subscription: PushSubscriptionJSON,
    ): Promise<Result<true>>;
    unsubscribe(invite: Invite, deviceId: string): Promise<Result<true>>;
    create(request: CreateRequest): Promise<Result<"created" | "replayed">>;
}

export const TIMEOUT_MS = {
    poll: 10_000,
    board: 30_000,
    command: 20_000,
    photo: 45_000,
    create: 30_000,
};

const GENERIC_REJECTION: Record<number, string> = {
    400: "The game could not accept that request.",
    401: "Open the game with a team invite.",
    403: "This invite does not belong to this game.",
    404: "This game does not exist.",
    409: "The game changed. Check the latest state and try again.",
    410: "This game has expired.",
    413: "The request is too large.",
};

function isOffline(): boolean {
    return typeof navigator !== "undefined" && navigator.onLine === false;
}

async function readJson(response: Response): Promise<unknown> {
    try {
        return JSON.parse(await response.text());
    } catch {
        return undefined;
    }
}

/** The game never sends these. A rate limiter or proxy in front of it does. */
const NOT_FROM_GAME = new Set([408, 425, 429]);

async function rejection(
    response: Response,
    provenOnly = false,
): Promise<Failure> {
    const { status } = response;
    if (status >= 500) return { kind: "server", status };
    const body = apiErrorSchema.safeParse(await readJson(response));
    if (provenOnly && (!body.success || NOT_FROM_GAME.has(status))) {
        return { kind: "server", status };
    }
    const message =
        body.success && body.data.error.length <= 160
            ? body.data.error
            : (GENERIC_REJECTION[status] ?? "The game could not accept that.");
    return { kind: "rejected", status, message };
}

type Call = {
    method: "GET" | "POST" | "DELETE";
    path: string;
    token?: string;
    body?: unknown;
    timeoutMs: number;
    signal?: AbortSignal;
    /** Counts a refusal only when the game itself wrote it. */
    provenOnly?: boolean;
};

export function createClient(base = ""): GameApi {
    async function send<T>(
        call: Call,
        read: (response: Response) => Promise<T | undefined>,
    ): Promise<Result<T>> {
        if (isOffline()) return { ok: false, failure: { kind: "offline" } };
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, call.timeoutMs);
        const forward = () => controller.abort();
        call.signal?.addEventListener("abort", forward);
        const started = performance.now();
        try {
            const headers: Record<string, string> = {};
            if (call.token) headers.Authorization = `Bearer ${call.token}`;
            if (call.body !== undefined) {
                headers["Content-Type"] = "application/json";
            }
            const response = await fetch(base + call.path, {
                method: call.method,
                headers,
                body:
                    call.body === undefined
                        ? undefined
                        : JSON.stringify(call.body),
                cache: "no-store",
                credentials: "omit",
                redirect: "error",
                signal: controller.signal,
            });
            if (!response.ok) {
                return {
                    ok: false,
                    failure: await rejection(response, call.provenOnly),
                };
            }
            const value = await read(response);
            if (value === undefined) {
                return { ok: false, failure: { kind: "invalid" } };
            }
            return { ok: true, value, at: (started + performance.now()) / 2 };
        } catch {
            const kind = timedOut
                ? "timeout"
                : call.signal?.aborted
                  ? "aborted"
                  : isOffline()
                    ? "offline"
                    : "network";
            return { ok: false, failure: { kind } };
        } finally {
            clearTimeout(timer);
            call.signal?.removeEventListener("abort", forward);
        }
    }

    const parsed =
        <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>) =>
        async (response: Response) => {
            const result = schema.safeParse(await readJson(response));
            return result.success ? result.data : undefined;
        };

    const gamePath = (invite: Invite, rest = "") =>
        `/api/games/${invite.gameId}${rest}`;

    return {
        snapshot(invite, poll, signal) {
            const plan = poll?.plan === undefined ? "" : `&plan=${poll.plan}`;
            const query = poll
                ? `?since=${poll.since}&phase=${poll.phase}${plan}`
                : "";
            return send(
                {
                    method: "GET",
                    path: gamePath(invite, query),
                    token: invite.token,
                    timeoutMs: TIMEOUT_MS.poll,
                    signal,
                },
                async (response) => {
                    const result = await parsed(pollSchema)(response);
                    if (!poll && result && "unchanged" in result) {
                        return undefined;
                    }
                    return result;
                },
            );
        },
        board(invite, signal, key) {
            const query =
                key === undefined ? "" : `?key=${encodeURIComponent(key)}`;
            return send(
                {
                    method: "GET",
                    path: gamePath(invite, `/board${query}`),
                    token: invite.token,
                    timeoutMs: TIMEOUT_MS.board,
                    signal,
                },
                async (response) => {
                    const body = await readJson(response);
                    try {
                        return parseBoard(body);
                    } catch {
                        return undefined;
                    }
                },
            );
        },
        command(invite, action) {
            return send(
                {
                    method: "POST",
                    path: gamePath(invite, "/commands"),
                    token: invite.token,
                    body: action,
                    timeoutMs: action.photo
                        ? TIMEOUT_MS.photo
                        : TIMEOUT_MS.command,
                },
                parsed(snapshotSchema),
            );
        },
        photo(invite, id) {
            return send(
                {
                    method: "GET",
                    path: gamePath(invite, `/photos/${encodeURIComponent(id)}`),
                    token: invite.token,
                    timeoutMs: TIMEOUT_MS.photo,
                },
                async (response) => {
                    if (response.headers.get("Content-Type") !== "image/jpeg") {
                        return undefined;
                    }
                    const bytes = await response.arrayBuffer();
                    if (
                        bytes.byteLength === 0 ||
                        bytes.byteLength > MAX_PHOTO_BYTES
                    ) {
                        return undefined;
                    }
                    return new Blob([bytes], { type: "image/jpeg" });
                },
            );
        },
        subscribe(invite, deviceId, subscription) {
            return send(
                {
                    method: "POST",
                    path: gamePath(invite, "/subscriptions"),
                    token: invite.token,
                    body: { deviceId, subscription },
                    timeoutMs: TIMEOUT_MS.command,
                },
                async (response) =>
                    (await parsed(okSchema)(response)) ? true : undefined,
            );
        },
        unsubscribe(invite, deviceId) {
            return send(
                {
                    method: "DELETE",
                    path: gamePath(invite, "/subscriptions"),
                    token: invite.token,
                    body: { deviceId },
                    timeoutMs: TIMEOUT_MS.command,
                },
                async (response) =>
                    (await parsed(okSchema)(response)) ? true : undefined,
            );
        },
        create(request) {
            return send(
                {
                    method: "POST",
                    path: "/api/games",
                    body: request,
                    timeoutMs: TIMEOUT_MS.create,
                    provenOnly: true,
                },
                async (response) => {
                    const body = await parsed(createdSchema)(response);
                    if (body?.gameId !== request.gameId) return undefined;
                    return response.status === 201 ? "created" : "replayed";
                },
            );
        },
    };
}

export function failureText(failure: Failure): string {
    switch (failure.kind) {
        case "offline":
            return "You're offline. Nothing was sent.";
        case "rejected":
            return failure.message;
        case "aborted":
            return "The request was stopped.";
        case "timeout":
        case "network":
        case "server":
        case "invalid":
            return "We couldn't confirm that it went through. Trying again won't repeat it.";
    }
}

export type Ending = 401 | 403 | 404 | 410;

const isEnding = (status: number): status is Ending =>
    status === 401 || status === 403 || status === 404 || status === 410;

export function ending(failure: Failure): Ending | null {
    return failure.kind === "rejected" && isEnding(failure.status)
        ? failure.status
        : null;
}
