import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { GameApi } from "@/live/client";
import {
    disableNotifications,
    enableNotifications,
    LIVE_REFRESH_MESSAGE,
    notificationStatus,
    notificationSupport,
    onLiveRefresh,
    registerLiveServiceWorker,
} from "@/live/notifications";
import type { Prefs } from "@/live/session/store";
import { type Alerts, useAlerts } from "@/live/session/useAlerts";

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

function later() {
    let answer!: () => void;
    const promise = new Promise<void>((resolve) => {
        answer = resolve;
    });
    return { promise, answer };
}

function track<T>(promise: Promise<T>): { value?: T } {
    const result: { value?: T } = {};
    void promise.then((value) => {
        result.value = value;
    });
    return result;
}

function install(device: Device = {}) {
    const log: string[] = [];
    const existing =
        device.existingKey === undefined || device.existingKey === null
            ? null
            : fakeSubscription(device.existingKey);
    const created = fakeSubscription(Buffer.from(SERVER_KEY, "base64url"));
    let subscribed = existing;
    const stalls: Promise<void>[] = [];
    const pushManager = {
        getSubscription: vi.fn(async () => subscribed),
        subscribe: vi.fn(async (options: PushSubscriptionOptionsInit) => {
            log.push("subscribe");
            expect(options.userVisibleOnly).toBe(true);
            await stalls.shift();
            subscribed = created;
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
        registration,
        serviceWorker,
        requestPermission,
        existing,
        created,
        stallSubscribe: () => {
            const subscribe = later();
            stalls.push(subscribe.promise);
            return subscribe.answer;
        },
        dispatch: (data: unknown) =>
            listeners.forEach((listener) => listener({ data })),
    };
}

afterEach(() => {
    vi.useRealTimers();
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

describe("a browser that stops answering after the player decides", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    test("a subscription as slow as a measured Google one (23.7 seconds) turns alerts on", async () => {
        const env = install({ permission: "granted" });
        const answer = env.stallSubscribe();
        const save = vi.fn(async () => undefined);
        const attempt = track(enableNotifications(SERVER_KEY, save));
        await vi.advanceTimersByTimeAsync(23_657);
        answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(attempt.value).toBe("on");
        expect(save).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION_JSON);
        expect(vi.getTimerCount()).toBe(0);
    });

    test("a stalled subscribe reports an error after a minute and never saves the late subscription", async () => {
        const env = install({ permission: "granted" });
        const answer = env.stallSubscribe();
        const save = vi.fn(async () => undefined);
        const attempt = track(enableNotifications(SERVER_KEY, save));
        await vi.advanceTimersByTimeAsync(59_999);
        expect(attempt.value).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(attempt.value).toBe("error");
        expect(vi.getTimerCount()).toBe(0);
        answer();
        await vi.advanceTimersByTimeAsync(100_000);
        expect(await notificationStatus()).toBe("on");
        expect(save).not.toHaveBeenCalled();
    });

    test("retrying after the late subscription arrives saves it without subscribing again", async () => {
        const env = install({ permission: "granted" });
        const answer = env.stallSubscribe();
        const save = vi.fn(async () => undefined);
        const first = track(enableNotifications(SERVER_KEY, save));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(first.value).toBe("error");
        answer();
        await vi.advanceTimersByTimeAsync(100_000);
        const retry = track(enableNotifications(SERVER_KEY, save));
        await vi.advanceTimersByTimeAsync(0);
        expect(retry.value).toBe("on");
        expect(env.pushManager.subscribe).toHaveBeenCalledOnce();
        expect(save).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION_JSON);
        expect(vi.getTimerCount()).toBe(0);
    });

    test("retrying after a timeout succeeds while the first request still hangs, and its late answer saves nothing", async () => {
        const env = install({ permission: "granted" });
        const answerFirst = env.stallSubscribe();
        const save = vi.fn(async () => undefined);
        const first = track(enableNotifications(SERVER_KEY, save));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(first.value).toBe("error");
        const retry = track(enableNotifications(SERVER_KEY, save));
        await vi.advanceTimersByTimeAsync(0);
        expect(retry.value).toBe("on");
        expect(save).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION_JSON);
        answerFirst();
        await vi.advanceTimersByTimeAsync(100_000);
        expect(save).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });

    test("a service worker that never becomes ready reports an error, then recovers once it does", async () => {
        const env = install({ permission: "granted" });
        const ready = later();
        env.serviceWorker.ready = ready.promise.then(() => env.registration);
        const save = vi.fn(async () => undefined);
        const first = track(enableNotifications(SERVER_KEY, save));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(first.value).toBe("error");
        expect(vi.getTimerCount()).toBe(0);
        ready.answer();
        const retry = track(enableNotifications(SERVER_KEY, save));
        await vi.advanceTimersByTimeAsync(0);
        expect(retry.value).toBe("on");
        expect(save).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION_JSON);
    });

    test("waits as long as the player takes to answer the permission prompt", async () => {
        const env = install();
        const decided = later();
        env.requestPermission.mockImplementationOnce(async () => {
            await decided.promise;
            return "granted";
        });
        const save = vi.fn(async () => undefined);
        const attempt = track(enableNotifications(SERVER_KEY, save));
        await vi.advanceTimersByTimeAsync(120_000);
        expect(attempt.value).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
        decided.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(attempt.value).toBe("on");
        expect(save).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION_JSON);
        expect(vi.getTimerCount()).toBe(0);
    });

    test("a status check the browser never answers reports an error after 20 seconds", async () => {
        const env = install({ permission: "granted" });
        const found = later();
        env.serviceWorker.getRegistration.mockImplementationOnce(async () => {
            await found.promise;
            return env.registration;
        });
        const status = track(notificationStatus());
        await vi.advanceTimersByTimeAsync(19_999);
        expect(status.value).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(status.value).toBe("error");
        expect(vi.getTimerCount()).toBe(0);
        found.answer();
    });
});

const INVITE = {
    gameId: "0b6f1c2e-6a59-4c1f-9d7e-3a2b1c0d9e8f",
    token: `${"A".repeat(42)}A`,
};
const DEVICE = "6a591c2e-0b6f-4c1f-9d7e-3a2b1c0d9e8f";

function openPhone(start: Prefs) {
    const listeners = new Map<string, Set<() => void>>();
    const page = {
        visibilityState: "visible",
        activeElement: null,
        addEventListener: (type: string, listener: () => void) =>
            listeners.set(
                type,
                (listeners.get(type) ?? new Set()).add(listener),
            ),
        removeEventListener: (type: string, listener: () => void) =>
            listeners.get(type)?.delete(listener),
    };
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", { ...window, HTMLIFrameElement: class {} });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const saved = { value: true, at: 0, ok: true } as const;
    const api = {
        subscribe: vi.fn(async () => saved),
        unsubscribe: vi.fn(async () => saved),
    };
    let prefs = start;
    let alerts!: Alerts;
    let show!: (prefs: Prefs) => void;
    const savePrefs = (next: Prefs) => {
        prefs = next;
        show(next);
    };
    function Phone({ serverKey }: { serverKey: string | null }) {
        const [current, setCurrent] = useState(start);
        show = setCurrent;
        alerts = useAlerts(
            api as unknown as GameApi,
            INVITE,
            serverKey,
            current,
            savePrefs,
        );
        return null;
    }
    const root = createRoot({
        nodeType: 1,
        tagName: "DIV",
        namespaceURI: "http://www.w3.org/1999/xhtml",
        ownerDocument: page,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    } as unknown as Element);
    const step = (work: () => void) =>
        act(async () => {
            work();
            await vi.advanceTimersByTimeAsync(0);
        });
    return {
        api,
        prefs: () => prefs,
        state: () => alerts.state,
        open: (serverKey: string | null = SERVER_KEY) =>
            step(() => root.render(createElement(Phone, { serverKey }))),
        turnOn: () => step(() => alerts.turnOn()),
        turnOff: () => step(() => alerts.turnOff()),
        rename: (name: string) => step(() => savePrefs({ ...prefs, name })),
        comeBack: () =>
            step(() => listeners.get("visibilitychange")?.forEach((l) => l())),
        leave: () => step(() => root.unmount()),
        wait: (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms)),
    };
}

describe("useAlerts", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    test("while the phone is checking a configured server, it does not report a missing key", async () => {
        const env = install({ permission: "granted" });
        const ready = later();
        env.serviceWorker.getRegistration.mockImplementationOnce(async () => {
            await ready.promise;
            return env.registration;
        });
        const phone = openPhone({ deviceId: DEVICE, alerts: false });
        await phone.open(null);
        expect(phone.state()).toBe("no-key");
        await phone.open();
        expect(phone.state()).toBe("working");
        ready.answer();
        await phone.wait(0);
        expect(phone.state()).toBe("off");
        await phone.leave();
    });

    test("opening a game with alerts on re-registers this phone without asking again", async () => {
        const env = install({
            permission: "granted",
            existingKey: Buffer.from(SERVER_KEY, "base64url"),
        });
        const phone = openPhone({ deviceId: DEVICE, alerts: true });
        await phone.open();
        expect(phone.state()).toBe("on");
        expect(phone.api.subscribe).toHaveBeenCalledExactlyOnceWith(
            INVITE,
            DEVICE,
            SUBSCRIPTION_JSON,
        );
        expect(env.requestPermission).not.toHaveBeenCalled();
    });

    test("leaving the game before the browser subscribes never saves the subscription or turns alerts back on", async () => {
        const env = install();
        const answer = env.stallSubscribe();
        const phone = openPhone({ deviceId: DEVICE, alerts: false });
        await phone.open();
        await phone.turnOn();
        expect(env.requestPermission).toHaveBeenCalledOnce();
        await phone.leave();
        answer();
        await phone.wait(100_000);
        expect(phone.api.subscribe).not.toHaveBeenCalled();
        expect(phone.prefs()).toEqual({ deviceId: DEVICE, alerts: false });
    });

    test("leaving while a subscription is being saved removes it after the server responds", async () => {
        install({ permission: "granted" });
        const phone = openPhone({ deviceId: DEVICE, alerts: false });
        await phone.open();
        const stored = later();
        phone.api.subscribe.mockImplementationOnce(async () => {
            await stored.promise;
            return { ok: true, value: true, at: 0 };
        });
        await phone.turnOn();
        await phone.leave();
        expect(phone.api.unsubscribe).not.toHaveBeenCalled();
        stored.answer();
        await phone.wait(0);
        expect(phone.prefs()).toEqual({ deviceId: DEVICE, alerts: false });
        expect(phone.api.unsubscribe).toHaveBeenCalledExactlyOnceWith(
            INVITE,
            DEVICE,
        );
    });

    test("leaving the game while alerts re-register never saves the subscription again", async () => {
        const env = install({ permission: "granted" });
        const answer = env.stallSubscribe();
        const phone = openPhone({ deviceId: DEVICE, alerts: true });
        await phone.open();
        expect(phone.state()).toBe("working");
        await phone.leave();
        answer();
        await phone.wait(100_000);
        expect(phone.api.subscribe).not.toHaveBeenCalled();
    });

    test("a name changed while alerts turn on is kept", async () => {
        const env = install({ permission: "granted" });
        const answer = env.stallSubscribe();
        const phone = openPhone({ deviceId: DEVICE, alerts: false });
        await phone.open();
        await phone.turnOn();
        await phone.rename("Ana");
        answer();
        await phone.wait(0);
        expect(phone.state()).toBe("on");
        expect(phone.prefs()).toEqual({
            deviceId: DEVICE,
            name: "Ana",
            alerts: true,
        });
    });

    test("coming back to the game while alerts turn on keeps waiting for that request", async () => {
        const env = install({ permission: "granted" });
        const answer = env.stallSubscribe();
        const phone = openPhone({ deviceId: DEVICE, alerts: false });
        await phone.open();
        await phone.turnOn();
        await phone.comeBack();
        expect(phone.state()).toBe("working");
        answer();
        await phone.wait(0);
        expect(phone.state()).toBe("on");
        expect(phone.api.subscribe).toHaveBeenCalledOnce();
    });

    test("coming back while alerts turn off never saves the subscription again", async () => {
        install({
            permission: "granted",
            existingKey: Buffer.from(SERVER_KEY, "base64url"),
        });
        const phone = openPhone({ deviceId: DEVICE, alerts: true });
        await phone.open();
        const removed = later();
        phone.api.unsubscribe.mockImplementationOnce(async () => {
            await removed.promise;
            return { ok: true, value: true, at: 0 };
        });
        await phone.turnOff();
        await phone.wait(61_000);
        await phone.comeBack();
        removed.answer();
        await phone.wait(0);
        expect(phone.state()).toBe("off");
        expect(phone.prefs()).toEqual({ deviceId: DEVICE, alerts: false });
        expect(phone.api.subscribe).toHaveBeenCalledOnce();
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
