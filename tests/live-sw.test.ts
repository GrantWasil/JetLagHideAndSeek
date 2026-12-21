import { readFileSync } from "node:fs";

import { describe, expect, test, vi } from "vitest";

const SOURCE = readFileSync(
    new URL("../public/live-sw.js", import.meta.url),
    "utf8",
);
const ORIGIN = "https://live.example.invalid";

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
        registration: { showNotification: vi.fn(async () => undefined) },
        clients: {
            matchAll: vi.fn(async () => windows),
            openWindow: vi.fn(async () => null),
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
    return { self, handlers, fire };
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
                icon: "/android-chrome-192x192.png",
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
});
