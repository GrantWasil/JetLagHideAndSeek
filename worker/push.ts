import { buildPushPayload, type VapidKeys } from "@block65/webcrypto-web-push";
import { z } from "zod";

export const PUSH_HOSTS: readonly string[] = [
    "fcm.googleapis.com",
    "web.push.apple.com",
    "updates.push.services.mozilla.com",
];

export const PUSH_NOTICES = {
    question: "New question",
    answer: "Answer received",
    "hiding-over": "Hiding time is up",
    move: "The hiders are moving",
    "move-due": "Move time is up. Lock your new stop",
    "move-over": "Seeking is back on",
} as const;

export type PushNotice = keyof typeof PUSH_NOTICES;
export type PushResult = "sent" | "expired" | "failed";

export interface PushEnv {
    VAPID_PUBLIC_KEY?: string;
    VAPID_PRIVATE_KEY?: string;
    VAPID_SUBJECT?: string;
}

export interface PushConfig {
    readonly applicationServerKey: string;
    readonly vapid: VapidKeys;
}

export type PushConfigResult =
    | { ok: true; config: PushConfig }
    | { ok: false; reason: "missing" | "invalid" };

export type PushFetch = (url: string, init: RequestInit) => Promise<Response>;

const MAX_ENDPOINT_LENGTH = 1024;
const MAX_SUBJECT_LENGTH = 200;
const SEND_TIMEOUT_MS = 5000;
const PUSH_TTL_SECONDS = 600;

const BASE64URL = /^[A-Za-z0-9_-]*$/;

function decodeBase64Url(value: string): Uint8Array | null {
    if (!BASE64URL.test(value) || value.length % 4 === 1) return null;
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function encodeBase64Url(bytes: ArrayBuffer): string {
    return btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

function isPublicKey(bytes: Uint8Array | null): bytes is Uint8Array {
    return bytes?.length === 65 && bytes[0] === 0x04;
}

export function isAllowedPushEndpoint(endpoint: string): boolean {
    if (endpoint.length > MAX_ENDPOINT_LENGTH || !URL.canParse(endpoint)) {
        return false;
    }
    const url = new URL(endpoint);
    return (
        url.href === endpoint &&
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.port === "" &&
        url.search === "" &&
        url.hash === "" &&
        url.pathname.length > 1 &&
        PUSH_HOSTS.includes(url.hostname)
    );
}

const subscriptionKey = (isValid: (bytes: Uint8Array | null) => boolean) =>
    z
        .string()
        .max(128)
        .transform((value) => value.replace(/={1,2}$/, ""))
        .refine((value) => isValid(decodeBase64Url(value)));

const pushSubscriptionSchema = z.object({
    endpoint: z.string().refine(isAllowedPushEndpoint),
    keys: z.object({
        p256dh: subscriptionKey(isPublicKey),
        auth: subscriptionKey((bytes) => bytes?.length === 16),
    }),
});

export type StoredPushSubscription = z.output<typeof pushSubscriptionSchema>;

export interface PushTarget extends StoredPushSubscription {
    readonly deviceId?: string;
}

export function parsePushSubscription(
    input: unknown,
): StoredPushSubscription | null {
    const parsed = pushSubscriptionSchema.safeParse(input);
    return parsed.success ? parsed.data : null;
}

function isSubject(subject: string): boolean {
    if (subject.length > MAX_SUBJECT_LENGTH) return false;
    if (/^mailto:[^\s@]+@[^\s@]+$/.test(subject)) return true;
    return URL.canParse(subject) && new URL(subject).protocol === "https:";
}

async function isKeyPair(publicKey: Uint8Array, privateKey: string) {
    const algorithm = { name: "ECDSA", namedCurve: "P-256" };
    const signing = { name: "ECDSA", hash: "SHA-256" };
    const probe = new TextEncoder().encode("vapid");
    try {
        const signer = await crypto.subtle.importKey(
            "jwk",
            {
                kty: "EC",
                crv: "P-256",
                x: encodeBase64Url(publicKey.slice(1, 33).buffer),
                y: encodeBase64Url(publicKey.slice(33).buffer),
                d: privateKey,
            },
            algorithm,
            false,
            ["sign"],
        );
        const verifier = await crypto.subtle.importKey(
            "raw",
            publicKey,
            algorithm,
            false,
            ["verify"],
        );
        const signature = await crypto.subtle.sign(signing, signer, probe);
        return await crypto.subtle.verify(signing, verifier, signature, probe);
    } catch {
        return false;
    }
}

export async function parsePushConfig(env: PushEnv): Promise<PushConfigResult> {
    const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = env;
    if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) {
        return { ok: false, reason: "missing" };
    }
    const publicKey = decodeBase64Url(VAPID_PUBLIC_KEY);
    if (
        !isPublicKey(publicKey) ||
        decodeBase64Url(VAPID_PRIVATE_KEY)?.length !== 32 ||
        !isSubject(VAPID_SUBJECT) ||
        !(await isKeyPair(publicKey, VAPID_PRIVATE_KEY))
    ) {
        return { ok: false, reason: "invalid" };
    }
    return {
        ok: true,
        config: {
            applicationServerKey: VAPID_PUBLIC_KEY,
            vapid: {
                subject: VAPID_SUBJECT,
                publicKey: VAPID_PUBLIC_KEY,
                privateKey: VAPID_PRIVATE_KEY,
            },
        },
    };
}

export async function generateVapidKeys(): Promise<{
    VAPID_PUBLIC_KEY: string;
    VAPID_PRIVATE_KEY: string;
}> {
    const pair = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
    );
    if (!("privateKey" in pair)) throw new Error("Expected a key pair");
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    const x = "x" in jwk && jwk.x ? decodeBase64Url(jwk.x) : null;
    const y = "y" in jwk && jwk.y ? decodeBase64Url(jwk.y) : null;
    if (!x || !y || !("d" in jwk) || !jwk.d) {
        throw new Error("Expected a private JWK");
    }
    return {
        VAPID_PUBLIC_KEY: encodeBase64Url(
            new Uint8Array([0x04, ...x, ...y]).buffer,
        ),
        VAPID_PRIVATE_KEY: jwk.d,
    };
}

export async function sendPush(
    config: PushConfig,
    { deviceId, ...subscription }: PushTarget,
    notice: PushNotice,
    fetcher: PushFetch = fetch,
): Promise<PushResult> {
    if (!isAllowedPushEndpoint(subscription.endpoint)) return "failed";
    try {
        const request = await buildPushPayload(
            {
                data: {
                    title: PUSH_NOTICES[notice],
                    ...(deviceId && { deviceId }),
                },
                options: { ttl: PUSH_TTL_SECONDS, urgency: "high" },
            },
            { ...subscription, expirationTime: null },
            config.vapid,
        );
        const response = await fetcher(subscription.endpoint, {
            ...request,
            redirect: "manual",
            signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        await response.body?.cancel();
        if (response.status === 404 || response.status === 410) {
            return "expired";
        }
        return response.ok ? "sent" : "failed";
    } catch {
        return "failed";
    }
}
