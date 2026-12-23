import {
    type CreateRequest,
    deviceIdSchema,
    type Invite,
    inviteSchema,
} from "@/live/api";
import type { Setup } from "@/live/board";

export type InviteProblem = "malformed" | "other-site";
export type InviteParse =
    | { ok: true; invite: Invite }
    | { ok: false; problem: InviteProblem };

const JOIN = /^#join=([^.]*)\.(.*)$/s;

function fromPair(gameId: string, token: string): InviteParse {
    const parsed = inviteSchema.safeParse({ gameId, token });
    return parsed.success
        ? { ok: true, invite: parsed.data }
        : { ok: false, problem: "malformed" };
}

export function isJoinHash(hash: string): boolean {
    return hash.startsWith("#join");
}

export function inviteFromHash(hash: string): InviteParse {
    const match = JOIN.exec(hash);
    return match
        ? fromPair(match[1], match[2])
        : { ok: false, problem: "malformed" };
}

const NOTICE = "#notice";

export function isNoticeHash(hash: string): boolean {
    return hash.startsWith(NOTICE);
}

/** The device ID from an alert. It only hints at a game and opens nothing. */
export function noticeFromHash(hash: string): string | null {
    const [name, id] = hash.split(/=(.*)/s);
    const parsed = deviceIdSchema.safeParse(id);
    return name === NOTICE && parsed.success ? parsed.data : null;
}

export function parseInviteText(text: string, origin: string): InviteParse {
    const value = text.trim();
    if (value.startsWith("#")) return inviteFromHash(value);
    if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) {
        const [gameId = "", token = "", ...rest] = value.split(".");
        return rest.length > 0
            ? { ok: false, problem: "malformed" }
            : fromPair(gameId, token);
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return { ok: false, problem: "malformed" };
    }
    if (url.origin !== origin) return { ok: false, problem: "other-site" };
    if (url.pathname !== "/" || url.search !== "") {
        return { ok: false, problem: "malformed" };
    }
    return inviteFromHash(url.hash);
}

export function inviteLink(origin: string, invite: Invite): string {
    return `${origin}/#join=${invite.gameId}.${invite.token}`;
}

export function sameInvite(a: Invite | null, b: Invite | null): boolean {
    return a?.gameId === b?.gameId && a?.token === b?.token;
}

export type RandomSource = {
    getRandomValues<T extends ArrayBufferView>(array: T): T;
    randomUUID?: () => string;
};

export function randomSource(): RandomSource | null {
    const source = globalThis.crypto;
    return typeof source?.getRandomValues === "function" ? source : null;
}

const hex = (bytes: Uint8Array) =>
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export function randomId(source: RandomSource): string {
    if (typeof source.randomUUID === "function") return source.randomUUID();
    const bytes = source.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const h = hex(bytes);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function randomToken(source: RandomSource): string {
    const bytes = source.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

export function newCreateRequest(
    setup: Setup,
    source: RandomSource,
    options?: Pick<CreateRequest, "publicName" | "plan">,
): CreateRequest {
    const a = randomToken(source);
    let b = randomToken(source);
    while (b === a) b = randomToken(source);
    return { gameId: randomId(source), tokens: { a, b }, setup, ...options };
}

export function teamInvites(request: CreateRequest): Record<"a" | "b", Invite> {
    const { gameId, tokens } = request;
    return {
        a: { gameId, token: tokens.a },
        b: { gameId, token: tokens.b },
    };
}
