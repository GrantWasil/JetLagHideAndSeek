import { readFileSync } from "node:fs";

import { describe, expect, test, vi } from "vitest";

const SOURCE = readFileSync(
    new URL("../public-live/live-sw.js", import.meta.url),
    "utf8",
);
const ORIGIN = "https://live.example.invalid";
const DEVICE_A = "3f2b8c1e-5a47-4d09-9c3e-7b1f0a6d2e84";
const DEVICE_B = "a81d4c70-92ef-4b36-8f15-0c7e6b9d3a52";

function fakeClient(path: string) {
    return {
        url: `${ORIGIN}${path}`,
        postMessage: vi.fn(),
        focus: vi.fn(async () => undefined),
    };
}

type Handler = (event: Record<string, unknown>) => void;

function boot(windows: ReturnType<typeof fakeClient>[] = []) {
    const handlers = new Map<string, Handler>();
    const self = {
        addEventListener: (type: string, handler: Handler) =>
            handlers.set(type, handler),
        skipWaiting: vi.fn(async () => undefined),
        registration: {
            showNotification: vi.fn<
                (title: string, options: NotificationOptions) => Promise<void>
            >(async () => undefined),
        },
        clients: {
            matchAll: vi.fn(async () => windows),
            openWindow: vi.fn<(url: string) => Promise<null>>(async () => null),
            claim: vi.fn(async () => undefined),
        },
    };
    new Function("self", SOURCE)(self);
    async function fire(type: string, event: Record<string, unknown> = {}) {
        const pending: Promise<unknown>[] = [];
        handlers.get(type)?.({
            ...event,
            waitUntil: (promise: Promise<unknown>) => pending.push(promise),
        });
        await Promise.all(pending);
    }
    function tray() {
        const byTag = new Map(
            self.registration.showNotification.mock.calls.map(
                ([title, options]) => [
                    options.tag,
                    { title, ...options, close: vi.fn() },
                ],
            ),
        );
        return [...byTag.values()];
    }
    return { self, handlers, fire, tray };
}

const payload = (value: unknown) => ({
    json: () => (typeof value === "string" ? JSON.parse(value) : value),
});

describe("live service worker", () => {
    test("handles only lifecycle, push and click events", () => {
        const { handlers } = boot();
        expect([...handlers.keys()].sort()).toEqual([
            "activate",
            "install",
            "notificationclick",
            "push",
        ]);
    });

    test("activates immediately and claims open pages", async () => {
        const { self, fire } = boot();
        await fire("install");
        await fire("activate");
        expect(self.skipWaiting).toHaveBeenCalled();
        expect(self.clients.claim).toHaveBeenCalled();
    });

    test("shows the generic title and asks open pages to refresh", async () => {
        const page = fakeClient("/");
        const { self, fire } = boot([page]);
        await fire("push", { data: payload({ title: "New question" }) });
        expect(self.registration.showNotification).toHaveBeenCalledWith(
            "New question",
            {
                tag: "live-round",
                renotify: true,
                icon: "/live/icon-192.png",
            },
        );
        expect(page.postMessage).toHaveBeenCalledWith({
            type: "live-refresh",
        });
        expect(page.focus).not.toHaveBeenCalled();
    });

    test.each([
        ["no payload", null],
        ["invalid JSON", payload("{not json")],
        ["missing title", payload({ body: "Union Station" })],
        ["non-string title", payload({ title: 4 })],
        ["empty title", payload({ title: "" })],
        ["oversized title", payload({ title: "x".repeat(65) })],
    ])("falls back to a generic title for %s", async (_name, data) => {
        const { self, fire } = boot();
        await fire("push", { data });
        expect(self.registration.showNotification).toHaveBeenCalledWith(
            "Game update",
            expect.any(Object),
        );
    });

    test("click focuses the root page and signals a refresh", async () => {
        const other = fakeClient("/some/page");
        const root = fakeClient("/");
        const { self, fire } = boot([other, root]);
        const close = vi.fn();
        await fire("notificationclick", { notification: { close } });
        expect(close).toHaveBeenCalled();
        expect(root.focus).toHaveBeenCalled();
        expect(root.postMessage).toHaveBeenCalledWith({
            type: "live-refresh",
        });
        expect(other.focus).not.toHaveBeenCalled();
        expect(self.clients.openWindow).not.toHaveBeenCalled();
    });

    test("click opens the clean root when no root page is open", async () => {
        const other = fakeClient("/some/page");
        const { self, fire } = boot([other]);
        await fire("notificationclick", { notification: { close: vi.fn() } });
        expect(self.clients.openWindow).toHaveBeenCalledWith("/");
        expect(other.focus).not.toHaveBeenCalled();
    });

    test("click opens the clean root when no page is open", async () => {
        const { self, fire } = boot();
        await fire("notificationclick", { notification: { close: vi.fn() } });
        expect(self.clients.openWindow).toHaveBeenCalledWith("/");
        expect(self.clients.matchAll).toHaveBeenCalledWith({
            type: "window",
            includeUncontrolled: true,
        });
    });

    test("alerts for two games stay side by side and open their own game", async () => {
        const { self, fire, tray } = boot();
        await fire("push", {
            data: payload({ title: "New question", deviceId: DEVICE_A }),
        });
        await fire("push", {
            data: payload({ title: "Answer received", deviceId: DEVICE_B }),
        });
        const notices = tray();
        expect(notices.map(({ title }) => title)).toEqual([
            "New question",
            "Answer received",
        ]);

        for (const notification of notices) {
            await fire("notificationclick", { notification });
            expect(notification.close).toHaveBeenCalled();
        }
        expect(self.clients.openWindow.mock.calls).toEqual([
            [`/#notice=${DEVICE_A}`],
            [`/#notice=${DEVICE_B}`],
        ]);
    });

    test("a newer alert for the same game replaces the older one", async () => {
        const { self, fire, tray } = boot();
        for (const title of ["New question", "Hiding time is up"]) {
            await fire("push", {
                data: payload({ title, deviceId: DEVICE_A }),
            });
        }
        expect(tray().map(({ title }) => title)).toEqual(["Hiding time is up"]);
        expect(self.registration.showNotification).toHaveBeenLastCalledWith(
            "Hiding time is up",
            expect.objectContaining({ renotify: true }),
        );
    });

    test("a game alert refreshes open pages, and its click leaves them alone", async () => {
        const root = fakeClient("/");
        const { fire, tray } = boot([root]);
        await fire("push", {
            data: payload({ title: "New question", deviceId: DEVICE_A }),
        });
        expect(root.postMessage).toHaveBeenCalledExactlyOnceWith({
            type: "live-refresh",
        });

        const [notification] = tray();
        await fire("notificationclick", { notification });
        expect(root.postMessage).toHaveBeenCalledOnce();
        expect(root.focus).not.toHaveBeenCalled();
    });

    const INVALID_IDS: [string, unknown][] = [
        ["null", null],
        ["a number", 4],
        ["an empty string", ""],
        ["a list holding an id", [DEVICE_A]],
        ["a UUID of another version", DEVICE_A.replace("-4d09-", "-1d09-")],
        ["a UUID of another variant", DEVICE_A.replace("-9c3e-", "-cc3e-")],
        ["an uppercase id", DEVICE_A.toUpperCase()],
        ["an id with a suffix", `${DEVICE_A}&join=x`],
        ["an id with a trailing newline", `${DEVICE_A}\n`],
        ["a URL", "https://evil.example/"],
    ];

    test.each(INVALID_IDS)(
        "an alert whose id is %s keeps its title and opens the root",
        async (_name, deviceId) => {
            const root = fakeClient("/");
            const { self, fire, tray } = boot([root]);
            await fire("push", {
                data: payload({ title: "New question", deviceId }),
            });
            expect(self.registration.showNotification).toHaveBeenCalledWith(
                "New question",
                {
                    tag: "live-round",
                    renotify: true,
                    icon: "/live/icon-192.png",
                },
            );

            const [notification] = tray();
            await fire("notificationclick", { notification });
            expect(root.focus).toHaveBeenCalled();
            expect(self.clients.openWindow).not.toHaveBeenCalled();
        },
    );

    test.each(INVALID_IDS)(
        "click on a notice holding %s opens the clean root",
        async (_name, data) => {
            const { self, fire } = boot();
            await fire("notificationclick", {
                notification: { data, close: vi.fn() },
            });
            expect(self.clients.openWindow.mock.calls).toEqual([["/"]]);
        },
    );
});
