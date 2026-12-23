import type { ZodError, ZodString } from "zod";

import {
    actionSchema,
    createRequestSchema,
    gameIdSchema,
    MAX_PHOTO_BASE64_LENGTH,
    photoIdSchema,
    subscribeRequestSchema,
    tokenSchema,
    unsubscribeRequestSchema,
} from "@/live/api";
import { listingId, listingIdSchema } from "@/live/directory";
import { dayKeySchema } from "@/live/plan";
import { MAX_COMMAND_BYTES, phaseSchema } from "@/live/protocol";

import { DIRECTORY_NAME, GameDirectory } from "./directory";
import { fail, type Failure, FAILURES, ok, type Outcome } from "./failures";
import { type Env, Game, type Poll } from "./game";
import { decodeBase64, type PhotoProblem, photoProblem } from "./photo";
import { parsePushSubscription } from "./push";

export { Game, GameDirectory };

const API_HEADERS = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
};

const BODY_LIMITS = {
    create: 256 * 1024,
    command: MAX_COMMAND_BYTES + MAX_PHOTO_BASE64_LENGTH + 1024,
    subscription: 4 * 1024,
};

const PHOTO_FAILURES: Record<PhotoProblem, Failure> = {
    "too-large": "photo-too-large",
    "not-jpeg": "not-jpeg",
    metadata: "photo-metadata",
    "too-wide": "photo-too-wide",
};

type GameRequest = {
    request: Request;
    url: URL;
    stub: DurableObjectStub<Game>;
    digest: string;
    param: string | undefined;
};

type Handler = { query?: true } & (
    | {
          kind: "open";
          run: (request: Request, env: Env, url: URL) => Promise<Response>;
      }
    | { kind: "game"; run: (input: GameRequest) => Promise<Response> }
);

function json(status: number, body: unknown): Response {
    return Response.json(body, { status, headers: API_HEADERS });
}

function failure(name: Failure): Response {
    const { status, error } = FAILURES[name];
    return json(status, { error });
}

function respond<T>(outcome: Outcome<T>): Response {
    return outcome.ok ? json(200, outcome.value) : failure(outcome.failure);
}

async function sha256Hex(data: string | Uint8Array): Promise<string> {
    const bytes =
        typeof data === "string" ? new TextEncoder().encode(data) : data;
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
    ).join("");
}

async function readJson(
    request: Request,
    limit: number,
): Promise<Outcome<unknown>> {
    const type = request.headers.get("Content-Type") ?? "";
    if (!/^application\/json\s*(;|$)/i.test(type) || !request.body) {
        return fail("not-json");
    }
    if (Number(request.headers.get("Content-Length") ?? 0) > limit) {
        return fail("too-large");
    }
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
            await reader.cancel();
            return fail("too-large");
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return ok(JSON.parse(text));
    } catch {
        return fail("not-json");
    }
}

async function bearerDigest(request: Request): Promise<string | null> {
    const header = request.headers.get("Authorization") ?? "";
    const match = /^Bearer (\S+)$/.exec(header);
    if (!match || !tokenSchema.safeParse(match[1]).success) return null;
    return sha256Hex(match[1]);
}

function isCrossSite(request: Request, url: URL): boolean {
    const origin = request.headers.get("Origin");
    const site = request.headers.get("Sec-Fetch-Site");
    return (
        (origin !== null && origin !== url.origin) ||
        (site !== null && site !== "same-origin" && site !== "none")
    );
}

const isCount = (value: string) => /^(0|[1-9]\d{0,15})$/.test(value);

function parsePoll(params: URLSearchParams): Outcome<Poll | undefined> {
    if (params.size === 0) return ok(undefined);
    const since = params.get("since") ?? "";
    const phase = phaseSchema.safeParse(params.get("phase"));
    const plan = params.get("plan");
    if (
        params.size !== (plan === null ? 2 : 3) ||
        !isCount(since) ||
        !phase.success ||
        (plan !== null && !isCount(plan))
    ) {
        return fail("invalid-poll");
    }
    return ok({
        since: Number(since),
        phase: phase.data,
        ...(plan !== null && { plan: Number(plan) }),
    });
}

function parseParam(
    params: URLSearchParams,
    name: string,
    schema: ZodString,
): Outcome<string | undefined> {
    if (params.size === 0) return ok(undefined);
    if (params.size > 1 || !params.has(name)) return fail("unexpected-query");
    const parsed = schema.safeParse(params.get(name));
    return parsed.success ? ok(parsed.data) : fail("invalid-request");
}

function commandBytes(body: unknown): number {
    if (typeof body !== "object" || body === null || !("command" in body)) {
        return 0;
    }
    return new TextEncoder().encode(JSON.stringify(body.command) ?? "")
        .byteLength;
}

function photoTooLong(error: ZodError): boolean {
    return error.issues.some(
        (issue) => issue.path[0] === "photo" && issue.code === "too_big",
    );
}

async function create(request: Request, env: Env): Promise<Response> {
    const body = await readJson(request, BODY_LIMITS.create);
    if (!body.ok) return failure(body.failure);
    const parsed = createRequestSchema.safeParse(body.value);
    if (!parsed.success) return failure("invalid-request");
    const { gameId, tokens, setup, publicName, plan } = parsed.data;
    const outcome = await env.GAMES.getByName(gameId).create({
        fingerprint: await sha256Hex(JSON.stringify(parsed.data)),
        digests: { a: await sha256Hex(tokens.a), b: await sha256Hex(tokens.b) },
        setup,
        plan,
        listing:
            publicName === undefined
                ? undefined
                : { id: await listingId(gameId), name: publicName },
    });
    if (!outcome.ok) return failure(outcome.failure);
    return json(outcome.value === "created" ? 201 : 200, { gameId });
}

async function directory(_: Request, env: Env, url: URL): Promise<Response> {
    const after = parseParam(url.searchParams, "after", listingIdSchema);
    if (!after.ok) return failure(after.failure);
    const stub = env.DIRECTORY.getByName(DIRECTORY_NAME);
    return json(200, await stub.list(after.value));
}

async function snapshot({ url, stub, digest }: GameRequest): Promise<Response> {
    const poll = parsePoll(url.searchParams);
    if (!poll.ok) return failure(poll.failure);
    return respond(await stub.snapshot(digest, poll.value));
}

async function board({ url, stub, digest }: GameRequest): Promise<Response> {
    const key = parseParam(url.searchParams, "key", dayKeySchema);
    if (!key.ok) return failure(key.failure);
    const outcome = await stub.board(digest, key.value);
    if (!outcome.ok) return failure(outcome.failure);
    return new Response(outcome.value, {
        headers: { ...API_HEADERS, "Content-Type": "application/json" },
    });
}

async function command({
    request,
    stub,
    digest,
}: GameRequest): Promise<Response> {
    const body = await readJson(request, BODY_LIMITS.command);
    if (!body.ok) return failure(body.failure);
    if (commandBytes(body.value) > MAX_COMMAND_BYTES) {
        return failure("too-large");
    }
    const parsed = actionSchema.safeParse(body.value);
    if (!parsed.success) {
        return failure(
            photoTooLong(parsed.error) ? "photo-too-large" : "invalid-request",
        );
    }
    const { command, photo } = parsed.data;
    if (photo === undefined) {
        return respond(await stub.command(digest, { command }));
    }
    if (command.type !== "answer") return failure("invalid-request");
    const jpeg = decodeBase64(photo);
    const problem = photoProblem(jpeg);
    if (problem) return failure(PHOTO_FAILURES[problem]);
    return respond(
        await stub.command(digest, {
            command,
            photo: { jpeg: jpeg.buffer, digest: await sha256Hex(jpeg) },
        }),
    );
}

async function photo({ stub, digest, param }: GameRequest): Promise<Response> {
    const id = photoIdSchema.safeParse(param);
    if (!id.success) return failure("not-found");
    const outcome = await stub.photo(digest, id.data);
    if (!outcome.ok) return failure(outcome.failure);
    return new Response(outcome.value, {
        headers: {
            ...API_HEADERS,
            "Content-Type": "image/jpeg",
            "Content-Security-Policy": "default-src 'none'",
            "Cross-Origin-Resource-Policy": "same-origin",
        },
    });
}

async function subscribe({
    request,
    stub,
    digest,
}: GameRequest): Promise<Response> {
    const body = await readJson(request, BODY_LIMITS.subscription);
    if (!body.ok) return failure(body.failure);
    const parsed = subscribeRequestSchema.safeParse(body.value);
    if (!parsed.success) return failure("invalid-request");
    const subscription = parsePushSubscription(parsed.data.subscription);
    if (!subscription) return failure("unsupported-push");
    const outcome = await stub.subscribe(
        digest,
        parsed.data.deviceId,
        subscription,
    );
    return outcome.ok ? json(200, { ok: true }) : failure(outcome.failure);
}

async function unsubscribe({
    request,
    stub,
    digest,
}: GameRequest): Promise<Response> {
    const body = await readJson(request, BODY_LIMITS.subscription);
    if (!body.ok) return failure(body.failure);
    const parsed = unsubscribeRequestSchema.safeParse(body.value);
    if (!parsed.success) return failure("invalid-request");
    const outcome = await stub.unsubscribe(digest, parsed.data.deviceId);
    return outcome.ok ? json(200, { ok: true }) : failure(outcome.failure);
}

const ROUTES: [RegExp, Partial<Record<string, Handler>>][] = [
    [/^\/api\/games$/, { POST: { kind: "open", run: create } }],
    [
        /^\/api\/directory$/,
        { GET: { kind: "open", run: directory, query: true } },
    ],
    [
        /^\/api\/games\/([^/]+)$/,
        { GET: { kind: "game", run: snapshot, query: true } },
    ],
    [
        /^\/api\/games\/([^/]+)\/board$/,
        { GET: { kind: "game", run: board, query: true } },
    ],
    [
        /^\/api\/games\/([^/]+)\/commands$/,
        { POST: { kind: "game", run: command } },
    ],
    [
        /^\/api\/games\/([^/]+)\/photos\/([^/]+)$/,
        { GET: { kind: "game", run: photo } },
    ],
    [
        /^\/api\/games\/([^/]+)\/subscriptions$/,
        {
            POST: { kind: "game", run: subscribe },
            DELETE: { kind: "game", run: unsubscribe },
        },
    ],
];

async function route(request: Request, url: URL, env: Env): Promise<Response> {
    for (const [pattern, methods] of ROUTES) {
        const match = pattern.exec(url.pathname);
        if (!match) continue;
        const handler = methods[request.method];
        if (!handler) return failure("method-not-allowed");
        if (request.method !== "GET" && isCrossSite(request, url)) {
            return failure("cross-site");
        }
        if (url.search && !handler.query) return failure("unexpected-query");
        if (handler.kind === "open") return handler.run(request, env, url);
        const gameId = gameIdSchema.safeParse(match[1]);
        if (!gameId.success) return failure("game-not-found");
        const digest = await bearerDigest(request);
        if (!digest) return failure("unauthorized");
        return handler.run({
            request,
            url,
            stub: env.GAMES.getByName(gameId.data),
            digest,
            param: match[2],
        });
    }
    return failure("not-found");
}

export default {
    async fetch(request, env): Promise<Response> {
        const url = new URL(request.url);
        if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
        try {
            return await route(request, url, env);
        } catch {
            return failure("server-error");
        }
    },
} satisfies ExportedHandler<Env>;
