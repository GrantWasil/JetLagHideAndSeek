import { describe, expect, test, vi } from "vitest";

import {
    generateVapidKeys,
    isAllowedPushEndpoint,
    parsePushConfig,
    parsePushSubscription,
    type PushConfig,
    type PushFetch,
    sendPush,
    type StoredPushSubscription,
} from "./push";

const SUBJECT = "mailto:test@example.invalid";
const FCM = "https://fcm.googleapis.com/fcm/send/synthetic-token:APA91b";
const APPLE = "https://web.push.apple.com/QGuQyavXutnMH-synthetic";
const MOZILLA =
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAAAsynthetic";

const encode = (bytes: ArrayBuffer | Uint8Array) =>
    Buffer.from(new Uint8Array(bytes)).toString("base64url");
const decode = (value: string) =>
    new Uint8Array(Buffer.from(value, "base64url"));

async function syntheticConfig(): Promise<PushConfig> {
    const result = await parsePushConfig({
        ...(await generateVapidKeys()),
        VAPID_SUBJECT: SUBJECT,
    });
    if (!result.ok) throw new Error(result.reason);
    return result.config;
}

async function syntheticDevice(endpoint = FCM) {
    const pair = await crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveBits"],
    );
    const publicKey = new Uint8Array(
        await crypto.subtle.exportKey("raw", pair.publicKey),
    );
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const subscription = parsePushSubscription({
        endpoint,
        expirationTime: null,
        keys: { p256dh: encode(publicKey), auth: encode(auth) },
    });
    if (!subscription) throw new Error("synthetic subscription rejected");
    return { subscription, privateKey: pair.privateKey, publicKey, auth };
}

async function hkdf(
    salt: Uint8Array,
    ikm: ArrayBuffer,
    info: Uint8Array,
    bytes: number,
) {
    const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, [
        "deriveBits",
    ]);
    return crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt, info },
        key,
        bytes * 8,
    );
}

async function decryptAes128gcm(
    body: Uint8Array,
    device: Awaited<ReturnType<typeof syntheticDevice>>,
) {
    const salt = body.slice(0, 16);
    const idLength = body[20];
    const serverKey = body.slice(21, 21 + idLength);
    const ciphertext = body.slice(21 + idLength);
    const serverPublic = await crypto.subtle.importKey(
        "raw",
        serverKey,
        { name: "ECDH", namedCurve: "P-256" },
        false,
        [],
    );
    const shared = await crypto.subtle.deriveBits(
        { name: "ECDH", public: serverPublic },
        device.privateKey,
        256,
    );
    const text = new TextEncoder();
    const ikm = await hkdf(
        device.auth,
        shared,
        new Uint8Array([
            ...text.encode("WebPush: info\0"),
            ...device.publicKey,
            ...serverKey,
        ]),
        32,
    );
    const cek = await hkdf(
        salt,
        ikm,
        text.encode("Content-Encoding: aes128gcm\0"),
        16,
    );
    const nonce = await hkdf(
        salt,
        ikm,
        text.encode("Content-Encoding: nonce\0"),
        12,
    );
    const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, [
        "decrypt",
    ]);
    const record = new Uint8Array(
        await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: new Uint8Array(nonce) },
            key,
            ciphertext,
        ),
    );
    let end = record.length - 1;
    while (record[end] === 0) end--;
    expect(record[end]).toBe(2);
    return new TextDecoder().decode(record.slice(0, end));
}

function capture(response: () => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher: PushFetch = async (url, init) => {
        calls.push({ url, init });
        return response();
    };
    return { calls, fetcher };
}

describe("parsePushConfig", () => {
    test("accepts a generated key pair", async () => {
        const keys = await generateVapidKeys();
        const result = await parsePushConfig({
            ...keys,
            VAPID_SUBJECT: SUBJECT,
        });
        expect(result).toEqual({
            ok: true,
            config: {
                applicationServerKey: keys.VAPID_PUBLIC_KEY,
                vapid: {
                    subject: SUBJECT,
                    publicKey: keys.VAPID_PUBLIC_KEY,
                    privateKey: keys.VAPID_PRIVATE_KEY,
                },
            },
        });
        expect(decode(keys.VAPID_PUBLIC_KEY)).toHaveLength(65);
        expect(decode(keys.VAPID_PRIVATE_KEY)).toHaveLength(32);
    });

    test("reports missing secrets", async () => {
        const keys = await generateVapidKeys();
        expect(await parsePushConfig({})).toEqual({
            ok: false,
            reason: "missing",
        });
        expect(await parsePushConfig({ ...keys })).toEqual({
            ok: false,
            reason: "missing",
        });
    });

    test.each([
        [
            "mismatched pair",
            async () => {
                const a = await generateVapidKeys();
                const b = await generateVapidKeys();
                return { ...a, VAPID_PRIVATE_KEY: b.VAPID_PRIVATE_KEY };
            },
        ],
        [
            "short public key",
            async () => {
                const a = await generateVapidKeys();
                return { ...a, VAPID_PUBLIC_KEY: a.VAPID_PUBLIC_KEY.slice(4) };
            },
        ],
        [
            "JWK instead of raw private key",
            async () => {
                const a = await generateVapidKeys();
                return {
                    ...a,
                    VAPID_PRIVATE_KEY: JSON.stringify({
                        d: a.VAPID_PRIVATE_KEY,
                    }),
                };
            },
        ],
        [
            "padded base64",
            async () => {
                const a = await generateVapidKeys();
                return { ...a, VAPID_PUBLIC_KEY: `${a.VAPID_PUBLIC_KEY}=` };
            },
        ],
    ])("rejects %s", async (_name, make) => {
        const result = await parsePushConfig({
            ...(await make()),
            VAPID_SUBJECT: SUBJECT,
        });
        expect(result).toEqual({ ok: false, reason: "invalid" });
    });

    test.each([
        "admin@example.invalid",
        "http://example.invalid",
        "mailto:nobody",
        `mailto:${"a".repeat(200)}@example.invalid`,
    ])("rejects subject %s", async (subject) => {
        const result = await parsePushConfig({
            ...(await generateVapidKeys()),
            VAPID_SUBJECT: subject,
        });
        expect(result).toEqual({ ok: false, reason: "invalid" });
    });
});

describe("parsePushSubscription", () => {
    test.each([FCM, APPLE, MOZILLA, "https://fcm.googleapis.com/wp/abc"])(
        "accepts %s",
        async (endpoint) => {
            const { subscription } = await syntheticDevice(endpoint);
            expect(subscription.endpoint).toBe(endpoint);
            expect(Object.keys(subscription).sort()).toEqual([
                "endpoint",
                "keys",
            ]);
        },
    );

    test.each([
        "http://fcm.googleapis.com/fcm/send/x",
        "https://evil.example/fcm/send/x",
        "https://fcm.googleapis.com.evil.example/fcm/send/x",
        "https://evil.example@fcm.googleapis.com/fcm/send/x",
        "https://user:pass@fcm.googleapis.com/fcm/send/x",
        "https://fcm.googleapis.com:8443/fcm/send/x",
        "https://fcm.googleapis.com/fcm/send/x?redirect=https://evil.example",
        "https://fcm.googleapis.com/fcm/send/x#frag",
        "https://FCM.googleapis.com/fcm/send/x",
        " https://fcm.googleapis.com/fcm/send/x",
        "https://fcm.googleapis.com/",
        "https://push.services.mozilla.com/wpush/v2/x",
        "https://wns2-par02p.notify.windows.com/w/?token=x",
        "https://127.0.0.1/x",
        "javascript:alert(1)",
        `https://fcm.googleapis.com/fcm/send/${"a".repeat(1024)}`,
    ])("rejects endpoint %s", (endpoint) => {
        expect(isAllowedPushEndpoint(endpoint)).toBe(false);
    });

    test("rejects malformed keys and shapes", async () => {
        const { subscription } = await syntheticDevice();
        const p256dh = decode(subscription.keys.p256dh);
        const compressed = new Uint8Array(p256dh);
        compressed[0] = 0x02;
        const bad = [
            null,
            "string",
            { endpoint: FCM },
            { ...subscription, keys: { ...subscription.keys, auth: "AAAA" } },
            {
                ...subscription,
                keys: { ...subscription.keys, p256dh: encode(compressed) },
            },
            {
                ...subscription,
                keys: { ...subscription.keys, p256dh: "!".repeat(87) },
            },
            {
                ...subscription,
                keys: { ...subscription.keys, auth: "A".repeat(200) },
            },
            { ...subscription, endpoint: "https://evil.example/x" },
        ];
        for (const input of bad) {
            expect(parsePushSubscription(input)).toBeNull();
        }
    });

    test("normalizes padded browser keys", async () => {
        const { subscription } = await syntheticDevice();
        const parsed = parsePushSubscription({
            endpoint: subscription.endpoint,
            keys: {
                p256dh: `${subscription.keys.p256dh}=`,
                auth: `${subscription.keys.auth}==`,
            },
        });
        expect(parsed).toEqual(subscription);
    });
});

describe("sendPush", () => {
    test("sends an encrypted generic notice through the real library", async () => {
        const config = await syntheticConfig();
        const device = await syntheticDevice(APPLE);
        const { calls, fetcher } = capture(
            () => new Response(null, { status: 201 }),
        );

        expect(
            await sendPush(config, device.subscription, "question", fetcher),
        ).toBe("sent");

        expect(calls).toHaveLength(1);
        const [{ url, init }] = calls;
        expect(url).toBe(APPLE);
        expect(init.method?.toUpperCase()).toBe("POST");
        expect(init.redirect).toBe("manual");
        expect(init.signal).toBeInstanceOf(AbortSignal);
        const headers = new Headers(init.headers);
        expect(headers.get("content-encoding")).toBe("aes128gcm");
        expect(headers.get("ttl")).toBe("600");
        expect(headers.get("urgency")).toBe("high");
        expect(headers.get("topic")).toBeNull();

        const authorization = headers.get("authorization") ?? "";
        const match = /^vapid t=([^,]+), k=(.+)$/.exec(authorization);
        expect(match?.[2]).toBe(config.applicationServerKey);
        const [header, claims, signature] = (match?.[1] ?? "").split(".");
        const verifier = await crypto.subtle.importKey(
            "raw",
            decode(config.applicationServerKey),
            { name: "ECDSA", namedCurve: "P-256" },
            false,
            ["verify"],
        );
        expect(
            await crypto.subtle.verify(
                { name: "ECDSA", hash: "SHA-256" },
                verifier,
                decode(signature),
                new TextEncoder().encode(`${header}.${claims}`),
            ),
        ).toBe(true);
        const jwt = JSON.parse(Buffer.from(claims, "base64url").toString());
        expect(jwt.aud).toBe("https://web.push.apple.com");
        expect(jwt.sub).toBe(SUBJECT);
        expect(jwt.exp - Date.now() / 1000).toBeLessThanOrEqual(24 * 3600);

        const body = new Uint8Array(init.body as Uint8Array);
        expect(await decryptAes128gcm(body, device)).toBe(
            JSON.stringify({ title: "New question" }),
        );
    });

    test.each([
        ["answer", "Answer received"],
        ["hiding-over", "Hiding time is up"],
        ["move", "The hiders are moving"],
        ["move-due", "Move time is up. Lock your new stop"],
        ["move-over", "Seeking is back on"],
    ] as const)("payload for %s is only its title", async (notice, title) => {
        const config = await syntheticConfig();
        const device = await syntheticDevice(MOZILLA);
        const { calls, fetcher } = capture(
            () => new Response(null, { status: 201 }),
        );
        await sendPush(config, device.subscription, notice, fetcher);
        const body = new Uint8Array(calls[0].init.body as Uint8Array);
        expect(await decryptAes128gcm(body, device)).toBe(
            JSON.stringify({ title }),
        );
    });

    test("tells apart two games that share one phone's subscription", async () => {
        const config = await syntheticConfig();
        const phone = await syntheticDevice(APPLE);
        const { calls, fetcher } = capture(
            () => new Response(null, { status: 201 }),
        );
        const deviceIds = [
            "3f2b8c1e-5a47-4d09-9c3e-7b1f0a6d2e84",
            "a81d4c70-92ef-4b36-8f15-0c7e6b9d3a52",
        ];
        for (const deviceId of deviceIds) {
            await sendPush(
                config,
                { ...phone.subscription, deviceId },
                "question",
                fetcher,
            );
        }

        const payloads = await Promise.all(
            calls.map(({ init }) =>
                decryptAes128gcm(
                    new Uint8Array(init.body as Uint8Array),
                    phone,
                ),
            ),
        );
        expect(payloads.map((text) => JSON.parse(text))).toEqual(
            deviceIds.map((deviceId) => ({ title: "New question", deviceId })),
        );
        for (const { url, init } of calls) {
            expect(url).toBe(APPLE);
            const headers = JSON.stringify([
                ...new Headers(init.headers).entries(),
            ]);
            for (const deviceId of deviceIds) {
                expect(headers).not.toContain(deviceId);
            }
        }
    });

    test.each([
        [200, "sent"],
        [201, "sent"],
        [202, "sent"],
        [404, "expired"],
        [410, "expired"],
        [301, "failed"],
        [302, "failed"],
        [400, "failed"],
        [403, "failed"],
        [413, "failed"],
        [429, "failed"],
        [500, "failed"],
    ] as const)("classifies status %d as %s", async (status, expected) => {
        const config = await syntheticConfig();
        const { subscription } = await syntheticDevice();
        const cancel = vi.fn();
        const { fetcher } = capture(() => {
            const response = new Response(
                status === 200 || status >= 400 ? "body" : null,
                {
                    status,
                    headers:
                        status === 301 || status === 302
                            ? { location: "https://evil.example/" }
                            : {},
                },
            );
            if (response.body) {
                const original = response.body.cancel.bind(response.body);
                response.body.cancel = (reason) => {
                    cancel();
                    return original(reason);
                };
            }
            return response;
        });
        expect(await sendPush(config, subscription, "answer", fetcher)).toBe(
            expected,
        );
        if (status === 200 || status >= 400) expect(cancel).toHaveBeenCalled();
    });

    test("treats network errors and timeouts as failed", async () => {
        const config = await syntheticConfig();
        const { subscription } = await syntheticDevice();
        const network = capture(() => {
            throw new TypeError("network down");
        });
        expect(
            await sendPush(config, subscription, "question", network.fetcher),
        ).toBe("failed");
        const timeout = capture(() => {
            throw new DOMException("timed out", "TimeoutError");
        });
        expect(
            await sendPush(config, subscription, "question", timeout.fetcher),
        ).toBe("failed");
    });

    test("never contacts an endpoint outside the allowlist", async () => {
        const config = await syntheticConfig();
        const { subscription } = await syntheticDevice();
        const tampered: StoredPushSubscription = {
            ...subscription,
            endpoint: "https://evil.example/fcm/send/x",
        };
        const { calls, fetcher } = capture(
            () => new Response(null, { status: 201 }),
        );
        expect(await sendPush(config, tampered, "question", fetcher)).toBe(
            "failed",
        );
        expect(calls).toHaveLength(0);
    });
});
