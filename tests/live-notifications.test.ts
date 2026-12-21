import { afterEach, describe, expect, test, vi } from "vitest";

import {
    disableNotifications,
    enableNotifications,
    LIVE_REFRESH_MESSAGE,
    notificationStatus,
    notificationSupport,
    onLiveRefresh,
    registerLiveServiceWorker,
} from "@/live/notifications";

const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const ANDROID =
    "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const SERVER_KEY = Buffer.from(
    Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : i)),
).toString("base64url");
const SUBSCRIPTION_JSON = {
    endpoint: "https://fcm.googleapis.com/fcm/send/synthetic",
    expirationTime: null,
    keys: { p256dh: "p", auth: "a" },
};

interface Device {
    userAgent?: string;
    maxTouchPoints?: number;
    standalone?: boolean;
    displayStandalone?: boolean;
    push?: boolean;
    permission?: NotificationPermission;
    answer?: NotificationPermission;
    existingKey?: Uint8Array | null;
}

function fakeSubscription(key: Uint8Array) {
    return {
        options: { applicationServerKey: new Uint8Array(key).buffer },
        toJSON: () => SUBSCRIPTION_JSON,
        unsubscribe: vi.fn(async () => true),
    };
}

function install(device: Device = {}) {
    const log: string[] = [];
    const existing =
        device.existingKey === undefined || device.existingKey === null
            ? null
            : fakeSubscription(device.existingKey);
    const created = fakeSubscription(Buffer.from(SERVER_KEY, "base64url"));
    const pushManager = {
        getSubscription: vi.fn(async () => existing),
        subscribe: vi.fn(async (options: PushSubscriptionOptionsInit) => {
            log.push("subscribe");
            expect(options.userVisibleOnly).toBe(true);
            return created;
        }),
    };
    const registration = { pushManager };
    const listeners = new Set<(event: { data: unknown }) => void>();
    const serviceWorker = {
        register: vi.fn(async () => {
            log.push("register");
            return registration;
        }),
        ready: Promise.resolve(registration),
        getRegistration: vi.fn(async () => registration),
        addEventListener: vi.fn(
            (_type: string, listener: (event: { data: unknown }) => void) =>
                listeners.add(listener),
        ),
        removeEventListener: vi.fn(
            (_type: string, listener: (event: { data: unknown }) => void) =>
                listeners.delete(listener),
        ),
        startMessages: vi.fn(),
    };
    const requestPermission = vi.fn(async () => {
        log.push("permission");
        return device.answer ?? "granted";
    });
    vi.stubGlobal("navigator", {
        userAgent: device.userAgent ?? ANDROID,
        maxTouchPoints: device.maxTouchPoints ?? 0,
        ...(device.standalone === undefined
            ? {}
            : { standalone: device.standalone }),
        ...(device.push === false ? {} : { serviceWorker }),
    });
    vi.stubGlobal("window", {
        matchMedia: () => ({ matches: device.displayStandalone ?? false }),
    });
    vi.stubGlobal(
        "PushManager",
        device.push === false ? undefined : class PushManager {},
    );
    vi.stubGlobal(
        "Notification",
        device.push === false
            ? undefined
            : {
                  permission: device.permission ?? "default",
                  requestPermission,
              },
    );
    return {
        log,
        pushManager,
        serviceWorker,
        requestPermission,
        existing,
        created,
        dispatch: (data: unknown) =>
            listeners.forEach((listener) => listener({ data })),
    };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("notificationSupport", () => {
    test.each([
        ["Android Chrome", { userAgent: ANDROID }, "supported"],
        [
            "Safari exposes PushManager but still needs installation",
            { userAgent: IPHONE, push: true, standalone: false },
            "needs-install",
        ],
        [
            "iPhone Home Screen app",
            { userAgent: IPHONE, standalone: true },
            "supported",
        ],
        [
            "iPhone Safari tab",
            { userAgent: IPHONE, push: false, standalone: false },
            "needs-install",
        ],
        [
            "iPad in desktop mode",
            { userAgent: IPAD_DESKTOP, maxTouchPoints: 5, push: false },
            "needs-install",
        ],
        [
            "iPhone Home Screen app without Web Push",
            { userAgent: IPHONE, push: false, displayStandalone: true },
            "unsupported",
        ],
        [
            "old Android browser",
            { userAgent: ANDROID, push: false },
            "unsupported",
        ],
        [
            "Mac without touch and without Web Push",
            { userAgent: IPAD_DESKTOP, push: false },
            "unsupported",
        ],
    ] as const)("%s → %s", (_name, device, expected) => {
        install(device);
        expect(notificationSupport()).toBe(expected);
    });
});

describe("notificationStatus", () => {
    test.each([
        [{ permission: "denied" }, "denied"],
        [{ permission: "default" }, "off"],
        [{ permission: "granted" }, "off"],
        [{ permission: "granted", existingKey: new Uint8Array([4]) }, "on"],
        [{ push: false, userAgent: IPHONE }, "needs-install"],
    ] as const)("%o → %s", async (device, expected) => {
        const env = install(device);
        expect(await notificationStatus()).toBe(expected);
        expect(env.requestPermission).not.toHaveBeenCalled();
    });
});

describe("enableNotifications", () => {
    test("refreshing an existing subscription never asks permission again", async () => {
        const env = install({
            permission: "granted",
            existingKey: Buffer.from(SERVER_KEY, "base64url"),
        });
        const save = vi.fn(async () => undefined);
        expect(await enableNotifications(SERVER_KEY, save)).toBe("on");
        expect(env.requestPermission).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalledWith(SUBSCRIPTION_JSON);
    });

    test("loading the module asks for nothing", async () => {
        const env = install();
        vi.resetModules();
        await import("@/live/notifications");
        expect(env.requestPermission).not.toHaveBeenCalled();
        expect(env.serviceWorker.register).not.toHaveBeenCalled();
    });

    test("asks permission first, then subscribes and saves", async () => {
        const env = install();
        const save = vi.fn(async () => undefined);
        expect(await enableNotifications(SERVER_KEY, save)).toBe("on");
        expect(env.log).toEqual(["permission", "register", "subscribe"]);
        expect(env.serviceWorker.register).toHaveBeenCalledWith("/live-sw.js", {
            scope: "/",
        });
        const [options] = env.pushManager.subscribe.mock.calls[0];
        expect(
            Buffer.from(options.applicationServerKey as Uint8Array).toString(
                "base64url",
            ),
        ).toBe(SERVER_KEY);
        expect(save).toHaveBeenCalledWith(SUBSCRIPTION_JSON);
    });

    test.each([
        ["denied", "denied"],
        ["default", "off"],
    ] as const)("permission %s → %s", async (answer, expected) => {
        const env = install({ answer });
        const save = vi.fn(async () => undefined);
        expect(await enableNotifications(SERVER_KEY, save)).toBe(expected);
        expect(env.serviceWorker.register).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    test("reports an error when the browser rejects the permission call", async () => {
        const env = install();
        env.requestPermission.mockRejectedValueOnce(new Error("Blocked"));
        const save = vi.fn(async () => undefined);
        expect(await enableNotifications(SERVER_KEY, save)).toBe("error");
        expect(save).not.toHaveBeenCalled();
    });

    test("needs install on an iPhone tab without asking", async () => {
        const env = install({ userAgent: IPHONE, push: false });
        const save = vi.fn(async () => undefined);
        expect(await enableNotifications(SERVER_KEY, save)).toBe(
            "needs-install",
        );
        expect(env.requestPermission).not.toHaveBeenCalled();
    });

    test("reuses a subscription for the same server key", async () => {
        const env = install({
            existingKey: Buffer.from(SERVER_KEY, "base64url"),
        });
        const save = vi.fn(async () => undefined);
        expect(await enableNotifications(SERVER_KEY, save)).toBe("on");
        expect(env.pushManager.subscribe).not.toHaveBeenCalled();
        expect(env.existing?.unsubscribe).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalledOnce();
    });

    test("replaces a subscription made for another server key", async () => {
        const env = install({ existingKey: new Uint8Array(65).fill(4) });
        const save = vi.fn(async () => undefined);
        expect(await enableNotifications(SERVER_KEY, save)).toBe("on");
        expect(env.existing?.unsubscribe).toHaveBeenCalledOnce();
        expect(env.pushManager.subscribe).toHaveBeenCalledOnce();
    });

    test("reports a backend failure", async () => {
        install();
        const save = vi.fn(async () => {
            throw new Error("offline");
        });
        expect(await enableNotifications(SERVER_KEY, save)).toBe("error");
    });

    test("reports a subscribe failure", async () => {
        const env = install();
        env.pushManager.subscribe.mockRejectedValueOnce(
            new DOMException("denied by push service", "AbortError"),
        );
        const save = vi.fn(async () => undefined);
        expect(await enableNotifications(SERVER_KEY, save)).toBe("error");
        expect(save).not.toHaveBeenCalled();
    });
});

describe("disableNotifications", () => {
    test("tells the backend before unsubscribing", async () => {
        const env = install({
            permission: "granted",
            existingKey: Buffer.from(SERVER_KEY, "base64url"),
        });
        const order: string[] = [];
        env.existing?.unsubscribe.mockImplementation(async () => {
            order.push("unsubscribe");
            return true;
        });
        const remove = vi.fn(async () => {
            order.push("backend");
        });
        expect(await disableNotifications(remove)).toBe("off");
        expect(remove).toHaveBeenCalledWith(SUBSCRIPTION_JSON);
        expect(order).toEqual(["backend", "unsubscribe"]);
    });

    test("keeps the subscription when the backend fails", async () => {
        const env = install({ existingKey: new Uint8Array([4]) });
        const remove = vi.fn(async () => {
            throw new Error("offline");
        });
        expect(await disableNotifications(remove)).toBe("error");
        expect(env.existing?.unsubscribe).not.toHaveBeenCalled();
    });

    test("is off when nothing is subscribed", async () => {
        install();
        const remove = vi.fn(async () => undefined);
        expect(await disableNotifications(remove)).toBe("off");
        expect(remove).not.toHaveBeenCalled();
    });
});

describe("registerLiveServiceWorker", () => {
    test("registers the root live worker", async () => {
        const env = install();
        expect(await registerLiveServiceWorker()).not.toBeNull();
        expect(env.serviceWorker.register).toHaveBeenCalledWith("/live-sw.js", {
            scope: "/",
        });
        expect(env.requestPermission).not.toHaveBeenCalled();
    });

    test("does nothing outside the root build", async () => {
        const env = install();
        vi.stubEnv("BASE_URL", "/JetLagHideAndSeek");
        try {
            expect(await registerLiveServiceWorker()).toBeNull();
        } finally {
            vi.unstubAllEnvs();
        }
        expect(env.serviceWorker.register).not.toHaveBeenCalled();
    });

    test("does nothing without Web Push", async () => {
        install({ userAgent: IPHONE, push: false });
        expect(await registerLiveServiceWorker()).toBeNull();
    });
});

describe("onLiveRefresh", () => {
    test("calls back only for refresh messages until stopped", () => {
        const env = install();
        const listener = vi.fn();
        const stop = onLiveRefresh(listener);
        expect(env.serviceWorker.startMessages).toHaveBeenCalled();
        env.dispatch({ type: "other" });
        env.dispatch(LIVE_REFRESH_MESSAGE);
        env.dispatch(null);
        env.dispatch({ type: LIVE_REFRESH_MESSAGE });
        expect(listener).toHaveBeenCalledOnce();
        stop();
        env.dispatch({ type: LIVE_REFRESH_MESSAGE });
        expect(listener).toHaveBeenCalledOnce();
    });
});
