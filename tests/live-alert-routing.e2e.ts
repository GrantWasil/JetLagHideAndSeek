import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import type { Invite } from "@/live/api";
import { starterSetup } from "@/live/board";
import {
    inviteLink,
    newCreateRequest,
    teamInvites,
} from "@/live/session/invite";
import { parseCatalog } from "@/live/transit";

const catalog = parseCatalog(
    JSON.parse(
        readFileSync(
            new URL("../public-live/live/denver-transit.json", import.meta.url),
            "utf8",
        ),
    ),
);
const SERVER_KEY = Buffer.alloc(65, 4);

let first: Record<"a" | "b", Invite>;
let second: Record<"a" | "b", Invite>;

test.beforeAll(async ({ playwright, baseURL }) => {
    const api = await playwright.request.newContext({ baseURL });
    const create = async () => {
        const request = newCreateRequest(
            starterSetup(catalog, "small", "2026-12-26"),
            crypto,
        );
        const response = await api.post("/api/games", { data: request });
        expect(response.status()).toBe(201);
        return teamInvites(request);
    };
    [first, second] = await Promise.all([create(), create()]);
    await api.dispose();
});

/** Lets the page use alerts without a push service or a permission prompt. */
async function allowAlerts(context: BrowserContext, baseURL: string) {
    await context.route("**/*", (route) =>
        route.request().url().startsWith(baseURL)
            ? route.continue()
            : route.abort(),
    );
    await context.route("**/api/games/*", async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        if (json.view)
            json.applicationServerKey = SERVER_KEY.toString("base64url");
        await route.fulfill({ response, json });
    });
    await context.addInitScript(
        (key) => {
            const subscription = {
                options: { applicationServerKey: new Uint8Array(key).buffer },
                toJSON: () => ({
                    endpoint: "https://push.invalid/test",
                    keys: { p256dh: "test", auth: "test" },
                }),
            };
            const registration = {
                pushManager: { getSubscription: async () => subscription },
            };
            const define = (target: object, name: string, value: unknown) =>
                Object.defineProperty(target, name, {
                    value,
                    configurable: true,
                });
            define(navigator, "standalone", true);
            define(
                navigator,
                "serviceWorker",
                Object.assign(new EventTarget(), {
                    ready: Promise.resolve(registration),
                    register: async () => registration,
                    getRegistration: async () => registration,
                    startMessages() {},
                }),
            );
            define(window, "PushManager", class {});
            define(window, "Notification", { permission: "granted" });
        },
        [...SERVER_KEY],
    );
}

/** Keeps each team's subscription as the Worker would, in arrival order. */
async function alertServer(context: BrowserContext) {
    const saved = new Set<string>();
    const holds = new Map<string, () => Promise<void>>();
    await context.route("**/api/games/*/subscriptions", async (route) => {
        const request = route.request();
        const token = request.headers().authorization.replace("Bearer ", "");
        const wait = holds.get(request.method());
        holds.delete(request.method());
        if (request.method() === "POST") {
            await wait?.();
            saved.add(token);
        } else {
            saved.delete(token);
            await wait?.();
        }
        await route.fulfill({ json: { ok: true } });
    });
    return {
        has: ({ token }: Invite) => saved.has(token),
        /** Holds a POST before it is saved, or a DELETE after it took effect. */
        holdNext(method: "POST" | "DELETE") {
            let sent = () => {};
            let release = () => {};
            const reached = new Promise<void>((resolve) => (sent = resolve));
            const released = new Promise<void>(
                (resolve) => (release = resolve),
            );
            holds.set(method, () => {
                sent();
                return released;
            });
            return {
                reached,
                async finish() {
                    release();
                    // Long enough for the page to answer with a request.
                    await sleep(300);
                },
            };
        },
    };
}

const button = (page: Page, name: string) =>
    page.getByRole("button", { name, exact: true });
const openTeam = (page: Page) =>
    page
        .getByRole("button", { name: /: teammates, alerts and invite$/ })
        .click();

/** Opens a team link. An app that is already open keeps its page. */
async function open(page: Page, invite: Invite, team: "Team A" | "Team B") {
    await page.goto(inviteLink("", invite));
    await expect(
        page.getByRole("heading", { name: new RegExp(`^${team} ·`) }),
    ).toBeVisible();
}

async function backToGames(page: Page) {
    await button(page, "Back to games").click();
    await expect(
        page.getByRole("region", { name: "Ongoing games" }),
    ).toBeVisible();
}

async function turnOn(page: Page, invite: Invite) {
    await open(page, invite, "Team A");
    await openTeam(page);
    await button(page, "Turn on alerts").click();
    await expect(button(page, "Turn off alerts")).toBeVisible();
}

type AlertServer = Awaited<ReturnType<typeof alertServer>>;

/** Reopens a game with alerts on, and stops while it renews them. */
async function renewing(page: Page, server: AlertServer) {
    await turnOn(page, first.a);
    const save = server.holdNext("POST");
    await page.reload();
    await save.reached;
    await openTeam(page);
    return save;
}

/** Coming back to the app shows alerts as on before a slow save finishes. */
async function comeBack(page: Page) {
    await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(button(page, "Turn off alerts")).toBeVisible();
}

let server: AlertServer;

test.beforeEach(async ({ context, baseURL }) => {
    await allowAlerts(context, baseURL ?? "");
    server = await alertServer(context);
});

test.afterEach(({ context }) =>
    context.unrouteAll({ behavior: "ignoreErrors" }),
);

test("going back to the list keeps a game's alerts on", async ({ page }) => {
    const save = await renewing(page, server);
    await backToGames(page);
    await save.finish();
    expect(server.has(first.a)).toBe(true);
});

test("opening another game keeps the first game's alerts on", async ({
    page,
}) => {
    const save = await renewing(page, server);
    await open(page, second.a, "Team A");
    await save.finish();
    expect(server.has(first.a)).toBe(true);
    expect(server.has(second.a)).toBe(false);
});

test("leaving removes alerts that were still being saved", async ({ page }) => {
    const save = await renewing(page, server);
    await button(page, "Leave on this phone").click();
    await save.finish();
    expect(server.has(first.a)).toBe(false);
});

test("closing a game drops an unfinished first opt-in", async ({ page }) => {
    await open(page, first.a, "Team A");
    await openTeam(page);
    const save = server.holdNext("POST");
    await button(page, "Turn on alerts").click();
    await save.reached;
    await backToGames(page);
    await save.finish();
    expect(server.has(first.a)).toBe(false);
});

test("switching teams removes only the old team's alerts", async ({ page }) => {
    await turnOn(page, second.a);
    const save = await renewing(page, server);
    await open(page, first.b, "Team B");
    await save.finish();
    expect(server.has(first.a)).toBe(false);
    expect(server.has(second.a)).toBe(true);
});

test("switching teams in another tab removes only the old team's alerts", async ({
    page,
    context,
}) => {
    const other = await context.newPage();
    await turnOn(other, second.a);
    const save = await renewing(page, server);
    await open(other, first.b, "Team B");
    await save.finish();
    expect(server.has(first.a)).toBe(false);
    expect(server.has(second.a)).toBe(true);
});

test("turning alerts off removes a save that arrives later", async ({
    page,
}) => {
    const save = await renewing(page, server);
    await comeBack(page);
    await button(page, "Turn off alerts").click();
    await expect(button(page, "Turn on alerts")).toBeVisible();
    await save.finish();
    expect(server.has(first.a)).toBe(false);
});

for (const closes of [false, true]) {
    test(`turning alerts off ${closes ? "and closing the game " : ""}wins before the server answers`, async ({
        page,
    }) => {
        const save = await renewing(page, server);
        await comeBack(page);
        const removal = server.holdNext("DELETE");
        await button(page, "Turn off alerts").click();
        await removal.reached;
        if (closes) await backToGames(page);
        await save.finish();
        expect(server.has(first.a)).toBe(false);
        await removal.finish();
        if (closes) {
            await open(page, first.a, "Team A");
            await openTeam(page);
        }
        await expect(button(page, "Turn on alerts")).toBeVisible();
        expect(server.has(first.a)).toBe(false);
    });
}
