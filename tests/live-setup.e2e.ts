import { readFileSync } from "node:fs";

import { expect, type Locator, type Page, test } from "@playwright/test";

import type { Point, Setup } from "@/live/board";
import {
    createBoard,
    MEDIUM_BOUNDARY,
    ringAreaSqMi,
    SMALL_BOUNDARY,
    starterSetup,
} from "@/live/board";
import { createPlan } from "@/live/plan";
import { formatArea, stopsInside } from "@/live/setup/draft";
import { parseCatalog, serviceDay } from "@/live/transit";

import { expectFocusStays, historyEntry } from "./live-focus";
import {
    expectWholeLine,
    linePath,
    markAt,
    NO_STOP_NEARBY,
    OSAGE,
    pickFromLine,
    type Place,
    spotOf,
    tapPlace,
    W,
} from "./live-line-map";
import type { CreateLog } from "./live-setup-harness";

const catalog = parseCatalog(
    JSON.parse(
        readFileSync(
            new URL("../public-live/live/denver-transit.json", import.meta.url),
            "utf8",
        ),
    ),
);
const TILE = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48/4TAAWYAs6Ajxp/AAAAAElFTkSuQmCC",
    "base64",
);

async function open(page: Page, query = ""): Promise<string[]> {
    await page.clock.install({ time: new Date("2026-12-22T05:30:00Z") });
    const outside: string[] = [];
    page.on("request", (request) => {
        const url = new URL(request.url());
        if (
            url.protocol.startsWith("http") &&
            url.hostname !== "127.0.0.1" &&
            url.hostname !== "tile.openstreetmap.org"
        ) {
            outside.push(url.href);
        }
    });
    if (process.env.LIVE_SETUP_TILES !== "osm") {
        await page.route("https://tile.openstreetmap.org/**", (route) =>
            route.fulfill({ contentType: "image/png", body: TILE }),
        );
    }
    await page.goto(`/${query}`);
    await expect(
        page.locator(query.includes("play") ? ".game-map" : ".summary__count"),
    ).toContainText(query.includes("play") ? "OpenStreetMap" : "stops");
    return outside;
}

async function stopCount(page: Page): Promise<number> {
    const text = await page
        .locator(".summary__count strong")
        .first()
        .textContent();
    return Number(text?.replace(/,/g, ""));
}

async function created(page: Page): Promise<Setup[]> {
    return page.evaluate(() => window.liveSetup?.created ?? []);
}

async function requests(page: Page): Promise<CreateLog[]> {
    return page.evaluate(() => window.liveSetup?.requests ?? []);
}

async function center(locator: Locator) {
    const box = await locator.boundingBox();
    if (!box) throw new Error("not visible");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function tap(page: Page, touch: boolean, x: number, y: number) {
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
}

async function drag(
    page: Page,
    from: { x: number; y: number },
    to: { x: number; y: number },
) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
        await page.evaluate(() => new Promise(requestAnimationFrame));
        await page.mouse.move(
            from.x + ((to.x - from.x) * i) / steps,
            from.y + ((to.y - from.y) * i) / steps,
        );
    }
    await page.mouse.up();
}

async function shot(page: Page, name: string) {
    const path = test.info().outputPath(`${name}.png`);
    await page.screenshot({ path });
    await test.info().attach(name, { path, contentType: "image/png" });
}

async function findStops(page: Page) {
    await page.getByRole("button", { name: "Find stops" }).click();
    await expect(
        page.getByRole("button", { name: "Use these stops" }),
    ).toBeVisible({ timeout: 45_000 });
}

const railStation = (page: Page) =>
    page.locator(".stop-row__main", { hasText: "Rail" }).first();

const SPACED = "Spaced Rail + Bus";
type Method = typeof SPACED | "Different starts" | "One start";
const method = (page: Page, name: Method) => page.getByRole("radio", { name });

async function applySuggestion(page: Page, name: Method = SPACED) {
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, name).check();
    await findStops(page);
    await page.getByRole("button", { name: "Use these stops" }).click();
    await expect(
        page.getByRole("button", { name: "Suggest again" }),
    ).toBeFocused();
}

async function markPixels(root: Page | Locator) {
    return root
        .locator(".leaflet-live-stops-pane canvas")
        .evaluateAll((tiles) => {
            const marks = { excluded: 0, reached: 0, bus: 0, rail: 0 };
            for (const tile of tiles as HTMLCanvasElement[]) {
                const { data } = tile
                    .getContext("2d")!
                    .getImageData(0, 0, tile.width, tile.height);
                for (let i = 0; i < data.length; i += 4) {
                    if (data[i + 3] <= 200) continue;
                    const [r, g, b] = data.subarray(i, i + 3);
                    if (r > 180 && g < 70) marks.excluded++;
                    if (r < 40 && g > 100 && b < 80) marks.reached++;
                    if (r < 40 && g < 110 && b > 180) marks.bus++;
                    if (r < 40 && g < 60 && b < 80) marks.rail++;
                }
            }
            return marks;
        });
}

const excludedMarks = async (page: Page) => (await markPixels(page)).excluded;
const reachedMarks = async (page: Page) => (await markPixels(page)).reached;

const PHONES = [
    { width: 320, height: 568 },
    { width: 360, height: 640 },
    { width: 390, height: 664 },
    { width: 480, height: 320 },
    { width: 540, height: 328 },
    { width: 568, height: 320 },
    { width: 667, height: 331 },
    { width: 750, height: 342 },
    { width: 844, height: 390 },
];

function borderOnScreen(map: Element) {
    const frame = map.getBoundingClientRect();
    const covers = [
        ...document.querySelectorAll(
            ".map-tools .icon-button, .map-legend, .map-badge, .map-retry, .leaflet-control-attribution",
        ),
    ].map((cover) => ({
        name:
            cover.getAttribute("aria-label") ??
            cover.textContent?.trim() ??
            cover.className,
        box: cover.getBoundingClientRect(),
    }));
    const [line] = [
        ...map.querySelectorAll<SVGPathElement>(".leaflet-overlay-pane path"),
    ]
        .filter((path) => path.getAttribute("stroke") !== "none")
        .sort((a, b) => b.getTotalLength() - a.getTotalLength());
    const length = line?.getTotalLength() ?? 0;
    if (!length) return { hidden: ["the whole border"], fills: 0 };
    const toScreen = line.getScreenCTM()!;
    const points = Array.from({ length: 401 }, (_, i) =>
        line.getPointAtLength((length * i) / 400).matrixTransform(toScreen),
    );
    const within = ({ x, y }: DOMPoint, box: DOMRect) =>
        x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    const hidden = covers
        .filter(({ box }) => points.some((point) => within(point, box)))
        .map(({ name }) => `under ${name}`);
    if (!points.every((point) => within(point, frame)))
        hidden.push("outside the map");
    const xs = points.map(({ x }) => x);
    const ys = points.map(({ y }) => y);
    return {
        hidden,
        fills: Math.max(
            (Math.max(...xs) - Math.min(...xs)) / frame.width,
            (Math.max(...ys) - Math.min(...ys)) / frame.height,
        ),
    };
}

async function expectWholeBorder(page: Page, fills = 0.7) {
    const map = page.locator(".game-map");
    let last = "";
    let border = { hidden: ["not measured"], fills: 0 };
    await expect
        .poll(
            async () => {
                border = await map.evaluate(borderOnScreen);
                const steady = JSON.stringify(border) === last;
                last = JSON.stringify(border);
                return steady;
            },
            { intervals: [350] },
        )
        .toBe(true);
    expect(border.hidden).toEqual([]);
    expect(border.fills).toBeGreaterThan(fills);
}

async function streetView(page: Page) {
    await page.waitForTimeout(700);
    await expect(page.locator(".leaflet-pan-anim")).toHaveCount(0);
    return page.locator(".game-map").evaluate((map) => {
        const tile = map.querySelector<HTMLImageElement>(
            "img.leaflet-tile-loaded",
        )!;
        const [z, x, y] = tile.src.match(/\d+/g)!.map(Number);
        const at = tile.getBoundingClientRect();
        const frame = map.getBoundingClientRect();
        return {
            zoom: z + Math.log2(at.width / 256),
            x: x * at.width + frame.x + frame.width / 2 - at.x,
            y: y * at.height + frame.y + frame.height / 2 - at.y,
        };
    });
}

async function expectSameView(
    page: Page,
    before: Awaited<ReturnType<typeof streetView>>,
) {
    const after = await streetView(page);
    expect(after.zoom).toBeCloseTo(before.zoom, 3);
    expect(Math.abs(after.x - before.x)).toBeLessThan(3);
    expect(Math.abs(after.y - before.y)).toBeLessThan(3);
}

test("creates today's Medium preset, the same board for both teams", async ({
    page,
}) => {
    const outside = await open(page);
    const total = await stopCount(page);
    expect(total).toBeGreaterThan(100);

    const create = page.getByRole("button", { name: "Create game" });
    const box = await create.boundingBox();
    const viewport = page.viewportSize();
    expect(box && viewport && box.y + box.height <= viewport.height).toBe(true);

    await page.getByRole("button", { name: "Join game" }).click();
    expect(await page.evaluate(() => window.liveSetup?.joins)).toBe(1);

    await create.click();
    const [setup] = await created(page);
    expect(setup).toMatchObject({
        size: "medium",
        date: "2026-12-21",
        hidingMinutes: 60,
        radiusMiles: 0.25,
        excludedStopIds: [],
    });
    const result = createBoard(catalog, setup);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.board.stops).toHaveLength(total);
    await shot(page, "game");
    expect(outside).toEqual([]);
});

test("lets the organizer inspect and exclude a zone that crosses the border", async ({
    page,
}) => {
    await open(page);
    await page.getByLabel("Game date").fill("2026-12-21");
    await expect(page.getByRole("banner")).toContainText(
        "Mon, Dec 21 · 60 min to hide",
    );
    const total = await stopCount(page);
    await page.getByRole("tab", { name: "Border" }).click();
    await page
        .getByRole("button", { name: "Review 1 zone at the border" })
        .click();
    const edge = page.getByRole("region", { name: /Zones at the border/ });
    await expect(edge).toContainText(/Golden Station/);
    await edge.getByRole("button", { name: /Exclude/ }).click();
    await expect(edge).toHaveCount(0);
    expect(await stopCount(page)).toBe(total - 1);
    await page
        .getByRole("button", { name: /Restore .*Golden Station/ })
        .click();
    await expect(edge).toBeVisible();
    expect(await stopCount(page)).toBe(total);
    await page.getByRole("tab", { name: "Game" }).click();
    await page.getByRole("radio", { name: "Small" }).check();
    await expect(page.getByRole("banner")).toContainText(
        "Mon, Dec 21 · 30 min to hide",
    );
    await page.getByRole("tab", { name: "Border" }).click();
    await expect(
        page.getByRole("region", { name: "Small guide" }),
    ).toContainText("30–100");
    await expect(
        page.getByRole("button", { name: /zones? at the border/ }),
    ).toHaveCount(0);
});

test("can restore excluded stops after changing to a day without service", async ({
    page,
}) => {
    await open(page);
    const date = page.getByLabel("Game date");
    const stops = page.getByRole("tab", { name: /Stops/ });
    await date.fill("2026-12-21");
    await page.getByRole("tab", { name: /Routes/ }).click();
    await page.getByRole("button", { name: /All bus/ }).click();
    await stops.click();
    const name = "Josephine St & 40th Ave";
    await page.getByRole("searchbox").fill(name);
    await page
        .getByRole("button", { name: "Exclude " + name, exact: true })
        .click();
    await page.getByRole("tab", { name: "Game" }).click();
    await date.fill("2027-01-04");
    await stops.click();
    await expect(page.getByText("No service on this date")).toBeVisible();
    await page
        .getByRole("button", { name: "Restore " + name, exact: true })
        .click();
    await expect(page.getByText("Excluded stops (0)")).toBeVisible();
    await page.getByRole("button", { name: "Create game" }).click();
    expect((await created(page))[0].excludedStopIds).toEqual([]);
});

test("explains the schedule window and keeps numbers draft-safe", async ({
    page,
}) => {
    await open(page);
    const date = page.getByLabel("Game date");
    await date.fill("2027-06-01");
    await expect(page.locator("#setup-date-help")).toHaveText(
        /covers Sep 27, 2026 to Mar 27, 2027/,
    );
    await page.getByRole("button", { name: "Create game" }).click();
    await expect(date).toBeFocused();
    expect(await created(page)).toEqual([]);

    await date.fill("2026-12-26");
    await expect(page.locator("#setup-date-help")).toContainText(
        "Saturday, Dec 26, 2026",
    );

    const minutes = page.getByLabel("Hiding time");
    await minutes.fill("");
    await expect(page.locator("#setup-hidingMinutes-help")).toHaveText(
        "Enter whole minutes from 1 to 180.",
    );
    await expect(page.locator(".foot-message")).toHaveText(
        "Enter whole minutes from 1 to 180.",
    );
    await minutes.fill("45");
    await page.getByLabel("Zone radius").fill(".5");
    await shot(page, "fields");
    await page.getByRole("button", { name: "Create game" }).click();
    expect((await created(page))[0]).toMatchObject({
        date: "2026-12-26",
        hidingMinutes: 45,
        radiusMiles: 0.5,
    });
});

test("route counts follow scheduled service across the January change", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    const routes = page.getByRole("tab", { name: /Routes/ });
    const rail = page.getByRole("button", { name: /All rail/ });
    await page.getByLabel("Game date").fill("2027-01-03");
    await routes.click();
    await expect(routes).toContainText("8");
    await expect(rail).toContainText("8/8");
    await expect(page.getByText("No service on this date")).toHaveCount(2);
    await page.getByRole("tab", { name: "Game" }).click();
    await page.getByLabel("Game date").fill("2026-12-21");
    await routes.click();
    await expect(routes).toContainText("10");
    await expect(rail).toContainText("10/10");
    await expect(page.getByText("No service on this date")).toHaveCount(0);
});

test("chooses routes in bulk and by search", async ({ page }) => {
    const outside = await open(page);
    const start = await stopCount(page);
    await page.getByRole("tab", { name: /Routes/ }).click();

    await page.getByRole("button", { name: "None" }).click();
    expect(await stopCount(page)).toBe(0);
    await expect(page.locator(".foot-message")).toContainText(
        "No stops are in the game",
    );
    await page.getByRole("button", { name: "Create game" }).click();
    expect(await created(page)).toEqual([]);

    const allBus = page.getByRole("button", { name: /All bus/ });
    const before = Date.now();
    await allBus.click();
    await expect.poll(() => stopCount(page)).toBeGreaterThan(2000);
    const busMs = Date.now() - before;
    test.info().annotations.push({
        type: "all-bus-ms",
        description: String(busMs),
    });
    expect(busMs).toBeLessThan(1500);
    await expect(allBus).toHaveAttribute("aria-pressed", "true");
    await shot(page, "all-bus");
    await allBus.click();
    await page.getByRole("button", { name: /All rail/ }).click();
    const railOnly = await stopCount(page);
    expect(railOnly).toBeGreaterThan(0);
    expect(railOnly).toBeLessThan(start);

    await page.getByLabel("Search routes").fill("15");
    const row = page.locator(".route-row", { hasText: "East Colfax" }).first();
    await expect(row).toBeVisible();
    await row.locator("input").check();
    await expect.poll(() => stopCount(page)).toBeGreaterThan(railOnly);
    await shot(page, "routes");

    await page.getByRole("button", { name: "Create game" }).click();
    const [setup] = await created(page);
    expect(setup.routeIds).toContain("15");
    expect(setup.routeIds).not.toContain("0");
    expect(createBoard(catalog, setup).ok).toBe(true);
    expect(outside).toEqual([]);
});

test("excludes and restores stops from search and from the map", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    const start = await stopCount(page);
    await page.getByRole("tab", { name: /Stops/ }).click();
    await page
        .getByLabel("Search stops inside the border")
        .fill("Union Station");
    const first = page
        .locator(".stop-row", {
            has: page.getByRole("button", { name: /^Exclude/ }),
        })
        .first();
    const name = await first.locator(".stop-row__name").textContent();
    await first.getByRole("button", { name: /^Exclude/ }).click();
    expect(await stopCount(page)).toBe(start - 1);
    await expect(page.getByText("Excluded stops (1)")).toBeVisible();

    const excluded = page.locator(".stop-row", { hasText: name ?? "" }).last();
    await excluded.locator(".stop-row__main").click();
    const card = page.locator(".stop-card");
    await expect(card).toContainText("Excluded");
    await shot(page, "stop-card");
    await card.getByRole("button", { name: /^Restore/ }).click();
    await expect(card).toContainText("In the game");
    expect(await stopCount(page)).toBe(start);

    await card.getByRole("button", { name: "Close stop details" }).click();
    await expect(card).toHaveCount(0);
    await page.waitForTimeout(700);
    const map = await center(page.locator(".game-map"));
    await tap(page, hasTouch, map.x, map.y);
    await expect(card).toBeVisible();
    await expect(card.locator(".stop-status")).toHaveText(
        /In the game|Not on a chosen route/,
    );
});

test("a gray stop can be tapped as soon as the map draws it", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await page.setViewportSize({ width: 400, height: 844 });
    await expectWholeBorder(page);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    const view = await streetView(page);
    expect(view.zoom).toBeGreaterThan(11.5);
    expect(view.zoom).toBeLessThan(12);

    const world = 256 * 2 ** view.zoom;
    const fromCenter = ({ lat, lng }: { lat: number; lng: number }) => ({
        x: ((lng + 180) / 360) * world - view.x,
        y:
            (0.5 -
                Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI)) *
                world -
            view.y,
    });
    const starter = createBoard(
        catalog,
        starterSetup(catalog, "medium", "2026-12-21"),
    );
    if (!starter.ok) throw new Error(JSON.stringify(starter.issues));
    const playing = starter.board.stops.map(fromCenter);
    const gray = serviceDay(catalog, "2026-12-21")
        .stops.filter((stop) => stop.routeIds.includes("15"))
        .map(fromCenter)
        .find(
            ({ x, y }) =>
                Math.hypot(x, y) < 130 &&
                playing.every((at) => Math.hypot(at.x - x, at.y - y) > 45),
        );
    if (!gray) throw new Error("no gray stop near the middle of the map");
    const map = await center(page.locator(".game-map"));
    await tap(page, hasTouch, map.x + gray.x, map.y + gray.y);
    await expect(page.locator(".stop-card .stop-status")).toHaveText(
        "Not on a chosen route",
    );
});

test("selecting the same stop again brings it back into focus", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("tab", { name: /Stops/ }).click();
    await page
        .getByLabel("Search stops inside the border")
        .fill("Union Station");
    const stop = railStation(page);
    const close = page.getByRole("button", { name: "Close stop details" });
    const full = page.getByRole("button", { name: "Show the whole border" });
    const streetTiles = page.locator('img.leaflet-tile-loaded[src*="/15/"]');
    await stop.click();
    await expect(streetTiles.first()).toBeAttached();
    await close.click();
    await full.click();
    await expect(streetTiles).toHaveCount(0);
    await stop.click();
    await expect(streetTiles.first()).toBeAttached();
});

const field = (page: Page) => page.getByRole("region", { name: "Start" });
const setStart = (page: Page) =>
    page.getByRole("button", { name: "Set start", exact: true });
const stopCard = (page: Page) => page.locator(".stop-card");
const star = (page: Page, name: string, kind = "Start") =>
    page.getByRole("img", { name: `${kind}: ${name}`, exact: true });

async function openStop(page: Page, name: string, detail = "") {
    await page.getByRole("tab", { name: /Stops/ }).click();
    await page.getByLabel("Search stops inside the border").fill(name);
    await page
        .locator(".stop-row__main", { hasText: name })
        .filter({ hasText: detail })
        .first()
        .click();
    await expect(stopCard(page)).toBeVisible();
}

async function chooseStart(page: Page, name: string, detail = "") {
    await openStop(page, name, detail);
    await stopCard(page).getByRole("button", { name: "Use as start" }).click();
    await expect(star(page, name)).toBeInViewport({ ratio: 1 });
}

async function sideScroll(page: Page): Promise<number[]> {
    return page.evaluate(() =>
        [
            document.documentElement,
            document.querySelector(".panel-scroll")!,
        ].map((box) => box.scrollWidth - box.clientWidth),
    );
}

const chip = (page: Page, name: string) =>
    stopCard(page).getByRole("button", { name, exact: true });
const closeStop = (page: Page) =>
    page.getByRole("button", { name: "Close stop details" });

async function starterSmall(page: Page) {
    await page.getByLabel("Game date").fill("2026-12-26");
    await page.getByRole("radio", { name: "Small" }).check();
    await expect(page.locator(".summary__count")).toContainText("31 stops");
    await expectWholeBorder(page);
}

async function holdLines(page: Page) {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/live/denver-lines.json", async (route) => {
        await held;
        await route.continue();
    });
    return release;
}

async function dragMap(page: Page, by: { x: number; y: number }) {
    const before = await streetView(page);
    const from = await center(page.locator(".game-map"));
    await drag(page, from, { x: from.x + by.x, y: from.y + by.y });
    const moved = await streetView(page);
    expect(Math.abs(before.x - moved.x - by.x)).toBeLessThan(15);
    expect(Math.abs(before.y - moved.y - by.y)).toBeLessThan(15);
    return moved;
}

async function previewSmall(page: Page) {
    await page.getByLabel("Game date").fill("2026-12-26");
    await page.getByRole("radio", { name: "Small" }).check();
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, "Different starts").check();
    await findStops(page);
}

test("one tap on a suggested stop shows the whole W and crosses out what the game leaves out", async ({
    page,
    hasTouch,
}) => {
    const outside = await open(page);
    const asked: string[] = [];
    page.on("request", (request) => {
        if (request.url().includes("/live/denver-lines"))
            asked.push(new URL(request.url()).pathname);
    });
    await previewSmall(page);
    const total = await stopCount(page);
    const before = await streetView(page);
    await expect(linePath(page)).toHaveCount(0);
    expect(asked).toEqual([]);

    await tapPlace(page, hasTouch, W.lakewood);
    const card = stopCard(page);
    await expect(card.getByRole("heading")).toHaveText(
        "Lakewood-Wadsworth Station",
    );
    await expect(chip(page, "W Line")).toHaveAttribute("aria-pressed", "true");
    await expect(card).toContainText("12 of 15 stops in the game");
    await expect(card.getByText("3 left out")).toBeInViewport({ ratio: 1 });
    const otherStops = page.locator(".leaflet-live-stops-pane canvas").first();
    await expect(otherStops).toHaveCSS("opacity", "0.25");
    await expectWholeLine(page);
    expect(await markAt(page, W.garrison)).toBe("stop");
    for (const place of [W.federalCenter, W.redRocks, W.golden])
        expect(await markAt(page, place)).toBe("cross");
    await expect(page.locator(".map-badge")).toHaveText("Preview");
    await expect(card.getByRole("button", { name: /Exclude|Add/ })).toHaveCount(
        0,
    );
    await expect(
        card.getByRole("button", { name: "Use as start" }),
    ).toBeInViewport({ ratio: 1 });
    await expect(closeStop(page)).toBeInViewport({ ratio: 1 });
    await shot(page, "line-w");

    const whole = await streetView(page);
    await card.getByText("See all 15 stops").click();
    await pickFromLine(page, "Jefferson CO Government-Golden Station");
    await expect(card.getByRole("heading").first()).toHaveText(
        "Jefferson CO Government-Golden Station",
    );
    await expect(card.locator(".stop-status")).toHaveText("Outside the border");
    await expectSameView(page, whole);
    const left = card.getByRole("list", { name: "Left out" });
    await expect(left.getByRole("button")).toHaveText([
        /^Federal Center Station/,
        /^Jefferson CO Government-Golden Station/,
        /^Red Rocks College Station/,
    ]);
    await left.getByRole("button").first().click();
    await expect(card.getByRole("heading").first()).toHaveText(
        "Federal Center Station",
    );
    await shot(page, "line-list");
    expect(await stopCount(page)).toBe(total);

    await closeStop(page).click();
    await expect(card).toHaveCount(0);
    await expect(linePath(page)).toHaveCount(0);
    await expect(otherStops).toHaveCSS("opacity", "1");
    expect(await markAt(page, W.golden)).toBe("nothing");
    await expectSameView(page, before);
    await expect(
        page.getByRole("region", { name: "Suggested stops" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Use these stops" }).click();
    expect(await stopCount(page)).toBe(total);
    await page.getByRole("button", { name: "Create game" }).click();
    const [setup] = await created(page);
    const result = createBoard(catalog, setup);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.board.stops).toHaveLength(total);
    expect(asked).toEqual(["/live/denver-lines.json"]);
    expect(outside).toEqual([]);
});

test("the first map tap on an open line goes back to the suggested stops, wherever it lands", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await previewSmall(page);
    const card = stopCard(page);
    const before = await streetView(page);
    for (const place of [OSAGE, W.garrison, W.golden, NO_STOP_NEARBY]) {
        await tapPlace(page, hasTouch, W.lakewood);
        await expectWholeLine(page);
        await tapPlace(page, hasTouch, place);
        await expect(card).toHaveCount(0);
        await expect(linePath(page)).toHaveCount(0);
        await expectSameView(page, before);
        await expect(
            page.getByRole("button", { name: "Use these stops" }),
        ).toBeVisible();
    }
    await tapPlace(page, hasTouch, W.garrison);
    await expect(card.getByRole("heading")).toHaveText("Garrison Station");
});

test("a double tap still zooms the map and counts as one tap on it", async ({
    page,
}) => {
    await open(page);
    await starterSmall(page);
    const card = stopCard(page);
    const doubleTap = async (place: { lat: number; lng: number }) => {
        const { zoom } = await streetView(page);
        const { x, y } = await spotOf(page, place);
        await page.mouse.dblclick(x, y);
        expect((await streetView(page)).zoom).toBeGreaterThan(zoom + 0.9);
    };
    await doubleTap(W.lakewood);
    await expect(card.getByRole("heading")).toHaveText(
        "Lakewood-Wadsworth Station",
    );
    await doubleTap(W.garrison);
    await expect(card).toHaveCount(0);
});

test("one map tap closes a line that is still loading or failed to load", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await starterSmall(page);
    const card = stopCard(page);
    const release = await holdLines(page);
    await tapPlace(page, hasTouch, W.lakewood);
    await expect(card).toContainText("Loading the whole W Line…");
    await tapPlace(page, hasTouch, W.garrison);
    await expect(card).toHaveCount(0);

    await page.route("**/live/denver-lines.json", (route) => route.abort());
    release();
    await page.reload();
    await starterSmall(page);
    await tapPlace(page, hasTouch, W.lakewood);
    await expect(card).toContainText("Couldn’t load the whole W Line.");
    await tapPlace(page, hasTouch, OSAGE);
    await expect(card).toHaveCount(0);
});

test("a hub offers its lines by name, keeps the chosen one along the way and hands the search back", async ({
    page,
}) => {
    await open(page);
    await starterSmall(page);
    await openStop(page, "Union Station", "Rail");
    const card = stopCard(page);
    const search = page.getByLabel("Search stops inside the border");
    await expect(
        card
            .getByRole("group", { name: "Lines at this stop" })
            .locator("button"),
    ).toHaveCount(7);
    await expect(linePath(page)).toHaveCount(0);
    const near = await streetView(page);
    expect(near.zoom).toBeGreaterThan(14.9);

    await chip(page, "W Line").click();
    await expect(card).toContainText("12 of 15 stops in the game");
    await expect(card.getByText("3 left out")).toBeInViewport({ ratio: 1 });
    await expectWholeLine(page);
    const whole = await streetView(page);
    await pickFromLine(page, "Knox Station");
    await expect(card.getByRole("heading").first()).toHaveText("Knox Station");
    await expectSameView(page, whole);
    await pickFromLine(page, "Union Station");
    await expect(card.getByRole("heading").first()).toHaveText("Union Station");
    await expect(chip(page, "W Line")).toHaveAttribute("aria-pressed", "true");
    await expectSameView(page, whole);
    await shot(page, "line-hub");

    await chip(page, "E Line").click();
    await expect(chip(page, "W Line")).toHaveAttribute("aria-pressed", "false");
    await expect(chip(page, "E Line")).toHaveAttribute("aria-pressed", "true");
    await expect(card).not.toContainText("12 of 15");
    await expectWholeLine(page);
    await chip(page, "E Line").click();
    await expect(linePath(page)).toHaveCount(0);
    await expectSameView(page, near);

    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(search).toHaveValue("Union Station");
    await expect(railStation(page)).toBeFocused();
    await expectSameView(page, near);
});

test("a long bus line keeps its marks apart, its counts exact and every stop in the list", async ({
    page,
}) => {
    await open(page);
    await page.setViewportSize({ width: 320, height: 568 });
    await previewSmall(page);
    await page.getByRole("button", { name: "Use these stops" }).click();
    await page.getByRole("tab", { name: "Game" }).click();
    const only15 = serviceDay(catalog, "2026-12-26").stops.filter(
        (stop) => stop.routeIds.join() === "15",
    );
    await openStop(page, only15[0].name, "15");
    const card = stopCard(page);
    await expect(chip(page, "Route 15")).toHaveAttribute(
        "aria-pressed",
        "true",
    );
    await expect(card).toContainText("11 of 128 stops in the game");
    await expect(card).toContainText("117 left out");
    await expectWholeLine(page);
    await shot(page, "line-dense");

    const marks = async () => {
        const seen = [];
        for (const stop of only15) seen.push(await markAt(page, stop));
        return seen.filter((mark) => mark === "cross").length;
    };
    const crowded = await marks();
    expect(crowded).toBeLessThan(only15.length / 2);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await streetView(page);

    await card.getByText("See all 128 stops").click();
    const left = card.getByRole("list", { name: "Left out" });
    await expect(left.getByRole("button")).toHaveCount(117);
    await expect(
        card.getByRole("list", { name: "In the game" }).getByRole("button"),
    ).toHaveCount(11);
    const gate = left.getByRole("button", { name: "Union Station Gate B14" });
    await expect(gate).toContainText("Pickup only on 15");
    await gate.click();
    await expect(card.locator(".stop-status")).toHaveText(
        "Riders can’t get off here",
    );
    await expect(
        card.getByRole("button", { name: /Use as start|Exclude|Add/ }),
    ).toHaveCount(0);
    expect(
        await card.evaluate((box) => box.scrollWidth - box.clientWidth),
    ).toBe(0);
});

test("a line that fails to load can be tried again, and a slow one leaves a moved map alone", async ({
    page,
}) => {
    await open(page);
    await starterSmall(page);
    await page.route("**/live/denver-lines.json", (route) => route.abort());
    await openStop(page, "Lakewood-Wadsworth");
    const card = stopCard(page);
    await expect(card).toContainText("Couldn’t load the whole W Line.");
    await expect(card).toContainText("12 stops are in the game.");
    await expect(
        card.getByRole("button", { name: "Use as start" }),
    ).toBeEnabled();
    await expect(linePath(page)).toHaveCount(0);
    expect(await markAt(page, W.garrison)).toBe("stop");
    await shot(page, "line-failed");

    await page.unroute("**/live/denver-lines.json");
    const release = await holdLines(page);
    await card.getByRole("button", { name: "Try again" }).click();
    await expect(card).toContainText("Loading the whole W Line…");
    const moved = await dragMap(page, { x: 60, y: -40 });
    release();
    await expect(card).toContainText("12 of 15 stops in the game");
    await expect(linePath(page).first()).toBeAttached();
    await expectSameView(page, moved);

    await page.getByRole("button", { name: "Show the whole border" }).click();
    await expectWholeBorder(page);
    const border = await streetView(page);
    await closeStop(page).click();
    await expectSameView(page, border);
});

test("only the line still open is drawn, and a turned phone keeps it whole", async ({
    page,
    isMobile,
}) => {
    await open(page);
    await starterSmall(page);
    const release = await holdLines(page);
    await openStop(page, "Lakewood-Wadsworth");
    await expect(stopCard(page)).toContainText("Loading the whole W Line…");
    await page.keyboard.press("Escape");
    await expect(stopCard(page)).toHaveCount(0);
    await openStop(page, "Union Station", "Rail");
    await chip(page, "W Line").click();
    await chip(page, "E Line").click();
    release();
    await expect(chip(page, "E Line")).toHaveAttribute("aria-pressed", "true");
    await expectWholeLine(page);
    await expect(stopCard(page)).not.toContainText("12 of 15");
    await expect(linePath(page)).toHaveCount(3);
    await expect(linePath(page).last()).toHaveAttribute(
        "stroke",
        `#${catalog.routeById.get("101E")?.color}`,
    );

    if (!isMobile) return;
    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width: Math.max(height, 667), height: 331 });
    await expectWholeLine(page);
    await shot(page, "line-turned");
    await page.setViewportSize({ width, height });
    await expectWholeLine(page);
});

test("excluding a stop and choosing a start from the card show on the line", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await starterSmall(page);
    const before = await streetView(page);
    await tapPlace(page, hasTouch, W.lakewood);
    const card = stopCard(page);
    await expectWholeLine(page);
    const whole = await streetView(page);
    await card.getByRole("button", { name: /^Exclude/ }).click();
    await expect(card).toContainText("11 of 15 stops in the game");
    await expect(card).toContainText("1 excluded");
    await expect(card).toContainText("3 left out");
    await pickFromLine(page, "Garrison Station");
    expect(await markAt(page, W.lakewood)).toBe("hollow");
    await expectSameView(page, whole);

    await pickFromLine(page, "Jefferson CO Government-Golden Station");
    await expect(card.locator(".stop-status")).toHaveText("Outside the border");
    await card.getByRole("button", { name: "Use as start" }).click();
    await expect(card).toHaveCount(0);
    const golden = star(page, "Jefferson CO Government-Golden Station");
    await expect(golden).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "Show the whole border" }).click();
    await expectSameView(page, before);
    await tapPlace(page, hasTouch, W.garrison);
    await expectWholeLine(page);
    await expect(golden).toBeInViewport({ ratio: 1 });
    expect(await markAt(page, W.golden)).toBe("cross");
    await shot(page, "line-start");
});

test("Escape closes a stop before the planner, which keeps what was typed", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await starterSmall(page);
    await page.getByRole("button", { name: "Suggest stops" }).click();
    const limit = page.getByRole("textbox", { name: "Stop limit" });
    await limit.fill("60");
    await page.getByLabel("Only use my selected routes").check();
    const scroll = () =>
        page.locator(".panel-scroll").evaluate((box) => box.scrollTop);
    const scrolled = await scroll();
    await tapPlace(page, hasTouch, W.lakewood);
    await expect(stopCard(page)).toContainText("12 of 15 stops in the game");
    await page.keyboard.press("Escape");
    await expect(stopCard(page)).toHaveCount(0);
    await expect(limit).toHaveValue("60");
    await expect(page.getByLabel("Only use my selected routes")).toBeChecked();
    expect(await scroll()).toBe(scrolled);

    await limit.fill("");
    await tapPlace(page, hasTouch, W.lakewood);
    await page.getByRole("button", { name: "Find stops" }).click();
    await expect(limit).toBeFocused();
    await page.getByRole("heading", { name: "Suggest stops" }).focus();
    await page.keyboard.press("Escape");
    await expect(
        page.getByRole("button", { name: "Suggest stops" }),
    ).toBeFocused();
});

test("chooses a start outside the border by keyboard, finds it again and clears it", async ({
    page,
}) => {
    const outside = await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    const total = await stopCount(page);
    const name = "48th & Brighton National Western Center Station Gate A";
    const boulder = "Downtown Boulder Station Gate A";
    await expect(page.locator(".start-pin")).toHaveCount(0);

    await setStart(page).press("Enter");
    const search = page.getByLabel("Search stops inside the border");
    await expect(search).toBeFocused();
    await search.fill(boulder);
    const beyond = page.getByRole("region", { name: "Outside the border" });
    await beyond
        .locator(".stop-row__main", { hasText: boulder })
        .press("Enter");
    const card = stopCard(page);
    await expect(card).toContainText("Outside the border");
    await expect(card.getByRole("button", { name: /Exclude|Add/ })).toHaveCount(
        0,
    );
    const use = card.getByRole("button", { name: "Use as start" });
    await expect(use).toBeInViewport({ ratio: 1 });
    await expect(star(page, boulder)).toHaveCount(0);
    await use.press("Enter");
    await expect(card).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Stops" })).toBeFocused();
    await expect(star(page, boulder)).toBeInViewport({ ratio: 1 });
    await shot(page, "start-outside");

    await page.getByRole("tab", { name: "Game" }).click();
    await expect(field(page)).toContainText(boulder);
    await expect(field(page)).toContainText("Both teams will see this star.");
    await page.getByRole("button", { name: "Show the whole border" }).click();
    await expect(star(page, boulder)).not.toBeInViewport();
    await field(page)
        .getByRole("button", { name: "Show on map start" })
        .click();
    await expect(star(page, boulder)).toBeInViewport({ ratio: 1 });
    expect(await stopCount(page)).toBe(total);

    await page.getByRole("button", { name: "Create game" }).click();
    const [setup] = await created(page);
    const result = createBoard(catalog, setup);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.board.startStop?.name).toBe(boulder);
    expect(result.board.stops).toHaveLength(total);

    await chooseStart(page, name);
    await page.getByRole("tab", { name: "Game" }).click();
    await field(page).scrollIntoViewIfNeeded();
    await shot(page, "start-long-name");
    expect(await sideScroll(page)).toEqual([0, 0]);
    await page.getByRole("radio", { name: "Medium" }).check();
    await expect(field(page)).toContainText(name);

    await field(page)
        .getByRole("button", { name: "Clear start" })
        .press("Enter");
    await expect(setStart(page)).toBeFocused();
    await expect(page.locator(".start-pin")).toHaveCount(0);
    await page.getByRole("button", { name: "Create game" }).click();
    expect((await created(page))[1].startStopId).toBeUndefined();
    expect(outside).toEqual([]);
});

test("a tapped stop can be both the start and excluded, and the star never takes the tap", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await openStop(page, "Union Station", "Rail");
    const card = stopCard(page);
    await card.getByRole("button", { name: "Close stop details" }).click();
    await page.waitForTimeout(700);
    const map = await center(page.locator(".game-map"));
    await tap(page, hasTouch, map.x, map.y);
    await expect(card).toBeVisible();
    const name = (await card.locator("h2").textContent()) ?? "";
    await expect(page.locator(".start-pin")).toHaveCount(0);
    await card.getByRole("button", { name: /^Exclude/ }).click();
    await card.getByRole("button", { name: "Use as start" }).click();

    const mark = star(page, name);
    await expect(mark).toBeInViewport({ ratio: 1 });
    const { x, y } = await center(mark);
    expect(
        await page.evaluate(
            ([left, top]) =>
                document
                    .elementFromPoint(left, top)
                    ?.closest(".start-pin, .leaflet-container")?.className,
            [x, y],
        ),
    ).toContain("leaflet-container");
    expect(Math.hypot(x - map.x, y - map.y)).toBeGreaterThan(20);
    await page.waitForTimeout(400);
    await tap(page, hasTouch, map.x, map.y);
    await expect(card).toContainText("Excluded");
    await expect(card).toContainText("Start for both teams");
    await shot(page, "start-excluded");

    await page.getByRole("button", { name: "Create game" }).click();
    const [setup] = await created(page);
    expect(setup.excludedStopIds).toEqual([setup.startStopId]);

    await card.getByRole("button", { name: "Clear start" }).click();
    await expect(page.locator(".start-pin")).toHaveCount(0);
    await expect(card).toContainText("Excluded");
});

test("asks for another start when the new date has no service there", async ({
    page,
}) => {
    await open(page);
    const date = page.getByLabel("Game date");
    const create = page.getByRole("button", { name: "Create game" });
    const gone = "Josephine St & 40th Ave";
    await date.fill("2026-12-21");
    await chooseStart(page, gone);
    await page.getByRole("tab", { name: "Game" }).click();
    await date.fill("2027-01-04");
    await expect(page.locator(".foot-message")).toContainText(
        "The start has no service that day.",
    );
    await expect(page.locator(".start-pin")).toHaveCount(0);
    await expect(create).toBeInViewport({ ratio: 1 });
    await shot(page, "start-no-service");

    await page.getByRole("tab", { name: /Routes/ }).click();
    await create.click();
    const another = page.getByRole("button", { name: "Choose another start" });
    await expect(another).toBeFocused();
    await expect(field(page)).toContainText(
        "No RTD service here on Monday, Jan 4, 2027. Choose another start or clear it.",
    );
    expect(await created(page)).toEqual([]);

    await page.getByRole("tab", { name: "Border" }).click();
    await page.getByRole("button", { name: "Fix the start" }).click();
    await expect(another).toBeFocused();
    await another.click();
    await expect(
        page.getByLabel("Search stops inside the border"),
    ).toBeFocused();
    await chooseStart(page, "Union Station", "Rail");
    await expect(page.locator(".foot-message")).toHaveCount(0);
    await create.click();
    expect((await created(page))[0].startStopId).toBe("33727");
});

test("edits the border with drag, keyboard, midpoint and undo", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    const small = await stopCount(page);
    const mapBefore =
        (await page.locator(".setup-map").boundingBox())?.height ?? 0;

    const border = page.getByRole("tab", { name: "Border" });
    await expect(border).toBeInViewport({ ratio: 1 });
    await border.click();
    await expect(
        page.getByRole("button", { name: "Edit border" }),
    ).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "Edit border" }).click();
    await expect(
        page.getByRole("heading", { name: "Edit border" }),
    ).toBeFocused();
    await expect(page.getByRole("tab")).toHaveCount(0);
    const viewport = page.viewportSize();
    const mapEditing =
        (await page.locator(".setup-map").boundingBox())?.height ?? 0;
    expect(mapEditing).toBeGreaterThanOrEqual(mapBefore);
    if (hasTouch && viewport)
        expect(mapEditing).toBeGreaterThan(viewport.height * 0.55);

    const corners = page.locator(".border-corner");
    await expect(corners).toHaveCount(SMALL_BOUNDARY.length - 1);
    await page.waitForTimeout(400);
    const points = await Promise.all(
        Array.from({ length: SMALL_BOUNDARY.length - 1 }, (_, i) =>
            center(corners.nth(i)),
        ),
    );
    const mid = {
        x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
        y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    };
    const stats = page.locator(".border-bar__stats");
    const before = await stats.textContent();

    const far = points[Math.floor(points.length / 2)];
    await drag(page, points[0], {
        x: far.x + (far.x - mid.x) * 0.15,
        y: far.y + (far.y - mid.y) * 0.15,
    });
    await expect(page.locator(".border-bar__hint")).toHaveText(
        /Moved the point back/,
    );
    await expect(stats).toHaveText(before ?? "");
    const back = await center(corners.nth(0));
    const anchor = await center(corners.nth(1));
    const drift = {
        x: anchor.x - points[1].x,
        y: anchor.y - points[1].y,
    };
    expect(Math.abs(back.x - points[0].x - drift.x)).toBeLessThan(3);
    expect(Math.abs(back.y - points[0].y - drift.y)).toBeLessThan(3);
    await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();

    const full = page.getByRole("button", { name: "Show the whole border" });
    await full.click();
    const start = await center(corners.nth(0));
    const out = { x: points[0].x - mid.x, y: points[0].y - mid.y };
    const length = Math.hypot(out.x, out.y);
    await drag(page, start, {
        x: start.x + (out.x / length) * 40,
        y: start.y + (out.y / length) * 40,
    });
    await expect(stats).not.toHaveText(before ?? "");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(stats).toHaveText(before ?? "");

    await full.click();
    await page.locator(".border-mid").first().click();
    await expect(corners).toHaveCount(SMALL_BOUNDARY.length);
    await expect(page.locator(".border-bar__hint")).toContainText("selected");
    await page.getByRole("button", { name: "Remove point" }).click();
    await expect(corners).toHaveCount(SMALL_BOUNDARY.length - 1);

    await corners.nth(3).focus();
    const keyed = await center(corners.nth(3));
    await page.keyboard.press("Shift+ArrowRight");
    await expect
        .poll(async () => (await center(corners.nth(3))).x)
        .toBeGreaterThan(keyed.x + 30);
    await shot(page, "edit-border");
    await page.getByRole("button", { name: "Reset" }).click();
    await expect(stats).toHaveText(before ?? "");

    await page.keyboard.press("Escape");
    await expect(border).toHaveAttribute("aria-selected", "true");
    await expect(
        page.getByRole("button", { name: "Edit border" }),
    ).toBeFocused();
    expect(await stopCount(page)).toBe(small);
    await expect(page.getByText(/points · Small preset/)).toBeVisible();

    await page.getByRole("button", { name: "Edit border" }).click();
    await page.waitForTimeout(400);
    const again = await center(corners.nth(0));
    await drag(page, again, {
        x: again.x + (out.x / length) * 50,
        y: again.y + (out.y / length) * 50,
    });
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(page.getByText(/points · Custom/)).toBeVisible();
    await page.getByRole("button", { name: "Create game" }).click();
    const [setup] = await created(page);
    expect(setup.size).toBe("small");
    expect(setup.boundary).not.toEqual(SMALL_BOUNDARY);
    expect(setup.boundary).toHaveLength(SMALL_BOUNDARY.length);
    expect(createBoard(catalog, setup).ok).toBe(true);
});

test("draws a new border and refuses crossing edges", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await page.getByRole("tab", { name: "Game" }).press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Border" })).toBeFocused();
    await expect(
        page.getByRole("button", { name: "Draw border" }),
    ).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "Draw border" }).click();
    await expect(page.locator(".border-bar__hint")).toContainText(
        "first point",
    );
    await page.getByRole("radio", { name: "Manual" }).check();
    await page.waitForTimeout(400);
    const c = await center(page.locator(".game-map"));
    const corners = [
        { x: c.x - 70, y: c.y - 60 },
        { x: c.x + 70, y: c.y - 60 },
        { x: c.x + 10, y: c.y + 70 },
    ];
    for (const point of corners) await tap(page, hasTouch, point.x, point.y);
    await expect(page.locator(".border-corner")).toHaveCount(3);
    await tap(page, hasTouch, c.x, c.y - 120);
    await expect(page.locator(".border-bar__hint")).toHaveText(/cross itself/);
    await expect(page.locator(".border-corner")).toHaveCount(3);
    await page.getByRole("button", { name: "Add point" }).click();
    await expect(page.locator(".border-corner")).toHaveCount(4);
    await shot(page, "draw-border");
    await tap(page, hasTouch, corners[0].x, corners[0].y);
    await expect(page.getByText(/4 points · Custom/)).toBeVisible();
    await page.getByRole("tab", { name: /Routes/ }).click();
    await page.getByRole("button", { name: /All bus/ }).click();
    await page.getByRole("button", { name: "Create game" }).click();
    const [setup] = await created(page);
    expect(setup.boundary).toHaveLength(5);
    expect(createBoard(catalog, setup).ok).toBe(true);
});

const ROAD_FILES = "**/live/denver-{highways,roads}.json";
const HIGHWAY_BORDER: Point[] = [
    [-104.988, 39.701],
    [-104.9886, 39.7803],
    [-105.0824, 39.7851],
    [-105.095, 39.71],
];
const MONACO: Point = [-104.913, 39.73];

function mercator([lng, lat]: Point) {
    return {
        x: lng / 360,
        y: -Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI),
    };
}

async function editSmall(page: Page) {
    await page.getByRole("radio", { name: "Small" }).check();
    await page.getByRole("tab", { name: "Border" }).click();
    await page.getByRole("button", { name: "Edit border" }).click();
    await page.waitForTimeout(400);
    const corners = page.locator(".border-corner");
    const [west, east] = [1, 5];
    const a = await center(corners.nth(west));
    const b = await center(corners.nth(east));
    const [from, to] = [west, east].map((i) => mercator(SMALL_BOUNDARY[i]));
    const scale = (b.x - a.x) / (to.x - from.x);
    return (at: Point) => {
        const { x, y } = mercator(at);
        return {
            x: a.x + (x - from.x) * scale,
            y: a.y + (y - from.y) * scale,
        };
    };
}

async function drawOverSmall(page: Page, touch: boolean) {
    const locate = await editSmall(page);
    await page.getByRole("radio", { name: "Manual" }).check();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Draw border" }).click();
    await page.waitForTimeout(400);
    return async (at: Point) => {
        const { x, y } = locate(at);
        await tap(page, touch, x, y);
    };
}

test("draws a border along highways and keeps its curves for editing", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    const tapAt = await drawOverSmall(page, hasTouch);
    await page.getByRole("radio", { name: "Highways" }).check();
    const hint = page.locator(".border-bar__hint");
    await expect(hint).toContainText("first point");
    const [start, junction, west, outside] = HIGHWAY_BORDER;
    await tapAt(start);
    await expect(hint).toHaveText("Point 1 is on I-25. Add 2 more points.");
    await tapAt(junction);
    await expect(hint).toHaveText(
        "Point 2 is on I-25 and I-70. Border follows I-25 to point 1. Add 1 more point.",
    );
    await tapAt(west);
    await expect(hint).toContainText("Border follows I-70 to point 2.");
    await tapAt(outside);
    const corners = page.locator(".border-corner");
    await expect(corners).toHaveCount(4);
    const stats = page.locator(".border-bar__stats");
    await expect(stats).toContainText("sq mi");
    const preview = await stats.textContent();
    await shot(page, "draw-highways");

    await page.getByRole("button", { name: "Finish" }).click();
    await expect(
        page.getByText("4 points · Custom", { exact: true }),
    ).toBeVisible();
    await expect(page.locator(".summary__count")).toHaveText(preview ?? "");
    await page.getByRole("button", { name: "Create game" }).click();
    const [setup] = await created(page);
    expect(setup.boundary.length).toBeGreaterThan(80);
    const result = createBoard(catalog, setup);
    if (!result.ok) throw new Error("the drawn border was refused");
    expect(preview).toBe(
        `${result.board.stops.length} stops · ${formatArea(ringAreaSqMi(setup.boundary))} sq mi`,
    );

    await page.getByRole("button", { name: "Edit border" }).click();
    await expect(corners).toHaveCount(4);
    await expect(stats).toHaveText(preview ?? "");
    await page.getByRole("button", { name: "Finish" }).click();
    await page.getByRole("button", { name: "Create game" }).click();
    expect((await created(page))[1].boundary).toEqual(setup.boundary);

    await page.getByRole("button", { name: "Edit border" }).click();
    await page.waitForTimeout(400);
    if (hasTouch) await corners.nth(1).tap();
    else await corners.nth(1).click();
    await expect(hint).toHaveText(
        "Point 2 selected, on I-25 and I-70. Border follows I-25 to point 1 and I-70 to point 3.",
    );
    await page.getByRole("radio", { name: "Manual" }).check();
    await corners.nth(1).focus();
    await page.keyboard.press("ArrowDown");
    await expect(hint).toContainText("Point 2 selected. Drag it");
    await expect(stats).not.toHaveText(preview ?? "");
    await shot(page, "edit-detached");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(stats).toHaveText(preview ?? "");
    await page.locator(".border-mid").first().click();
    await expect(corners).toHaveCount(5);
    await expect(hint).toContainText("selected, on I-");
    await expect(stats).toHaveText(preview ?? "");
});

test("a dragged point sticks to a highway before it is dropped", async ({
    page,
}) => {
    await open(page);
    const locate = await editSmall(page);
    const hint = page.locator(".border-bar__hint");
    await expect(hint).toContainText("Drag a point");
    const corner = page.locator(".border-corner").first();
    const start = await center(corner);
    const road = locate([-104.987394, 39.701441]);
    const away = locate(MONACO);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(away.x, away.y, { steps: 8 });
    await expect(hint).toHaveText(/Point 1 selected\. Drag it/);
    await page.mouse.move(road.x + 2, road.y, { steps: 8 });
    await expect(hint).toHaveText("Point 1 selected, on I-25.");
    const held = await center(corner);
    await page.mouse.up();
    await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
    const dropped = await center(corner);
    expect(Math.hypot(dropped.x - held.x, dropped.y - held.y)).toBeLessThan(1);
    await page.getByRole("button", { name: "Finish" }).click();
    await page.getByRole("button", { name: "Create game" }).click();
    const [{ boundary }] = await created(page);
    expect(boundary.slice(1, -1)).toEqual(SMALL_BOUNDARY.slice(1, -1));
    expect(boundary[0]).not.toEqual(SMALL_BOUNDARY[0]);
});

test("snaps to the chosen roads and downloads them only when needed", async ({
    page,
    hasTouch,
}) => {
    const downloads: string[] = [];
    page.on("request", (request) => {
        const file = /denver-(highways|roads)/.exec(request.url())?.[1];
        if (file) downloads.push(file);
    });
    await open(page);
    expect(downloads).toEqual([]);
    const tapAt = await drawOverSmall(page, hasTouch);
    const hint = page.locator(".border-bar__hint");
    const undo = page.getByRole("button", { name: "Undo" });
    await tapAt(HIGHWAY_BORDER[0]);
    await expect(hint).toHaveText("Add 2 more points.");
    await undo.click();

    await page.getByRole("radio", { name: "Highways" }).check();
    await expect(hint).toContainText("first point");
    expect(downloads).toEqual(["highways"]);
    await tapAt(MONACO);
    await expect(hint).toHaveText("Add 2 more points.");
    await undo.click();

    await page.getByRole("radio", { name: "Major roads" }).check();
    await expect(hint).toContainText("first point");
    expect(downloads).toEqual(["highways", "roads"]);
    await tapAt(MONACO);
    await expect(hint).toContainText("Point 1 is on ");
    await undo.click();
    await tapAt(HIGHWAY_BORDER[0]);
    await expect(hint).toContainText("I-25");
    await shot(page, "draw-major-roads");
});

test("slow roads never move a point or undo a newer choice", async ({
    page,
    hasTouch,
}) => {
    const held = new Map<string, () => void>();
    await page.route(ROAD_FILES, async (route) => {
        await new Promise<void>((release) =>
            held.set(/highways|roads/.exec(route.request().url())![0], release),
        );
        await route.continue();
    });
    await open(page);
    const tapAt = await drawOverSmall(page, hasTouch);
    await page.getByRole("radio", { name: "Highways" }).check();
    const hint = page.locator(".border-bar__hint");
    await expect(hint).toHaveText(
        "Loading highways. Until then, points stay where you put them.",
    );
    await shot(page, "roads-loading");
    const corner = page.locator(".border-corner").first();
    await tapAt(HIGHWAY_BORDER[0]);
    const placed = await center(corner);
    held.get("highways")?.();
    await expect(hint).toHaveText("Add 2 more points.");
    expect(await center(corner)).toEqual(placed);

    await page.getByRole("radio", { name: "Major roads" }).check();
    await expect(hint).toContainText("Loading major roads.");
    await page.getByRole("radio", { name: "Highways" }).check();
    await expect(hint).toHaveText("Add 2 more points.");
    const arrived = page.waitForResponse("**/live/denver-roads.json");
    held.get("roads")?.();
    await (await arrived).finished();
    await tapAt(MONACO);
    await expect(hint).toHaveText("Add 1 more point.");
    await tapAt(HIGHWAY_BORDER[1]);
    await expect(hint).toContainText("Point 3 is on I-25 and I-70.");
});

test("says when roads fail to load, keeps working by hand and tries again", async ({
    page,
    hasTouch,
}) => {
    await page.route(ROAD_FILES, (route) => route.abort());
    await open(page);
    const tapAt = await drawOverSmall(page, hasTouch);
    await page.getByRole("radio", { name: "Highways" }).check();
    const failure = page.getByText(/Couldn't load highways/);
    await expect(failure).toBeVisible();
    await expect(page.getByRole("button", { name: "Finish" })).toBeInViewport({
        ratio: 1,
    });
    await shot(page, "roads-failed");
    const hint = page.locator(".border-bar__hint");
    const map = page.locator(".setup-map");
    const size = await map.boundingBox();
    await tapAt(HIGHWAY_BORDER[0]);
    await expect(page.locator(".border-corner")).toHaveCount(1);
    await page.getByRole("radio", { name: "Manual" }).check();
    await expect(hint).toHaveText("Add 2 more points.");
    expect(await map.boundingBox()).toEqual(size);
    await page.getByRole("radio", { name: "Highways" }).check();
    await expect(failure).toBeVisible();
    await page.unroute(ROAD_FILES);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(failure).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await tapAt(HIGHWAY_BORDER[0]);
    await expect(hint).toContainText("Point 1 is on I-25.");
});

test("keeps the map and every border control on a short, wide phone", async ({
    page,
    hasTouch,
}) => {
    test.skip(!hasTouch);
    await page.setViewportSize({ width: 667, height: 375 });
    await open(page);
    await page.getByRole("tab", { name: "Border" }).click();
    await page.getByRole("button", { name: "Edit border" }).click();
    await expect(page.locator(".border-bar__hint")).toContainText("Drag a");
    for (const name of ["Undo", "Remove point", "Reset", "Cancel", "Finish"])
        await expect(page.getByRole("button", { name })).toBeInViewport({
            ratio: 1,
        });
    const map = await page.locator(".setup-map").boundingBox();
    expect(map?.height ?? 0).toBeGreaterThan(130);
    await shot(page, "edit-landscape");

    await page.setViewportSize({ width: 568, height: 320 });
    for (const name of ["Highways", "Major roads", "Manual"]) {
        const choice = page.getByRole("radio", { name });
        await expect(choice).toBeInViewport({ ratio: 1 });
        await choice.check();
    }
    const panel = page.getByRole("complementary", { name: "Game setup" });
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
        0,
    );
    await expect(page.getByRole("button", { name: "Finish" })).toBeInViewport({
        ratio: 1,
    });
    const dots = page.locator(".border-corner__dot, .border-mid__dot");
    const covered = await dots.evaluateAll((dots) => {
        const controls = Array.from(
            document.querySelectorAll(
                ".map-tools button, .leaflet-control-attribution",
            ),
            (el) => el.getBoundingClientRect(),
        );
        return dots.some((dot) => {
            const box = dot.getBoundingClientRect();
            return controls.some(
                (control) =>
                    box.right > control.left &&
                    box.left < control.right &&
                    box.bottom > control.top &&
                    box.top < control.bottom,
            );
        });
    });
    expect(covered).toBe(false);
});

test("says what a size change replaces and can undo it", async ({ page }) => {
    await open(page);
    await page.getByRole("tab", { name: /Routes/ }).click();
    await page.getByLabel("Search routes").fill("15");
    await page
        .locator(".route-row", { hasText: "East Colfax" })
        .first()
        .locator("input")
        .check();
    const custom = await stopCount(page);
    await page.getByRole("tab", { name: "Game" }).click();
    await page.getByRole("radio", { name: "Small" }).check();
    await expect(page.locator(".notice")).toContainText(
        "Replaced your route choices with the Small preset.",
    );
    await shot(page, "size-swap");
    await page.locator(".notice").getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("radio", { name: "Medium" })).toBeChecked();
    expect(await stopCount(page)).toBe(custom);
});

test("previews suggested stops, uses them and can undo", async ({ page }) => {
    const outside = await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    const create = page.getByRole("button", { name: "Create game" });
    const undo = page.getByRole("button", { name: "Undo suggested stops" });
    const badge = page.locator(".map-badge");
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await expect(page.getByLabel("Stop limit")).toHaveValue("100");
    await expect(method(page, SPACED)).toBeChecked();
    await expect(page.getByLabel("Leaving at")).toHaveCount(0);
    await expect(page.getByLabel("Search starting stops")).toHaveCount(0);
    await shot(page, "suggest-form");
    const loaded: string[] = [];
    page.on("request", (request) => loaded.push(request.url()));
    page.on("worker", (worker) => loaded.push(worker.url()));

    await findStops(page);
    expect(loaded.filter((url) => /service-|suggest-worker/.test(url))).toEqual(
        [],
    );
    const total = await stopCount(page);
    expect(total).toBe(100);
    await expect(badge).toHaveText("Preview");
    await expect(create).toHaveCount(0);
    const listed = page.getByRole("region", { name: "Suggested stops" });
    await expect(listed).toContainText(
        "Reach a listed stop before hiding time ends.",
    );
    await expect(listed).toContainText("Take any RTD route, walk or run.");
    await expect(listed).not.toContainText(/could reach|in reach|\d+ min/);
    expect(await sideScroll(page)).toEqual([0, 0]);
    const detail = await page.locator(".summary__detail").textContent();
    const [rail, bus] = (detail?.match(/\d+/g) ?? []).map(Number);
    expect(rail + bus).toBe(total);
    await shot(page, "suggest-preview");

    await page.getByRole("button", { name: "Cancel" }).click();
    expect(await stopCount(page)).toBe(31);
    await expect(badge).toHaveCount(0);
    await expect(undo).toHaveCount(0);

    await applySuggestion(page);
    expect(await stopCount(page)).toBe(total);
    await expect(page.getByRole("tab", { name: "Stops" })).toHaveText("Stops");
    await expect(page.getByText("Excluded stops (0)")).toBeVisible();
    expect(await excludedMarks(page)).toBe(0);
    await shot(page, "suggest-used");
    await create.click();
    const [setup] = await created(page);
    const result = createBoard(catalog, setup);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.board.stops).toHaveLength(total);
    expect(setup.size).toBe("small");

    await undo.click();
    expect(await stopCount(page)).toBe(31);
    await create.click();
    expect((await created(page))[1].excludedStopIds).toEqual([]);
    expect(outside).toEqual([]);
});

test("lists the trips behind different starts, weakest first", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    await page.getByLabel("Hiding time").fill("10");
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, "Different starts").check();
    await findStops(page);

    const reach = page.getByRole("region", { name: "Suggested stops" });
    const toggle = reach.locator("summary");
    const table = reach.getByRole("table");
    await expect(table).toBeHidden();
    await shot(page, "suggest-trips-closed");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(table).toBeVisible();
    await expect(table).toContainText("Departures are in Denver time.");

    const rows = table.locator("tbody tr");
    const trips = await rows.evaluateAll((items) =>
        items.map((row) => [...row.children].map((cell) => cell.textContent)),
    );
    expect(trips).toHaveLength(32);
    for (const [start, leaves] of trips) {
        expect(start).toBeTruthy();
        expect(leaves).toMatch(/^\d{1,2}:\d\d\s[AP]M$/);
    }
    const counts = trips.map(([, , stops]) => Number(stops));
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    const missed = counts.filter((count) => count === 0).length;
    expect(missed).toBeGreaterThan(0);
    await expect(toggle).toHaveText(
        `See the 32 trips we tried · ${missed} reached no stops`,
    );
    await expect(reach).toContainText(
        `could reach 0 to ${counts.at(-1)} of the ${await stopCount(page)} suggested stops in 10 min`,
    );

    for (const [name, row] of [
        ["first", rows.first()],
        ["last", rows.last()],
    ] as const) {
        await row.scrollIntoViewIfNeeded();
        await expect(row).toBeInViewport({ ratio: 1 });
        await shot(page, `suggest-trips-${name}`);
    }
    const spill = await page.evaluate(() =>
        [
            document.documentElement,
            document.querySelector(".panel-scroll")!,
        ].map((box) => box.scrollWidth - box.clientWidth),
    );
    expect(spill).toEqual([0, 0]);
    await expect(
        page.getByRole("button", { name: "Use these stops" }),
    ).toBeInViewport({ ratio: 1 });
});

test("keeps hand edits when suggesting again", async ({ page }) => {
    await open(page);
    await page.getByRole("tab", { name: /Stops/ }).click();
    await applySuggestion(page);
    const total = await stopCount(page);
    await page
        .getByLabel("Search stops inside the border")
        .fill("Union Station");
    const rows = page
        .getByRole("list", { name: "Matching stops" })
        .getByRole("listitem");
    const found = await rows.allTextContents();
    const picked = found.findIndex((text) => /Rail.*Exclude/.test(text));
    const other = found.findIndex((text) => text.includes("Add Union"));
    expect(Math.min(picked, other)).toBeGreaterThanOrEqual(0);
    const action = (row: number) => rows.nth(row).getByRole("button").last();
    await expect(rows.nth(other)).toContainText("Not a suggested stop");
    await action(picked).click();
    await expect(action(picked)).toHaveText(/^Restore/);
    expect(await stopCount(page)).toBe(total - 1);
    await rows.nth(picked).getByRole("button").first().click();
    await page.getByRole("button", { name: "Close stop details" }).click();
    await expect.poll(() => excludedMarks(page)).toBeGreaterThan(0);
    await action(other).click();
    await expect(action(other)).toHaveText(/^Exclude/);
    expect(await stopCount(page)).toBe(total);
    await expect(page.getByRole("tab", { name: /Stops/ })).toContainText("−1");

    await page.getByRole("button", { name: "Suggest again" }).click();
    await findStops(page);
    await expect(
        page.getByRole("region", { name: "Suggested stops" }),
    ).toContainText("The total includes 1 stop you added.");
    expect(await stopCount(page)).toBeLessThanOrEqual(500);
    await page.getByRole("button", { name: "Use these stops" }).click();
    await page
        .getByLabel("Search stops inside the border")
        .fill("Union Station");
    await expect(action(picked)).toHaveText(/^Restore/);
    await expect(action(other)).toHaveText(/^Exclude/);
});

test("suggests stops from one start and drops the preview after an edit", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("tab", { name: /Routes/ }).click();
    await page.getByRole("button", { name: /All bus/ }).click();
    await expect(
        page.getByText("That's more stops than the Medium guide."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await expect(page.getByLabel("Stop limit")).toHaveValue("500");
    await page.getByRole("radio", { name: "One start" }).check();
    const search = page.getByLabel("Search starting stops");
    const find = page.getByRole("button", { name: "Find stops" });
    await expect(page.getByText("Choose where hiders start.")).toBeVisible();
    await find.click();
    await expect(search).toBeFocused();
    await search.fill("Union Station");
    const start = page
        .getByRole("list", { name: "Matching starts" })
        .getByRole("button")
        .filter({ hasText: "Rail" })
        .first();
    await expect(start).toContainText("Rail · ");
    await start.click();
    await expect(
        page.getByRole("button", { name: "Change starting stop" }),
    ).toBeFocused();
    await expect(page.locator(".map-label")).toHaveText("Start");
    const time = page.getByLabel("Leaving at");
    await expect(time).toHaveValue("10:00");

    await findStops(page);
    const reach = page.getByRole("region", { name: "Suggested stops" });
    await expect(reach).toContainText(
        /Leaving Union Station.* at 10:00 AM Denver time, hiders could reach all \d+ suggested stops/,
    );
    await expect(reach.locator("details")).toHaveCount(0);
    await shot(page, "suggest-one-start");
    const before = await stopCount(page);
    await time.fill("13:30");
    await expect(page.locator(".map-badge")).toHaveCount(0);
    await expect(reach).toHaveCount(0);
    await findStops(page);
    await expect(reach).toContainText("at 1:30 PM");
    expect(before).toBeGreaterThan(0);

    await page.getByLabel("Stop limit").fill("501");
    await expect(
        page.getByText("Enter a stop limit from 100 to 500 for Medium."),
    ).toBeVisible();
    await find.click();
    await expect(page.getByLabel("Stop limit")).toBeFocused();
    await expect(page.locator(".map-badge")).toHaveCount(0);
});

test("plans from the game's start and publishes a new one only when it is used", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    const union = "Union Station";
    const other = "Lakewood-Wadsworth Station";
    const change = page.getByRole("button", { name: "Change starting stop" });
    const create = page.getByRole("button", { name: "Create game" });
    const useStops = page.getByRole("button", { name: "Use these stops" });
    const again = page.getByRole("button", { name: "Suggest again" });
    const stale = page.getByText(/Suggested stops are out of date/);
    const pickOther = async () => {
        await change.click();
        await page.getByLabel("Search starting stops").fill(other);
        await page
            .getByRole("list", { name: "Matching starts" })
            .getByRole("button")
            .filter({ hasText: "Rail" })
            .first()
            .click();
        await expect(star(page, other, "Trial start")).toHaveCount(1);
        await expect(
            page.getByText(
                `If you use these stops, ${other} becomes the start both teams see.`,
            ),
        ).toBeVisible();
    };

    await chooseStart(page, union, "Rail");
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await expect(method(page, SPACED)).toBeChecked();
    await expect(
        page.getByText(`${union} stays the start both teams see.`),
    ).toBeVisible();
    await method(page, "One start").check();
    await expect(
        page.getByText(`${union} is the start both teams see.`),
    ).toBeVisible();
    await pickOther();
    await shot(page, "start-trial");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(star(page, union)).toHaveCount(1);
    await create.click();
    expect((await created(page))[0].startStopId).toBe("33727");

    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, "One start").check();
    await expect(
        page.getByText(`${union} is the start both teams see.`),
    ).toBeVisible();
    await page.getByRole("radio", { name: "Different starts" }).check();
    await expect(star(page, union)).toHaveCount(1);
    await findStops(page);
    await expect(
        page.getByText(`${union} stays the start both teams see.`),
    ).toBeVisible();
    await useStops.click();
    await expect(again).toBeFocused();
    await expect(stale).toHaveCount(0);
    await create.click();
    expect((await created(page))[1].startStopId).toBe("33727");

    await again.click();
    await expect(method(page, "Different starts")).toBeChecked();
    await method(page, "One start").check();
    await pickOther();
    await findStops(page);
    await expect(
        page.getByRole("region", { name: "Suggested stops" }),
    ).toContainText(`${other} becomes the start both teams see.`);
    await expect(useStops).toBeInViewport({ ratio: 1 });
    await shot(page, "start-ready");
    await useStops.click();
    await expect(star(page, other)).toHaveCount(1);
    await expect(stale).toHaveCount(0);
    await create.click();
    expect((await created(page))[2].startStopId).toBe("34237");

    await chooseStart(page, union, "Rail");
    await expect(stale).toContainText("You changed the start.");
});

const planButton = (page: Page) =>
    page.getByRole("button", { name: "Plan from start" });
const plannedBorder = (page: Page) =>
    page.getByRole("region", { name: "Suggested border" });
const usePlan = (page: Page) =>
    page.getByRole("button", { name: "Use border and stops" });

async function pickPlanStart(page: Page, name: string) {
    await page.getByLabel("Search starting stops").fill(name);
    await page
        .getByRole("list", { name: "Matching starts" })
        .getByRole("button")
        .filter({ hasText: "Rail" })
        .first()
        .click();
    await expect(star(page, name, "Trial start")).toBeInViewport({ ratio: 1 });
}

async function previewPlan(page: Page) {
    await page.getByRole("button", { name: "Preview border" }).click();
    await expect(usePlan(page)).toBeInViewport({ ratio: 1, timeout: 45_000 });
}

const ENGLEWOOD = { id: "33712", name: "Englewood Station" };

async function planFromEnglewood(page: Page) {
    await page.getByRole("radio", { name: "Small" }).check();
    await planButton(page).click();
    await pickPlanStart(page, ENGLEWOOD.name);
    await previewPlan(page);
}

test("plans a border and stops from a start outside the old border", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    const starter = await stopCount(page);
    await planButton(page).click();
    await expect(
        page.getByRole("heading", { name: "Plan from start" }),
    ).toBeFocused();
    await expect(page.getByLabel("Stop limit")).toHaveValue("45");
    await expect(page.getByRole("radio", { name: "One start" })).toHaveCount(0);
    await page.getByRole("button", { name: "Preview border" }).click();
    await expect(page.getByLabel("Search starting stops")).toBeFocused();
    await expect(page.getByText("Choose where hiders start.")).toBeVisible();

    await pickPlanStart(page, ENGLEWOOD.name);
    await previewPlan(page);
    const result = plannedBorder(page);
    const count = await stopCount(page);
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(45);
    await expect(result).toContainText(
        /Leaving Englewood Station at 10:00 AM Denver time, hiders could reach \d+ stops in 30 min\./,
    );
    await expect(result).toContainText(
        new RegExp(
            `This border keeps ${count} of them as hiding stops and leaves \\d+ outside\\.`,
        ),
    );
    await expect(
        page.getByRole("radio", { name: "All in reach" }),
    ).toBeChecked();
    await expect.poll(() => reachedMarks(page)).toBeGreaterThan(0);
    await shot(page, "plan-in-reach");
    await page.getByRole("radio", { name: "Hiding stops" }).check();
    await expect.poll(() => reachedMarks(page)).toBe(0);
    await expectWholeBorder(page);
    await shot(page, "plan-hiding-stops");

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(planButton(page)).toBeFocused();
    await expect(page.locator(".start-pin")).toHaveCount(0);
    await expectWholeBorder(page);
    expect(await stopCount(page)).toBe(starter);
    await createGame(page).click();

    await planButton(page).click();
    await pickPlanStart(page, ENGLEWOOD.name);
    await previewPlan(page);
    const shown = await page.locator(".summary__count").innerText();
    await usePlan(page).click();
    await expect(page.getByRole("tab", { name: "Border" })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(
        page.getByRole("button", { name: "Edit border" }),
    ).toBeFocused();
    await expect(page.locator(".summary__count")).toHaveText(shown, {
        useInnerText: true,
    });
    await expect(star(page, ENGLEWOOD.name)).toHaveCount(1);
    await expectWholeBorder(page);
    await shot(page, "plan-used");
    await createGame(page).click();

    await page.getByRole("button", { name: "Undo suggested stops" }).click();
    await expect(
        page.getByRole("button", { name: "Edit border" }),
    ).toBeFocused();
    expect(await stopCount(page)).toBe(starter);
    await createGame(page).click();

    const [cancelled, planned, undone] = await requests(page);
    expect(cancelled.setup.boundary).toEqual(SMALL_BOUNDARY);
    expect(cancelled.setup.startStopId).toBeUndefined();
    expect(undone).toEqual(cancelled);

    const { setup, plan } = planned;
    const day = serviceDay(catalog, setup.date).stops;
    const inBorder = (ring: Setup["boundary"]) =>
        new Set(stopsInside(day, ring).map(({ id }) => id));
    expect(inBorder(SMALL_BOUNDARY)).not.toContain(ENGLEWOOD.id);
    expect(inBorder(setup.boundary)).toContain(ENGLEWOOD.id);
    expect(setup.startStopId).toBe(ENGLEWOOD.id);
    expect(plan.days[0].stopIds).toHaveLength(count);
    expect(shown).toContain(formatArea(ringAreaSqMi(setup.boundary)));
    expect(createBoard(catalog, setup).ok).toBe(true);
});

test("keeps a planned border that was edited when suggesting again", async ({
    page,
}) => {
    await open(page);
    await planFromEnglewood(page);
    await usePlan(page).click();
    await page.getByRole("button", { name: "Edit border" }).click();
    await expect(
        page.getByRole("radio", { name: "Major roads" }),
    ).toBeChecked();
    await page.getByRole("button", { name: "Fit to 100 sq mi" }).click();
    await expect(page.locator(".border-bar__stats")).toHaveText(
        /stops · (9[8-9](\.\d)?|100) sq mi/,
    );
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(
        page.getByText("You changed the border. No new stops were added."),
    ).toBeVisible();
    await shot(page, "plan-edited");
    const area = async () =>
        (await page.locator(".summary__count").innerText()).split(" · ")[1];
    const edited = await area();

    await page.getByRole("button", { name: "Suggest again" }).click();
    await expect(method(page, SPACED)).toBeChecked();
    await expect(page.getByLabel("Stop limit")).toHaveValue("100");
    await findStops(page);
    await expect(plannedBorder(page)).toHaveCount(0);
    expect(await area()).toBe(edited);
    await page.getByRole("button", { name: "Use these stops" }).click();
    await createGame(page).click();
    await page.getByRole("button", { name: "Undo suggested stops" }).click();
    await createGame(page).click();
    const [again, undone] = await created(page);
    expect(again.startStopId).toBe(ENGLEWOOD.id);
    expect(`${formatArea(ringAreaSqMi(again.boundary))} sq mi`).toBe(edited);
    expect(undone.boundary).toEqual(again.boundary);
    expect(undone.startStopId).toBeUndefined();
});

test("shows the reachable and hiding counts even when the road map is unavailable", async ({
    page,
}) => {
    await page.route("**/live/denver-roads.json", (route) => route.abort());
    await open(page);
    await page.getByLabel("Game date").fill("2026-12-22");
    await page.getByRole("radio", { name: "Small" }).check();
    await planButton(page).click();
    await pickPlanStart(page, "Union Station");
    await page.getByLabel("Leaving at").fill("10:26");
    await previewPlan(page);
    const result = plannedBorder(page);
    await expect(result.getByText("All in reach (761)")).toBeInViewport({
        ratio: 1,
    });
    await expect(result.getByText("Hiding stops (45)")).toBeInViewport({
        ratio: 1,
    });
    await expect(result).toContainText("No points snapped to roads.");
    const allStops = await streetView(page);
    await page.getByRole("button", { name: "Zoom in" }).click();
    expect((await streetView(page)).zoom).toBeGreaterThan(allStops.zoom);
    await page.getByRole("button", { name: "Show all stops in reach" }).click();
    await expectSameView(page, allStops);
    await page.getByRole("radio", { name: "Hiding stops" }).check();
    await expect(
        page.getByRole("button", { name: "Show the whole border" }),
    ).toBeVisible();
    await expect.poll(() => reachedMarks(page)).toBe(0);
    await expectWholeBorder(page);
    await usePlan(page).click();
    await page.getByRole("button", { name: "Edit border" }).click();
    await expect(page.locator(".border-corner").first()).toBeVisible();
});

test("keeps the old map when a plan finds nothing or can't load", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    const starter = await stopCount(page);
    await planButton(page).click();
    await tapPlace(page, hasTouch, W.lakewood);
    await stopCard(page).getByRole("button", { name: "Use as start" }).click();
    await expect(
        star(page, "Lakewood-Wadsworth Station", "Trial start"),
    ).toHaveCount(1);

    const preview = page.getByRole("button", { name: "Preview border" });
    await page.getByLabel("Leaving at").fill("02:30");
    await preview.click();
    await expect(page.getByRole("alert")).toHaveText(
        "No eligible hiding stop is in reach within 30 min. Change the start or allow more hiding time.",
    );
    await expect(page.locator(".map-badge")).toHaveCount(0);
    await shot(page, "plan-empty");

    await page.getByLabel("Leaving at").fill("10:00");
    const data = (url: URL) =>
        url.hostname === "127.0.0.1" && !url.pathname.endsWith(".js");
    await page.route(data, (route) => route.abort());
    await preview.click();
    await expect(page.getByRole("alert")).toContainText(
        "Couldn't work out stops from the RTD schedule.",
    );
    await page.unroute(data);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(usePlan(page)).toBeVisible({ timeout: 45_000 });
    await page.keyboard.press("Escape");
    expect(await stopCount(page)).toBe(starter);
    await createGame(page).click();
    const [setup] = await created(page);
    expect(setup.boundary).toEqual(SMALL_BOUNDARY);
    expect(setup.startStopId).toBeUndefined();
});

test("a start tapped while stops are being found replaces the search", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await openStop(page, "Union Station", "Rail");
    const card = stopCard(page);
    await card.getByRole("button", { name: "Close stop details" }).click();
    await page.waitForTimeout(700);
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, "Different starts").check();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(
        (url) => url.hostname === "127.0.0.1" && !url.pathname.endsWith(".js"),
        async (route) => {
            await held;
            await route.abort();
        },
    );
    const find = page.getByRole("button", { name: "Find stops" });
    await find.click();
    await expect.poll(() => page.workers().length).toBe(1);

    const map = await center(page.locator(".game-map"));
    await tap(page, hasTouch, map.x, map.y);
    const name = (await card.locator("h2").textContent()) ?? "";
    await expect(card.getByRole("button", { name: /^Exclude/ })).toHaveCount(0);
    await card.getByRole("button", { name: "Use as start" }).click();
    await expect.poll(() => page.workers().length).toBe(0);
    await expect(find).toBeEnabled();
    await expect(star(page, name, "Trial start")).toBeInViewport({ ratio: 1 });
    await expect(
        page.getByRole("button", { name: "Change starting stop" }),
    ).toBeFocused();
    await expect(page.getByRole("radio", { name: "One start" })).toBeChecked();
    release();

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator(".start-pin")).toHaveCount(0);
    await page.getByRole("button", { name: "Create game" }).click();
    expect((await created(page))[0].startStopId).toBeUndefined();
});

test("switching to spacing discards a trial start from the trip planner", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    await chooseStart(page, "Union Station", "Rail");
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, "One start").check();
    await page.getByRole("button", { name: "Change starting stop" }).click();
    await pickPlanStart(page, "Lakewood-Wadsworth Station");
    await method(page, SPACED).check();
    await expect(star(page, "Union Station")).toHaveCount(1);
    await findStops(page);
    await page.getByRole("button", { name: "Use these stops" }).click();
    await page.getByRole("button", { name: "Create game" }).click();
    expect((await created(page))[0].startStopId).toBe("33727");
});

test("canceling or undoing a spaced preview restores the original meeting star", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    await chooseStart(page, "Union Station", "Rail");
    const initial = await stopCount(page);
    for (const apply of [false, true]) {
        await page.getByRole("button", { name: "Suggest stops" }).click();
        await findStops(page);
        await tapPlace(page, hasTouch, W.lakewood);
        await stopCard(page)
            .getByRole("button", { name: "Use as start" })
            .click();
        await expect(
            star(page, "Lakewood-Wadsworth Station", "Trial start"),
        ).toHaveCount(1);
        if (apply) {
            await page.getByRole("button", { name: "Use these stops" }).click();
            await expect(star(page, "Lakewood-Wadsworth Station")).toHaveCount(
                1,
            );
            await page
                .getByRole("button", { name: "Undo suggested stops" })
                .click();
        } else {
            await page.getByRole("button", { name: "Cancel" }).click();
        }
        await expect(star(page, "Union Station")).toHaveCount(1);
        expect(await stopCount(page)).toBe(initial);
    }
});

test("a spaced list keeps its method and stops when the start or times change", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await findStops(page);
    await tapPlace(page, hasTouch, W.lakewood);
    await stopCard(page).getByRole("button", { name: "Use as start" }).click();
    await expect(
        page.getByRole("heading", { name: "Suggest stops" }),
    ).toBeFocused();
    await expect(
        star(page, "Lakewood-Wadsworth Station", "Trial start"),
    ).toHaveCount(1);
    await expect(method(page, SPACED)).toBeChecked();
    await expect(page.locator(".map-badge")).toHaveText("Preview");
    await expect(
        page.getByText(
            "If you use these stops, Lakewood-Wadsworth Station becomes the start both teams see.",
        ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Use these stops" }).click();

    await chooseStart(page, "Union Station", "Rail");
    await page.getByRole("tab", { name: "Game" }).click();
    await page.getByLabel("Hiding time").fill("45");
    await page.getByLabel("Start time").fill("08:00");
    await page.getByLabel("End time").fill("20:00");
    const stale = page.getByText("Suggested stops are out of date.");
    await expect(stale).toHaveCount(0);
    expect(await stopCount(page)).toBe(100);
    await createGame(page).click();
    const [{ setup, plan }] = await requests(page);
    expect(setup.startStopId).toBe("33727");
    expect(plan.days[0]).toMatchObject({ startMinute: 480, endMinute: 1200 });
    expect(plan.days[0].stopIds).toHaveLength(100);

    await page.getByLabel("Zone radius").fill("0.5");
    await expect(stale).toBeVisible();
    await page.getByRole("button", { name: "Review" }).click();
    await page.getByRole("button", { name: "Suggest again" }).click();
    await expect(method(page, SPACED)).toBeChecked();
});

test("marks suggested stops out of date after a setup change", async ({
    page,
}) => {
    await open(page);
    const starter = await stopCount(page);
    await applySuggestion(page, "Different starts");
    const total = await stopCount(page);
    await page.getByRole("tab", { name: "Game" }).click();
    const minutes = page.getByLabel("Hiding time");
    await minutes.fill("90");
    const stale = page.getByText("Suggested stops are out of date.");
    await expect(stale).toBeVisible();
    expect(await stopCount(page)).toBe(total);
    await expect(
        page.getByRole("button", { name: "Create game" }),
    ).toBeInViewport({ ratio: 1 });
    await shot(page, "suggest-out-of-date");
    await minutes.fill("60");
    await expect(stale).toHaveCount(0);
    await minutes.fill("90");
    await page.getByRole("button", { name: "Review" }).click();
    await expect(page.getByRole("tab", { name: /Stops/ })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(
        page.getByText("You changed the hiding time. No new stops were added."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Suggest again" }).click();
    await findStops(page);
    await page.getByRole("button", { name: "Use these stops" }).click();
    await expect(stale).toHaveCount(0);

    await page.getByRole("tab", { name: /Routes/ }).click();
    await page.getByRole("button", { name: /All bus/ }).click();
    await page.getByRole("button", { name: "Review" }).click();
    await page.getByRole("button", { name: "Suggest again" }).click();
    const chosen = page.getByLabel("Only use my selected routes");
    await expect(chosen).toBeChecked();
    await findStops(page);
    await expect(page.locator(".summary__detail")).toContainText("· 0 bus");
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Undo suggested stops" }).click();
    expect(await stopCount(page)).toBe(starter);
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await expect(chosen).not.toBeChecked();
    await page.getByRole("button", { name: "Cancel" }).click();

    await page.getByRole("tab", { name: "Game" }).click();
    await page.getByLabel("Game date").fill("2027-06-01");
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await expect(page.getByLabel("Game date")).toBeFocused();
});

const SATURDAY = "2027-01-02";
const SUNDAY = "2027-01-03";

const createGame = (page: Page) =>
    page.locator(".panel-foot").getByRole("button", { name: "Create game" });
const confirmation = (page: Page) => page.getByRole("alertdialog");
const dayReview = (page: Page) =>
    page.getByRole("dialog", { name: "Review each day" });
const servicePanel = (page: Page) =>
    page.getByRole("dialog", { name: "Check service" });
async function serviceMarkers(page: Page) {
    const { bus, rail } = await markPixels(servicePanel(page));
    return { bus: bus > 0, rail: rail > 0 };
}
const lineRow = (page: Page, code: string) =>
    servicePanel(page)
        .getByRole("list", { name: "Lines by frequency" })
        .getByRole("button", { name: new RegExp(`^${code} `) });

function mediumLines(date: string): string[] {
    const inside = stopsInside(
        serviceDay(catalog, date).stops,
        MEDIUM_BOUNDARY,
    );
    const routeIds = new Set(inside.flatMap((stop) => stop.routeIds));
    return [...routeIds].map((id) => catalog.routeById.get(id)!.code).sort();
}

async function expectService(
    page: Page,
    { date, when, stops }: { date: string; when: string; stops: number },
) {
    const panel = servicePanel(page);
    await expect(panel.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(panel).toHaveAccessibleDescription(when);
    await expect(lineRow(page, "W")).toBeVisible({ timeout: 20_000 });
    const codes = await panel.locator(".service-badge").allTextContents();
    expect(codes.sort()).toEqual(mediumLines(date));

    await panel.getByRole("tab", { name: "Reach" }).click();
    const reach = panel.getByRole("tabpanel", { name: "Reach" });
    await reach.getByText("How we count").click();
    await expect(
        reach.getByText(`the same ${stops} hiding stops`),
    ).toBeVisible();
    await panel.getByRole("tab", { name: "Lines" }).click();
}

async function addSunday(page: Page) {
    await page.getByLabel("Game date").fill(SATURDAY);
    await page.getByRole("button", { name: "Add another day" }).click();
    await expect(page.getByLabel("Day 2 date")).toHaveValue(SUNDAY);
}

async function reviewedStops(page: Page): Promise<number> {
    const count = dayReview(page).locator(".summary__count strong");
    await expect(count).toBeVisible({ timeout: 45_000 });
    return Number((await count.textContent())?.replace(/,/g, ""));
}

test("names the game for everyone to see and refuses a link in it", async ({
    page,
}) => {
    await open(page);
    const name = page.getByLabel("Public game name");
    await expect(name).toHaveValue(/\w+ \w+/);
    await expect(name).toHaveAccessibleDescription(
        "Anyone can see the name and status. You can’t rename it later. Joining requires a team link.",
    );
    await name.focus();
    await page.keyboard.type("Tom at example.com");
    await expect(name).toHaveValue("Tom at example.com");
    await expect(name).toHaveAccessibleDescription(/links and invite codes/);
    await page.getByRole("tab", { name: "Border" }).click();
    await createGame(page).click();
    await expect(name).toBeFocused();
    expect(await requests(page)).toEqual([]);

    await page.keyboard.type("  Sunday Sprint ");
    await createGame(page).click();
    expect((await requests(page))[0].publicName).toBe("Sunday Sprint");
});

test("says which Denver hours a game created now wouldn't last for, and still creates it", async ({
    page,
}) => {
    await open(page);
    const date = page.getByLabel("Game date");
    const start = page.getByLabel("Start time");
    const end = page.getByLabel("End time");
    const notice = page
        .getByRole("group", { name: "Name and days" })
        .getByRole("status");
    const lead =
        "A game created now is removed about Mon, Jan 11, 10:30 PM Denver time, before play";
    for (const [day, from, to, cut] of [
        ["2027-01-11", "10:00", "17:00", null],
        ["2027-01-11", "10:00", "22:30", null],
        ["2027-01-11", "10:00", "22:31", "ends on Mon, Jan 11."],
        ["2027-01-11", "10:00", "00:00", "ends on Mon, Jan 11."],
        ["2027-01-11", "22:30", "00:00", "starts on Mon, Jan 11."],
        ["2027-01-12", "00:00", "01:00", "starts on Tue, Jan 12."],
        ["2027-02-14", "10:00", "17:00", "starts on Sun, Feb 14."],
    ] as const) {
        await date.fill(day);
        await start.fill(from);
        await end.fill(to);
        const at = `${day} ${from}-${to}`;
        if (cut) await expect(notice, at).toContainText(`${lead} ${cut}`);
        else await expect(notice, at).toHaveCount(0);
    }
    const more = page.getByRole("button", { name: "Show more settings" });
    if (await more.isVisible()) {
        await more.click();
        const panel = page.getByRole("complementary", { name: "Game setup" });
        await panel.evaluate(async (element) => {
            const transitions = element.getAnimations();
            await Promise.all(transitions.map((motion) => motion.finished));
        });
    }
    await notice.scrollIntoViewIfNeeded();
    await expect(notice).toBeInViewport({ ratio: 1 });
    expect(await notice.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
        0,
    );
    await shot(page, "late-day");
    await createGame(page).click();
    const [{ plan }] = await requests(page);
    expect(plan.days[0].date).toBe("2027-02-14");
});

test("creates a one-day game at once, with exact stops only when suggested", async ({
    page,
}) => {
    await open(page);
    await page.getByLabel("Game date").fill(SATURDAY);
    await page.getByLabel("Start time").fill("16:00");
    await page.getByLabel("End time").fill("00:00");
    await createGame(page).click();
    const day = { date: SATURDAY, startMinute: 960, endMinute: 1440 };
    const [manual] = await requests(page);
    expect(manual.plan).toEqual({ days: [day] });
    expect(manual.setup.routeIds).toHaveLength(11);

    await applySuggestion(page);
    await page.getByLabel("Search stops inside the border").fill("Union");
    await page
        .locator(".stop-row", { hasText: "Rail" })
        .getByRole("button", { name: /Exclude/ })
        .first()
        .click();
    const total = await stopCount(page);
    await createGame(page).click();
    await expect(dayReview(page)).toHaveCount(0);
    const suggested = (await requests(page))[1];
    const { stopIds, ...rest } = suggested.plan.days[0];
    expect(rest).toEqual(day);
    expect(stopIds).toHaveLength(total);
    expect(suggested.plan.suggestion).toEqual({
        limit: 500,
        start: "spaced",
        chosenRoutesOnly: false,
    });
    expect(suggested.setup.routeIds).toHaveLength(catalog.routes.length);
    expect(suggested.setup.excludedStopIds).toHaveLength(1);
    expect(stopIds).not.toContain(suggested.setup.excludedStopIds[0]);
});

test("reviews each day's suggested stops, then creates one game after one confirmation", async ({
    page,
}) => {
    await open(page, "?confirm");
    await addSunday(page);
    await page.getByLabel("Day 2 start time").fill("08:30");
    await page.getByLabel("Day 2 end time").fill("12:00");
    await applySuggestion(page);
    const saturday = await stopCount(page);
    const use = page.getByRole("button", { name: "Use these stops" });

    await createGame(page).click();
    await expect(dayReview(page)).toContainText("Day 2 of 2");
    await dayReview(page).getByRole("button", { name: "Edit days" }).click();
    await expect(dayReview(page)).toHaveCount(0);
    await expect(page.getByLabel("Day 2 start time")).toHaveValue("08:30");

    await createGame(page).click();
    await page.goBack();
    await expect(dayReview(page)).toContainText("Day 1 of 2");
    expect(await reviewedStops(page)).toBe(saturday);
    await use.click();
    await expect(dayReview(page)).toContainText("8:30 AM – 12 PM");
    const sunday = await reviewedStops(page);
    await shot(page, "two-days-review");
    await use.click();

    const dismissals = [
        () => page.goBack(),
        () =>
            confirmation(page).getByRole("button", { name: "Cancel" }).click(),
        () => page.keyboard.press("Escape"),
    ];
    for (const dismiss of dismissals) {
        await expect(confirmation(page)).toBeVisible();
        await expect(dayReview(page)).toHaveCount(0);
        await dismiss();
        await expect(confirmation(page)).toHaveCount(0);
        await expect(dayReview(page)).toHaveCount(0);
        await expect(createGame(page)).toBeFocused();
        expect(await requests(page)).toEqual([]);
        await createGame(page).click();
    }
    await expect(confirmation(page)).toBeVisible();
    await shot(page, "two-days-confirm");
    await confirmation(page)
        .getByRole("button", { name: "Create game" })
        .click();
    await expect.poll(async () => (await requests(page)).length).toBe(1);

    const [{ setup, plan }] = await requests(page);
    expect(plan.days).toEqual([
        {
            date: SATURDAY,
            startMinute: 600,
            endMinute: 1020,
            stopIds: expect.any(Array),
        },
        {
            date: SUNDAY,
            startMinute: 510,
            endMinute: 720,
            stopIds: expect.any(Array),
        },
    ]);
    const [first, second] = plan.days.map((day) => day.stopIds!);
    expect([first.length, second.length]).toEqual([saturday, sunday]);
    expect(new Set(second)).not.toEqual(new Set(first));
    expect(createPlan(catalog, setup, plan).ok).toBe(true);
});

test("asks for a new review after an edit, but not after a new name", async ({
    page,
}) => {
    await open(page, "?confirm");
    await addSunday(page);
    const use = page.getByRole("button", { name: "Use these stops" });
    const cancel = confirmation(page).getByRole("button", { name: "Cancel" });
    await createGame(page).click();
    await use.click();
    await expect(dayReview(page)).toContainText("Day 2 of 2");
    await use.click();
    await cancel.click();
    await expect(page.getByText("You reviewed the stops")).toBeVisible();

    await page.getByLabel("Public game name").fill("Two Day Trek");
    await createGame(page).click();
    await cancel.click();
    await page.getByRole("button", { name: "Review again" }).click();
    await expect(dayReview(page)).toContainText("Day 1 of 2");
    await page.keyboard.press("Escape");
    await expect(dayReview(page)).toHaveCount(0);

    await page.getByLabel("Zone radius").fill("0.5");
    await createGame(page).click();
    await expect(dayReview(page)).toContainText("Day 1 of 2");
    await expect(confirmation(page)).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
});

test("takes the host to the day that needs fixing", async ({ page }) => {
    await open(page);
    await addSunday(page);
    const second = page.getByRole("group", { name: "Day 2" });
    const date = page.getByLabel("Day 2 date");
    const end = page.getByLabel("Day 2 end time");
    const footer = page.locator("#setup-blocking");
    const refuse = async (field: Locator, text: string) => {
        await expect(footer).toHaveText(`Day 2: ${text}`);
        await expect(field).toHaveAccessibleDescription(text);
        await page.getByRole("tab", { name: "Border" }).click();
        await createGame(page).click();
        await expect(field).toBeFocused();
        await expect(field).toBeInViewport({ ratio: 1 });
    };
    await date.fill(SATURDAY);
    await refuse(date, "Jan 2, 2027 is already a day in this game.");
    await date.fill(SUNDAY);
    await end.fill("09:00");
    await refuse(end, "Choose an end time after the start time.");
    await shot(page, "day-error");

    await second.getByRole("button", { name: "Remove day 2" }).click();
    await expect(second).toHaveCount(0);
    await expect(
        page.getByRole("button", { name: "Add another day" }),
    ).toBeFocused();
    await createGame(page).click();
    expect((await requests(page))[0].plan.days).toHaveLength(1);
});

test("won't create a game from stops found for other hours", async ({
    page,
}) => {
    await open(page);
    const starter = await stopCount(page);
    await applySuggestion(page, "Different starts");
    await page.getByRole("tab", { name: "Game" }).click();
    await page.getByLabel("End time").fill("20:00");
    await createGame(page).click();
    await expect(
        page.getByText("You changed the hours. No new stops were added."),
    ).toBeVisible();
    const again = page.getByRole("button", { name: "Suggest again" });
    await expect(again).toBeFocused();
    expect(await requests(page)).toEqual([]);

    await again.click();
    await expect(page.getByText("10 AM – 8 PM Denver time")).toBeVisible();
    await findStops(page);
    await page.getByRole("button", { name: "Use these stops" }).click();
    await createGame(page).click();
    expect((await requests(page))[0].plan.days[0]).toMatchObject({
        startMinute: 600,
        endMinute: 1200,
    });

    await page.getByRole("button", { name: "Undo suggested stops" }).click();
    expect(await stopCount(page)).toBe(starter);
    await createGame(page).click();
    expect((await requests(page))[1].plan.suggestion).toBeUndefined();
});

test("moves the day's start only when stops for a new leaving time are used", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    await chooseStart(page, "Union Station", "Rail");
    const gameTab = page.getByRole("tab", { name: "Game" });
    const start = page.getByLabel("Start time");
    const leaving = page.getByLabel("Leaving at");
    const tryLeaving = async (time: string) => {
        await page
            .getByRole("button", { name: /Suggest (stops|again)/ })
            .click();
        await method(page, "One start").check();
        await leaving.fill(time);
    };

    await tryLeaving("13:30");
    await page.getByRole("button", { name: "Cancel" }).click();
    await gameTab.click();
    await expect(start).toHaveValue("10:00");
    await tryLeaving("18:00");
    await expect(
        page.getByText("Hiders need to leave during your hours, 10 AM – 5 PM."),
    ).toBeVisible();
    await expect(
        page.getByRole("button", { name: "Find stops" }),
    ).toHaveAttribute("data-blocked", "");
    await leaving.fill("13:30");
    await findStops(page);
    await page.getByRole("button", { name: "Use these stops" }).click();
    await gameTab.click();
    await expect(start).toHaveValue("13:30");
    await createGame(page).click();
    expect((await requests(page))[0].plan).toMatchObject({
        days: [{ startMinute: 810 }],
        suggestion: { limit: 100, start: "fixed" },
    });
    await page.getByRole("tab", { name: "Stops" }).click();
    await page.getByRole("button", { name: "Undo suggested stops" }).click();
    await gameTab.click();
    await expect(start).toHaveValue("10:00");
});

test("Reach opens with the same final run estimate as a fixed-start list", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    await page.getByLabel("Game date").fill("2026-12-22");
    await page.getByLabel("End time").fill("10:27");
    await chooseStart(page, "Union Station", "Rail");
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, "One start").check();
    await page.getByLabel("Leaving at").fill("10:26");
    await findStops(page);
    const panel = servicePanel(page);
    const run = panel.getByRole("checkbox", { name: "Add a final run" });
    const checkReach = async () => {
        await page.getByRole("button", { name: "Check service" }).click();
        await expect
            .poll(() => serviceMarkers(page))
            .toEqual({ bus: true, rail: true });
        await panel.getByRole("tab", { name: "Reach" }).click();
        await expect(run).toBeChecked({ timeout: 20_000 });
        const chart = panel.getByRole("group", {
            name: /^Hiding stops in reach/,
        });
        await expect(chart).toContainText("100 of 100");
        expect(await serviceMarkers(page)).toEqual({ bus: false, rail: false });
        await run.uncheck();
        await panel
            .getByRole("button", { name: "Close service check" })
            .click();
    };
    await checkReach();
    await page.getByRole("button", { name: "Use these stops" }).click();
    await page.getByRole("tab", { name: "Game" }).click();
    await checkReach();
});

test("a final run changes Reach for this minute without changing the hiding list", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Medium" }).check();
    await page.getByLabel("Game date").fill("2026-12-22");
    await page.getByLabel("Hiding time").fill("30");
    await page.getByLabel("Start time").fill("10:25");
    await page.getByLabel("End time").fill("10:27");
    const stops = await stopCount(page);
    await page.getByRole("button", { name: "Check service" }).click();
    const panel = servicePanel(page);
    await panel.getByRole("tab", { name: "Reach" }).click();
    await panel.getByLabel("Search starts").fill("Union Station");
    await panel
        .getByRole("list", { name: "Matching starts" })
        .getByRole("button", { name: /Rail/ })
        .first()
        .click();

    const run = panel.getByRole("checkbox", { name: "Add a final run" });
    const chart = panel.getByRole("group", { name: /^Hiding stops in reach/ });
    await expect(run).toBeVisible({ timeout: 20_000 });
    await expect(run).not.toBeChecked();
    await chart.getByRole("slider").press("End");
    await expect(chart).toContainText("10:26 AM");
    await expect(chart).toContainText(`46 of ${stops}`);
    await run.check();
    await expect(chart).toContainText(`62 of ${stops}`);
    await expect(panel).toContainText("Adds 16 stops leaving at 10:26 AM");
    const extra = panel
        .locator("details")
        .filter({ hasText: "Only with a run" });
    await extra.locator("summary").click();
    const westminster = extra.getByRole("button", {
        name: /^Westminster Station /,
    });
    await westminster.click();
    const pin = panel.locator(".service-located");
    await expect(pin).toContainText("In reach with a final run");
    await chart.getByRole("button", { name: "One minute earlier" }).click();
    await expect(pin).toContainText("Out of reach leaving at 10:25 AM");
    await expect(westminster).toHaveCount(0);
    await run.uncheck();
    await expect(extra).toHaveCount(0);
    await panel.getByRole("button", { name: "Close service check" }).click();
    expect(await stopCount(page)).toBe(stops);
    await expect(setStart(page)).toBeVisible();
});

test("keeps proposed rail and bus stops over the lines and heatmap", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await page.getByLabel("Game date").fill("2026-12-26");
    await page.getByRole("radio", { name: "Small" }).check();
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await findStops(page);
    await page.getByRole("button", { name: "Check service" }).click();
    const panel = servicePanel(page);
    const proposed = { bus: true, rail: true };
    await expect(lineRow(page, "W")).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => serviceMarkers(page)).toEqual(proposed);
    await lineRow(page, "W").click();
    await expect(
        panel.locator(".leaflet-live-service-stops-pane canvas"),
    ).toBeVisible();
    expect(await serviceMarkers(page)).toEqual(proposed);
    await panel.getByRole("button", { name: "All lines" }).click();
    await panel.getByRole("tab", { name: "Heatmap" }).click();
    await expect(heatCanvas(page)).toBeVisible();
    await expect.poll(() => serviceMarkers(page)).toEqual(proposed);
    await tapHeatmap(page, hasTouch, W.lakewood);
    await expect(panel.locator(".service-located")).toContainText(
        "Lakewood-Wadsworth Station. W Line",
    );
});

test("checks service from setup, a preview and a day's review without losing anything", async ({
    page,
    hasTouch,
}) => {
    const press = (button: Locator) =>
        hasTouch ? button.tap() : button.click();
    await open(page);
    await addSunday(page);
    const check = page.getByRole("button", { name: "Check service" });
    const panel = servicePanel(page);
    const close = panel.getByRole("button", { name: "Close service check" });
    const lineTitle = panel.getByRole("heading", { name: /^W Line/ });
    const saturday = "Sat, Jan 2 · 10 AM to 5 PM · 60 min to hide";

    const starter = await stopCount(page);
    const setupEntry = await historyEntry(page);
    await press(check);
    await expectService(page, {
        date: SATURDAY,
        when: saturday,
        stops: starter,
    });
    expect(await serviceMarkers(page)).toEqual({ bus: false, rail: false });
    await panel.getByRole("tab", { name: "Reach" }).click();
    await panel.getByLabel("Search starts").fill("Union Station");
    await panel
        .getByRole("list", { name: "Matching starts" })
        .getByRole("button", { name: /Rail/ })
        .first()
        .click();
    await expect(
        panel.getByRole("group", { name: /^Hiding stops in reach/ }),
    ).toContainText(new RegExp(`of ${starter}(?!\\d)`), { timeout: 20_000 });
    await press(close);
    await expect(panel).toHaveCount(0);
    await expectFocusStays(check, setupEntry);
    await expect(setStart(page)).toBeVisible();
    await expect(page.getByLabel("Game date")).toHaveValue(SATURDAY);
    await expect(page.getByLabel("Day 2 date")).toHaveValue(SUNDAY);
    expect(await stopCount(page)).toBe(starter);

    await page.getByRole("button", { name: "Suggest stops" }).click();
    await page.getByLabel("Stop limit").fill("300");
    await findStops(page);
    const found = await stopCount(page);
    expect(found).not.toBe(starter);
    await press(check);
    await expectService(page, { date: SATURDAY, when: saturday, stops: found });
    await lineRow(page, "W").click();
    await expect(lineTitle).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(lineTitle).toHaveCount(0);
    await expect(lineRow(page, "W")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expectFocusStays(check, setupEntry);
    expect(await stopCount(page)).toBe(found);
    await expect(page.locator(".map-badge")).toHaveText("Preview");
    await page.getByRole("button", { name: "Use these stops" }).click();

    await createGame(page).click();
    await expect(dayReview(page)).toContainText("Day 2 of 2");
    const sunday = await reviewedStops(page);
    const reviewEntry = await historyEntry(page);
    await press(check);
    await expectService(page, {
        date: SUNDAY,
        when: "Sun, Jan 3 · 10 AM to 5 PM · 60 min to hide",
        stops: sunday,
    });
    await expect
        .poll(() => serviceMarkers(page))
        .toEqual({ bus: true, rail: true });
    await lineRow(page, "W").click();
    await expect(lineTitle).toBeFocused();
    await page.goBack();
    await expect(lineTitle).toHaveCount(0);
    await expect(lineRow(page, "W")).toBeFocused();
    await press(close);
    await expect(panel).toHaveCount(0);
    await expectFocusStays(check, reviewEntry);
    await expect(dayReview(page)).toContainText("Day 2 of 2");
    expect(await reviewedStops(page)).toBe(sunday);
    expect(await requests(page)).toEqual([]);

    await press(check);
    await lineRow(page, "W").click();
    await expect(lineTitle).toBeFocused();
    await press(close);
    await expect(panel).toHaveCount(0);
    await expectFocusStays(check, reviewEntry);
    await page.goBack();
    await expect(dayReview(page)).toContainText("Day 1 of 2");
    await page.goBack();
    await expect(dayReview(page)).toHaveCount(0);
    await expect(createGame(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL("about:blank");
});

test("offers the way back to all games without crowding a small phone", async ({
    page,
}) => {
    await open(page);
    const games = page.getByRole("button", { name: "Games" });
    await expect(games).toHaveCount(0);
    await open(page, "?games");
    await games.click();
    expect(await page.evaluate(() => window.liveSetup?.games)).toBe(1);
    await addSunday(page);
    for (const width of [320, 375, 430]) {
        await test.step(`${width} wide`, async () => {
            await page.setViewportSize({ width, height: 667 });
            const title = page.getByRole("heading", { level: 1 });
            expect((await title.boundingBox())!.height).toBeLessThan(30);
            for (const name of ["Games", "Join game"]) {
                const button = page.getByRole("button", { name });
                await expect(button).toBeInViewport({ ratio: 1 });
                const box = (await button.boundingBox())!;
                expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(
                    44,
                );
            }
            expect(
                await page.evaluate(
                    () =>
                        document.documentElement.scrollWidth -
                        window.innerWidth,
                ),
            ).toBe(0);
        });
    }
});

test("cancels a slow suggestion and retries a failed one", async ({ page }) => {
    await open(page);
    const total = await stopCount(page);
    const data = (url: URL) =>
        url.hostname === "127.0.0.1" && !url.pathname.endsWith(".js");
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(data, async (route) => {
        await held;
        await route.abort();
    });
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, "Different starts").check();
    await page.getByRole("button", { name: "Find stops" }).click();
    await expect(
        page.getByRole("button", { name: "Finding stops…" }),
    ).toBeDisabled();
    await expect.poll(() => page.workers().length).toBe(1);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => page.workers().length).toBe(0);
    await expect(
        page.getByRole("button", { name: "Suggest stops" }),
    ).toBeFocused();
    release();
    expect(await stopCount(page)).toBe(total);

    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, "Different starts").check();
    await page.getByRole("button", { name: "Find stops" }).click();
    await expect(page.getByRole("alert")).toContainText(
        "Couldn't work out stops from the RTD schedule.",
    );
    await expect(page.locator(".map-badge")).toHaveCount(0);
    await shot(page, "suggest-unavailable");
    await page.unroute(data);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(
        page.getByRole("button", { name: "Use these stops" }),
    ).toBeVisible({ timeout: 45_000 });
    await page.keyboard.press("Escape");
    expect(await stopCount(page)).toBe(total);
});

test("keeps the map useful and the primary action visible", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    const viewport = page.viewportSize();
    if (!viewport) throw new Error("no viewport");
    const layout = await page.evaluate(() => {
        const scrollers = [...document.querySelectorAll<HTMLElement>("body *")]
            .filter((el) => {
                const style = getComputedStyle(el);
                return (
                    /(auto|scroll)/.test(style.overflowY) &&
                    el.scrollHeight > el.clientHeight
                );
            })
            .map((el) => el.className);
        return {
            overflowX: document.documentElement.scrollWidth > window.innerWidth,
            scrollers,
        };
    });
    expect(layout.overflowX).toBe(false);
    expect(layout.scrollers).toEqual(["panel-scroll"]);
    const map = await page.locator(".setup-map").boundingBox();
    expect(map?.height ?? 0).toBeGreaterThan(
        viewport.height * (hasTouch ? 0.3 : 0.8),
    );
    for (const name of ["Zoom in", "Zoom out", "Show the whole border"]) {
        const box = await page.getByRole("button", { name }).boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(44);
    }
    await page.getByRole("tab", { name: /Stops/ }).click();
    await shot(page, "stops");
    if (hasTouch) {
        await page.getByRole("button", { name: "Show more settings" }).click();
        await expect(
            page.getByRole("button", { name: "Show more map" }),
        ).toBeVisible();
        await shot(page, "expanded");
    }
});

const editDays = (page: Page) =>
    page
        .getByRole("banner")
        .getByRole("button", { name: "Edit name and days" });

test("offers a start, suggested stops, service and the days before any scrolling", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    const suggest = page.getByRole("button", { name: "Suggest stops" });
    const service = page.getByRole("button", { name: "Check service" });
    const sizes = page.getByRole("group", { name: "Size" }).getByRole("radio");
    const load = async (width: number, height: number) => {
        await page.setViewportSize({ width, height });
        await page.reload();
        await expect(sizes).toHaveCount(2);
        for (const size of await sizes.all())
            await expect(size).toBeInViewport({ ratio: 1 });
        await expect(planButton(page)).toBeInViewport({ ratio: 1 });
        const plan = (await planButton(page).boundingBox())!;
        expect(plan.height).toBeGreaterThanOrEqual(44);
        await expect(editDays(page)).toBeInViewport({ ratio: 1 });
        const days = (await editDays(page).boundingBox())!;
        expect(days.height).toBeGreaterThanOrEqual(44);
        expect(await sideScroll(page)).toEqual([0, 0]);
        await expectWholeBorder(page);
        await shot(page, `first-load-${width}x${height}`);
    };
    for (const [width, height] of [
        [360, 640],
        [390, 664],
        [412, 839],
    ]) {
        await test.step(`${width}x${height}`, async () => {
            await load(width, height);
            const actions = [setStart(page), suggest, service];
            for (const action of actions)
                await expect(action).toBeInViewport({ ratio: 1 });
            const [first, ...others] = await Promise.all(
                actions.map(async (action) => (await action.boundingBox())!),
            );
            expect(first.height).toBeGreaterThanOrEqual(44);
            let left = first;
            for (const right of others) {
                expect(right.height).toBe(left.height);
                expect(right.y).toBe(left.y);
                expect(right.x).toBeGreaterThan(left.x + left.width);
                expect(right.width).toBeCloseTo(left.width, 0);
                left = right;
            }

            const lines = await center(service);
            await tap(page, hasTouch, lines.x, lines.y);
            await servicePanel(page)
                .getByRole("button", { name: /Close/ })
                .click();
            await expect(service).toBeFocused();

            const start = await center(setStart(page));
            await tap(page, hasTouch, start.x, start.y);
            await expect(
                page.getByLabel("Search stops inside the border"),
            ).toBeFocused();
            await page.getByRole("tab", { name: "Game" }).click();
            const stops = await center(suggest);
            await tap(page, hasTouch, stops.x, stops.y);
            await expect(
                page.getByRole("heading", { name: "Suggest stops" }),
            ).toBeFocused();
        });
    }
    await load(320, 568);
});

test("opens the name and days from the top bar without losing edits", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    const name = page.getByLabel("Public game name");
    const date = page.getByLabel("Game date");
    const start = page.getByLabel("Start time");
    await name.fill("Union Station Dash");
    await start.fill("09:30");
    for (const [width, height] of [
        [360, 640],
        [390, 664],
        [412, 839],
        [1440, 900],
    ]) {
        await test.step(`${width}x${height}`, async () => {
            await page.setViewportSize({ width, height });
            const box = (await editDays(page).boundingBox())!;
            for (const y of [box.y + 4, box.y + box.height - 4]) {
                await page.getByRole("tab", { name: "Border" }).click();
                await tap(page, hasTouch, box.x + box.width / 2, y);
                await expect(
                    page.getByRole("group", { name: "Name and days" }),
                ).toBeFocused();
            }
            await expect(name).toHaveValue("Union Station Dash");
            await expect(start).toHaveValue("09:30");
            for (const input of [name, date])
                await expect(input).toBeInViewport({ ratio: 1 });
            await expect(start).toBeInViewport({ ratio: 0.6 });
            await page.waitForTimeout(300);
            await shot(page, `edit-days-${width}x${height}`);
        });
    }

    await page.getByRole("tab", { name: "Border" }).click();
    await page.getByRole("button", { name: "Edit border" }).click();
    await expect(page.getByRole("banner")).toContainText("60 min to hide");
    await expect(editDays(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(editDays(page)).toBeVisible();
});

test("shows the whole border when the size changes during a zoom", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("radio", { name: "Medium" }).check();
    await expectWholeBorder(page);

    await page.getByRole("button", { name: "Zoom out" }).click();
    await page.getByRole("radio", { name: "Small" }).check();
    await expectWholeBorder(page);
});

test("shows the whole border when a zoom and a size change share a frame", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    await page.waitForTimeout(500);
    await page.evaluate(() => {
        document.querySelector<HTMLElement>('[aria-label="Zoom in"]')!.click();
        document
            .querySelector<HTMLElement>('input[type="radio"]:not(:checked)')!
            .click();
    });
    await expect(page.getByRole("radio", { name: "Medium" })).toBeChecked();
    await expectWholeBorder(page);
});

async function suggestFromStation(page: Page) {
    await stopCard(page).getByRole("button", { name: "Use as start" }).click();
    await page.getByRole("tab", { name: "Game" }).click();
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, "One start").check();
}

test("new suggestions show the whole board, then the map stays where the player leaves it", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    await page.getByLabel("Game date").fill("2026-12-26");
    await openStop(page, "Union Station", "Rail");
    expect((await streetView(page)).zoom).toBeCloseTo(15, 3);
    await suggestFromStation(page);
    await findStops(page);
    await expectWholeBorder(page);
    await shot(page, "suggest-whole-board");

    const inspectAndLeave = async () => {
        const before = await streetView(page);
        await tapPlace(page, hasTouch, W.lakewood);
        await expectWholeLine(page);
        await tapPlace(page, hasTouch, NO_STOP_NEARBY);
        await expect(stopCard(page)).toHaveCount(0);
        await expectSameView(page, before);
    };
    await inspectAndLeave();

    await page.getByRole("button", { name: "Zoom in" }).click();
    const chosen = await dragMap(page, { x: 30, y: -20 });
    await inspectAndLeave();
    await page.getByRole("button", { name: "Check service" }).click();
    await servicePanel(page).getByRole("button", { name: /Close/ }).click();
    await expect(servicePanel(page)).toHaveCount(0);
    await expectSameView(page, chosen);
    await page.getByRole("button", { name: "Use these stops" }).click();
    await expectSameView(page, chosen);

    await page.getByRole("button", { name: "Suggest again" }).click();
    await expectSameView(page, chosen);
    await findStops(page);
    await expectWholeBorder(page);
});

test("suggestions that arrive while the map still flies to a stop show the whole board", async ({
    page,
}) => {
    await open(page);
    await page.getByLabel("Game date").fill("2026-12-26");
    await page.getByRole("tab", { name: /Stops/ }).click();
    await page
        .getByLabel("Search stops inside the border")
        .fill("Union Station");
    await page.clock.pauseAt(new Date("2026-12-22T05:31:00Z"));
    await railStation(page).click();
    await page.clock.runFor(100);
    await suggestFromStation(page);
    await findStops(page);
    await page.clock.resume();
    await expectWholeBorder(page);
});

test("suggestions that arrive during a pinch show the whole board once the fingers lift", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("button", { name: "Suggest stops" }).click();
    await method(page, "Different starts").check();
    const whole = await streetView(page);
    const { x, y } = await center(page.locator(".game-map"));
    const pinch = (type: string, reaches: number[]) =>
        page.locator(".game-map__leaflet").evaluate(
            (map, { type, x, y, reaches }) => {
                const touches = reaches.map((reach) => ({
                    clientX: x + reach,
                    clientY: y,
                }));
                const event = new Event(type, { bubbles: true });
                map.dispatchEvent(Object.assign(event, { touches }));
            },
            { type, x, y, reaches },
        );
    await pinch("touchstart", [-20, 20]);
    await pinch("touchmove", [-80, 80]);
    expect((await streetView(page)).zoom).toBeGreaterThan(whole.zoom + 1.5);
    await findStops(page);
    await pinch("touchend", []);
    await expectWholeBorder(page);
});

test("fits the whole border on phones held either way", async ({ page }) => {
    await open(page);
    for (const size of ["Small", "Medium"]) {
        await page.getByRole("radio", { name: size }).check();
        for (const viewport of PHONES) {
            await test.step(`${size} at ${viewport.width}x${viewport.height}`, async () => {
                await page.setViewportSize(viewport);
                await expectWholeBorder(page);
                const map = await page.locator(".setup-map").boundingBox();
                expect(map?.height).toBeGreaterThan(viewport.height * 0.42);
                await expect(
                    page.getByRole("button", { name: "Create game" }),
                ).toBeInViewport({ ratio: 1 });
                const spill = await page.evaluate(
                    () =>
                        document.documentElement.scrollWidth -
                        window.innerWidth,
                );
                expect(spill).toBe(0);
                await shot(
                    page,
                    `${size}-${viewport.width}x${viewport.height}`,
                );
            });
        }
    }
});

test("shows the whole border after the map had no room", async ({ page }) => {
    await open(page);
    await expect(page.locator("img.leaflet-tile-loaded").first()).toBeVisible();
    await page.setViewportSize({ width: 320, height: 300 });
    await expect
        .poll(
            async () => (await page.locator(".game-map").boundingBox())?.height,
        )
        .toBeLessThan(1);
    await page.getByRole("radio", { name: "Small" }).check();
    await page.setViewportSize({ width: 320, height: 420 });
    await expectWholeBorder(page, 0.5);
    await page.setViewportSize({ width: 320, height: 568 });
    await expectWholeBorder(page);
});

test("a fast flick coasts at most one small phone width after release", async ({
    page,
}) => {
    await open(page);
    const before = await streetView(page);
    const { x, y } = await center(page.locator(".game-map"));
    await page.clock.pauseAt(new Date("2026-12-22T05:31:00Z"));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 12, y + 6);
    await page.clock.runFor(10);
    await page.mouse.move(x + 120, y + 60);
    await page.mouse.up();
    await page.clock.runFor(1200);
    await page.clock.resume();

    const after = await streetView(page);
    const coast =
        Math.hypot(before.x - after.x, before.y - after.y) -
        Math.hypot(120, 60);
    expect(coast).toBeGreaterThan(0);
    expect(coast).toBeLessThanOrEqual(320);
    await page.getByRole("button", { name: "Show the whole border" }).click();
    await expectWholeBorder(page);
});

test("keeps a view the player chose when the phone turns", async ({ page }) => {
    await open(page);
    await page.setViewportSize({ width: 390, height: 664 });
    await page.waitForTimeout(500);
    const turn = () => page.setViewportSize({ width: 750, height: 342 });
    const turnBack = () => page.setViewportSize({ width: 390, height: 664 });
    const full = page.getByRole("button", { name: "Show the whole border" });

    let view = await dragMap(page, { x: 60, y: 40 });
    await turn();
    await expectSameView(page, view);
    await full.click();
    await expectWholeBorder(page);

    await page.getByRole("button", { name: "Zoom in" }).click();
    view = await streetView(page);
    await turnBack();
    await expectSameView(page, view);
    await full.click();
    await expectWholeBorder(page);

    await page.getByRole("tab", { name: /Stops/ }).click();
    await page
        .getByLabel("Search stops inside the border")
        .fill("Union Station");
    await railStation(page).click();
    view = await streetView(page);
    expect(view.zoom).toBeCloseTo(15, 3);
    await turn();
    await expectSameView(page, view);
    await page.getByRole("button", { name: "Close stop details" }).click();
    await full.click();
    await expectWholeBorder(page);
});

test("keeps the map still while a border point is being edited", async ({
    page,
}) => {
    await open(page);
    await page.setViewportSize({ width: 390, height: 664 });
    await page.getByRole("radio", { name: "Small" }).check();
    await page.getByRole("tab", { name: "Border" }).click();
    await page.getByRole("button", { name: "Edit border" }).click();
    const corners = page.locator(".border-corner");
    await expect(corners).toHaveCount(SMALL_BOUNDARY.length - 1);
    const view = await streetView(page);
    await page.setViewportSize({ width: 390, height: 630 });
    await expectSameView(page, view);

    await page.setViewportSize({ width: 750, height: 342 });
    await page.waitForTimeout(400);
    const map = await page.locator(".game-map").boundingBox();
    if (!map) throw new Error("no map");
    for (const corner of await corners.all()) {
        const { x, y } = await center(corner);
        expect(x).toBeGreaterThan(map.x);
        expect(x).toBeLessThan(map.x + map.width);
        expect(y).toBeGreaterThan(map.y);
        expect(y).toBeLessThan(map.y + map.height);
    }

    await page.getByRole("button", { name: "Zoom in" }).click();
    const closer = await streetView(page);
    await page.setViewportSize({ width: 390, height: 664 });
    await expectSameView(page, closer);
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Show the whole border" }).click();
    await expectWholeBorder(page);
});

test("keeps the border on its streets while the map flies to a stop", async ({
    page,
}) => {
    await open(page);
    await page.waitForTimeout(500);
    await page.getByRole("tab", { name: /Stops/ }).click();
    await page
        .getByLabel("Search stops inside the border")
        .fill("Union Station");
    const drift = page.evaluate(async (ring) => {
        const line = [
            ...document.querySelectorAll<SVGPathElement>(
                ".leaflet-overlay-pane path",
            ),
        ].find((path) => path.getAttribute("stroke") !== "none")!;
        const drawn = line.getAttribute("d");
        const mercatorY = (lat: number) =>
            (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
        const lngs = ring.map(([lng]) => lng);
        const lats = ring.map(([, lat]) => lat);
        const east = (Math.min(...lngs) + Math.max(...lngs) + 360) / 720;
        const south =
            (mercatorY(Math.min(...lats)) + mercatorY(Math.max(...lats))) / 2;
        const off: number[] = [];
        let startWidth = 0;
        for (let frame = 0; frame < 240; frame++) {
            await new Promise(requestAnimationFrame);
            if (line.getAttribute("d") !== drawn) break;
            const tile = document.querySelector<HTMLImageElement>(
                "img.leaflet-tile-loaded",
            );
            if (!tile) continue;
            const [z, x, y] = tile.src.match(/\d+/g)!.map(Number);
            const at = tile.getBoundingClientRect();
            const world = at.width * 2 ** z;
            startWidth ||= world;
            if (world === startWidth) continue;
            const box = line.getBoundingClientRect();
            const error = Math.hypot(
                at.x + east * world - x * at.width - box.x - box.width / 2,
                at.y + south * world - y * at.width - box.y - box.height / 2,
            );
            off.push((error * startWidth) / world);
        }
        return { frames: off.length, worst: Math.max(...off) };
    }, MEDIUM_BOUNDARY);
    await railStation(page).click();
    const { frames, worst } = await drift;
    expect(frames).toBeGreaterThan(3);
    expect(worst).toBeLessThan(3);
});

test("keeps the last streets on screen until the next zoom loads", async ({
    page,
}) => {
    await open(page);
    await page.waitForTimeout(500);
    const streets = page.locator("img.leaflet-tile-loaded");
    await expect(streets.first()).toBeVisible();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("https://tile.openstreetmap.org/**", async (route) => {
        await held;
        await route.fulfill({ contentType: "image/png", body: TILE });
    });
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.waitForTimeout(500);
    expect(await streets.count()).toBeGreaterThan(0);
    release();
});

test("shows the parent's busy and error states", async ({ page }) => {
    await open(
        page,
        "?creating&error=Could%20not%20reach%20the%20game%20server.",
    );
    await expect(page.getByRole("alert")).toHaveText(
        "Could not reach the game server.",
    );
    const button = page.getByRole("button", { name: "Creating game…" });
    await expect(button).toBeDisabled();
    await shot(page, "busy-error");
});

test("recovers a missing street map without losing stop filters", async ({
    page,
}) => {
    await open(page);
    let available = false;
    await page.route("https://tile.openstreetmap.org/**", (route) =>
        available
            ? route.fulfill({ contentType: "image/png", body: TILE })
            : route.abort(),
    );
    await page.reload();
    const retry = page.getByRole("button", { name: "Retry street map" });
    await expect(retry).toBeVisible();
    await page.getByRole("radio", { name: "Small" }).check();
    expect(await stopCount(page)).toBe(31);
    await page.getByRole("button", { name: "Show the whole border" }).click();
    await expectWholeBorder(page, 0.5);
    available = true;
    await retry.click();
    const tile = page.locator("img.leaflet-tile-loaded").first();
    await expect(tile).toBeVisible();
    expect(await tile.getAttribute("src")).toMatch(/\/\d+\/\d+\/\d+\.png$/);
    await expect(retry).toHaveCount(0);
    await expect(page.getByRole("radio", { name: "Small" })).toBeChecked();
    expect(await stopCount(page)).toBe(31);
});

test("GameMap shows play overlays as text and reports taps", async ({
    page,
    hasTouch,
}) => {
    const outside = await open(page, "?play");
    await expect(page.locator(".map-badge")).toHaveText("Preview");
    const label = page.locator(".map-label");
    await expect(label).toHaveText("Seekers <b>here</b>");
    await expect(label.locator("b")).toHaveCount(0);
    await expect(page.locator('path[stroke-dasharray="6 6"]')).toHaveCount(2);
    await page.waitForTimeout(900);
    const map = await center(page.locator(".game-map"));
    await tap(page, hasTouch, map.x, map.y);
    const box = await page.locator(".game-map").boundingBox();
    await tap(
        page,
        hasTouch,
        (box?.x ?? 0) + 70,
        (box?.y ?? 0) + (box?.height ?? 0) - 70,
    );
    const play = await page.evaluate(() => window.liveSetup?.play);
    expect(play?.stops).toEqual([play?.selectedId]);
    expect(play?.points).toHaveLength(1);
    await shot(page, "play-map");
    expect(outside).toEqual([]);
});

test("approving the last day moves focus into one confirmation, and one Back closes it", async ({
    page,
}) => {
    await open(page, "?confirm");
    await addSunday(page);
    const setupEntry = await historyEntry(page);
    await createGame(page).click();
    const use = page.getByRole("button", { name: "Use these stops" });
    await use.click();
    await expect(dayReview(page)).toContainText("Day 2 of 2");
    const reviewEntry = await historyEntry(page);
    await use.click();
    await expectFocusStays(
        confirmation(page).getByRole("button", { name: "Cancel" }),
        reviewEntry,
    );
    await page.goBack();
    await expect(confirmation(page)).toHaveCount(0);
    await expectFocusStays(createGame(page), setupEntry);
    await page.goBack();
    await expect(page).toHaveURL("about:blank");
});

const FAST_COLFAX = { lat: 39.74, lng: -104.93 };
const SLOW_ARAPAHOE = { lat: 39.59505, lng: -104.9332 };
const NO_STOPS_AT_ARSENAL = { lat: 39.83, lng: -104.85 };
const FLATIRON = "US 36 & Flatiron Station Gate B";
const OUTSIDE_AT_FLATIRON = { lat: 39.934, lng: -105.1285 };

const heatCanvas = (page: Page) =>
    page.locator(".leaflet-live-heat-pane canvas");

async function serviceSpot(page: Page, { lat, lng }: Place) {
    const { x, y } = mercator([lng, lat]);
    return page
        .locator(".game-map__leaflet:has(.leaflet-live-heat-pane canvas)")
        .locator("img.leaflet-tile-loaded")
        .last()
        .evaluate(
            (tile: HTMLImageElement, [x, y]) => {
                const [z, column, row] = tile.src.match(/\d+/g)!.map(Number);
                const at = tile.getBoundingClientRect();
                return {
                    x: at.x + ((x + 0.5) * 2 ** z - column) * at.width,
                    y: at.y + ((y + 0.5) * 2 ** z - row) * at.height,
                };
            },
            [x, y],
        );
}

async function shadeAt(page: Page, place: Place) {
    const spot = await serviceSpot(page, place);
    return heatCanvas(page).evaluate((element, { x, y }) => {
        const canvas = element as HTMLCanvasElement;
        const box = canvas.getBoundingClientRect();
        const [r, g, b, a] = canvas
            .getContext("2d")!
            .getImageData(
                Math.round(((x - box.x) * canvas.width) / box.width),
                Math.round(((y - box.y) * canvas.height) / box.height),
                1,
                1,
            ).data;
        if (a < 5) return "clear";
        if (g > r + 60) return "green";
        if (r > g + 60) return "red";
        return Math.max(r, g, b) - Math.min(r, g, b) < 40 ? "gray" : "between";
    }, spot);
}

async function tapHeatmap(page: Page, touch: boolean, place: Place) {
    // Chromium reads two taps within about 300 ms as one double tap.
    await page.waitForTimeout(400);
    const { x, y } = await serviceSpot(page, place);
    await tap(page, touch, x, y);
}

async function openHeatmap(page: Page) {
    await page.getByRole("button", { name: "Check service" }).click();
    const panel = servicePanel(page);
    await panel.getByRole("tab", { name: "Heatmap" }).click();
    return panel.getByRole("tabpanel", { name: "Heatmap" });
}

test("shades the ground green to red by scheduled pickups, only inside the border", async ({
    page,
}) => {
    const outside = await open(page);
    const heat = await openHeatmap(page);
    const panel = servicePanel(page);
    await expect(
        heat.getByRole("heading", { name: /^6,\d{3} stops by best line$/ }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(panel.locator(".heat-key")).toContainText("Pickups an hour");
    await expect.poll(() => shadeAt(page, FAST_COLFAX)).toBe("green");
    expect(await shadeAt(page, SLOW_ARAPAHOE)).toBe("red");
    expect(await shadeAt(page, NO_STOPS_AT_ARSENAL)).toBe("clear");
    await shot(page, "heatmap");

    for (let i = 0; i < 4; i++)
        await panel.getByRole("button", { name: "Zoom in" }).click();
    await heat.getByLabel("Search all stops").fill(FLATIRON);
    const flatiron = heat.getByRole("button", { name: FLATIRON });
    await flatiron.click();
    await expect(flatiron).toHaveAttribute("aria-pressed", "true");
    const gate = catalog.stops.find(({ name }) => name === FLATIRON)!;
    await expect.poll(() => shadeAt(page, gate)).toBe("green");
    expect(await shadeAt(page, OUTSIDE_AT_FLATIRON)).toBe("clear");
    await shot(page, "heatmap-border");

    const heatSize = () =>
        heatCanvas(page).evaluate((canvas: HTMLCanvasElement) => [
            canvas.width,
            canvas.height,
        ]);
    const previousSize = await heatSize();
    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width: height, height: width });
    await expect.poll(heatSize).not.toEqual(previousSize);
    await expect.poll(() => shadeAt(page, gate)).toBe("green");
    expect(await shadeAt(page, OUTSIDE_AT_FLATIRON)).toBe("clear");

    await panel.getByRole("tab", { name: "Lines" }).click();
    await expect(heatCanvas(page)).toHaveCount(0);
    await expect(lineRow(page, "W")).toBeVisible();
    expect(outside).toEqual([]);
});

test("finds a stop's pickups by name or on the heatmap, and Back leaves it", async ({
    page,
    hasTouch,
}) => {
    await open(page);
    const check = page.getByRole("button", { name: "Check service" });
    const setupEntry = await historyEntry(page);
    await check.click();
    const panel = servicePanel(page);
    const tab = (name: string) => panel.getByRole("tab", { name });
    await expect(tab("Lines")).toHaveAttribute("aria-selected", "true");
    await tab("Lines").focus();
    for (const [key, name] of [
        ["ArrowRight", "Heatmap"],
        ["ArrowRight", "Reach"],
        ["ArrowRight", "Lines"],
        ["ArrowLeft", "Reach"],
        ["ArrowLeft", "Heatmap"],
    ]) {
        await page.keyboard.press(key);
        await expect(tab(name)).toBeFocused();
        await expect(tab(name)).toHaveAttribute("aria-selected", "true");
        await expect(panel.getByRole("tabpanel")).toHaveCount(1);
    }

    const heat = panel.getByRole("tabpanel", { name: "Heatmap" });
    const rows = heat.locator(".service-row");
    await heat.getByText(/^2 to 4 an hour/).click({ timeout: 20_000 });
    await expect(rows).toHaveCount(50);
    await heat.getByRole("button", { name: "Show 50 more" }).click();
    await expect(rows).toHaveCount(100);

    const search = heat.getByLabel("Search all stops");
    await search.fill("union station");
    await expect(
        heat.getByRole("button", {
            name: /^Union Station .*FreeRide · 140 pickups/,
        }),
    ).toBeVisible();
    await expect(
        heat.getByRole("button", { name: /^Union Station Loop .*No pickups$/ }),
    ).toBeVisible();
    await search.fill("no such stop");
    await expect(heat.getByRole("status")).toHaveText(
        "No stop matches that name.",
    );
    await search.press("Escape");
    await expect(search).toHaveValue("");

    for (let i = 0; i < 4; i++)
        await panel.getByRole("button", { name: "Zoom in" }).click();
    await search.fill("lakewood-wads");
    const row = heat.getByRole("button", {
        name: /^Lakewood-Wadsworth Station/,
    });
    await expect(row).toContainText("W Line · 28 pickups");
    await expect(row).toContainText("4 an hour");
    await row.click();
    const found = panel.locator(".service-located");
    const detail =
        "Lakewood-Wadsworth Station. W Line, 28 pickups one way, 4 an hour.";
    await expect(found).toHaveText(detail);
    await expect(panel.locator(".map-label").last()).toHaveText("4 an hour");
    await shot(page, "heatmap-stop");
    await tapHeatmap(page, hasTouch, { lat: 39.7442, lng: -105.0735 });
    await expect(row).toHaveAttribute("aria-pressed", "false");
    await tapHeatmap(page, hasTouch, W.lakewood);
    await expect(row).toHaveAttribute("aria-pressed", "true");
    await expect(found).toHaveText(detail);

    await page.goBack();
    await expect(panel).toHaveCount(0);
    await expectFocusStays(check, setupEntry);
});

test("the heatmap can be tried again, and says when no stop has a pickup", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    await page.getByLabel("Start time").fill("02:00");
    await page.getByLabel("End time").fill("03:00");
    const data = (url: URL) =>
        url.hostname === "127.0.0.1" && !url.pathname.endsWith(".js");
    await page.route(data, (route) => route.abort());
    const heat = await openHeatmap(page);
    await expect(heat.getByRole("alert")).toContainText(
        "Couldn’t check these stops.",
    );
    await expect(heatCanvas(page)).toHaveCount(0);
    await page.unroute(data);
    await heat.getByRole("button", { name: "Try again" }).click();
    await expect(heat).toContainText(
        "No stop inside the border has a pickup from 2 AM to 3 AM. Try other hours.",
        { timeout: 20_000 },
    );
    await expect(heat.locator("details.service-group")).toHaveText(
        /^No pickups[\d,]+$/,
    );
    await expect.poll(() => shadeAt(page, W.union)).toBe("gray");
    await shot(page, "heatmap-no-pickups");
});

async function drawSmall(page: Page) {
    await open(page);
    await page.getByRole("radio", { name: "Small" }).check();
    const before = await page.locator(".summary__count").innerText();
    await page.getByRole("tab", { name: "Border" }).click();
    await page.getByRole("button", { name: "Draw border" }).click();
    await expect(
        page.getByRole("radio", { name: "Major roads" }),
    ).toBeChecked();
    await expect(page.getByRole("radio", { name: "Freehand" })).toBeChecked();
    return before;
}

const drawingTool = (page: Page, name: string) =>
    page.locator(".border-tools__modes").getByText(name, { exact: true });

test("sketches a loop, adjusts it, checks service, and keeps the fitted game when another drawing is canceled", async ({
    page,
}) => {
    await drawSmall(page);
    await expect(page.locator(".border-bar__hint")).toContainText(
        "Draw a loop",
    );
    await page.getByRole("button", { name: "Heatmap" }).click();
    await expect(page.locator(".border-heat")).toContainText("10 AM to 5 PM", {
        timeout: 20_000,
    });
    const key = page.locator(".border-heat summary");
    await expect(key).toContainText("Best line");
    await key.click();
    await expect(page.locator(".border-heat")).toContainText("one direction");
    await expect(page.locator(".border-heat .service-key")).toBeVisible();
    await key.click();
    await expect(heatCanvas(page)).toBeVisible();
    await shot(page, "sketch-network");
    const { x, y } = await center(page.locator(".game-map__leaflet"));
    await page.mouse.move(x - 85, y - 70);
    await page.mouse.down();
    for (const [dx, dy] of [
        [65, -70],
        [65, 65],
        [-10, 65],
        [-10, 25],
        [-85, 25],
    ]) {
        await page.mouse.move(x + dx, y + dy, { steps: 10 });
    }
    await expect(page.locator(".stroke-readout")).toContainText(
        /About \d.*sq mi/,
    );
    await shot(page, "sketch-line");
    await page.mouse.move(x - 85, y - 70, { steps: 10 });
    await page.mouse.up();
    const handles = page.locator(".border-corner");
    await expect(
        page.getByRole("heading", { name: "Edit border" }),
    ).toBeVisible();
    await expect(heatCanvas(page)).toBeVisible();
    await page.getByRole("radio", { name: "Manual" }).check();
    await expect(page.locator(".border-bar__hint")).toContainText(
        "Drawn by hand",
    );
    const count = await handles.count();
    expect(count).toBeGreaterThanOrEqual(6);
    expect(count).toBeLessThan(12);
    await handles.first().click();
    await page.getByRole("button", { name: "Remove point" }).click();
    await expect(handles).toHaveCount(count - 1);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(handles).toHaveCount(count);
    await page.getByRole("radio", { name: "Major roads" }).check();
    await page.getByRole("button", { name: "Fit to 100 sq mi" }).click();
    await expect(page.locator(".border-bar__stats")).toHaveText(
        /stops · (9[8-9](\.\d)?|100) sq mi/,
    );
    const fittedCount = await handles.count();
    await expect(page.locator(".border-bar__hint")).toContainText(
        `of ${fittedCount} points snapped to roads`,
    );
    await shot(page, "sketch-fit");
    const fitted = await page.locator(".border-bar__stats").innerText();
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(heatCanvas(page)).toHaveCount(0);
    await expect(page.locator(".summary__count")).toHaveText(fitted);
    const service = page.getByRole("button", { name: "Check service" });
    await expect(service).toBeInViewport({ ratio: 1 });
    await service.click();
    const panel = servicePanel(page);
    await expect(panel.getByRole("tab", { name: "Heatmap" })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(
        panel.getByRole("heading", { name: /stops by best line/ }),
    ).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press("Escape");
    await expect(
        page.getByRole("button", { name: "Check service" }),
    ).toBeFocused();
    await page.getByRole("button", { name: "Draw border" }).click();
    await drawingTool(page, "Radius").click();
    await page.getByRole("button", { name: "Use center" }).click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator(".summary__count")).toHaveText(fitted);
    await page.getByRole("button", { name: "Create game" }).click();
    const [setup] = await created(page);
    expect(ringAreaSqMi(setup.boundary)).toBeLessThanOrEqual(100);
    expect(ringAreaSqMi(setup.boundary)).toBeGreaterThanOrEqual(98);
    expect(createBoard(catalog, setup).ok).toBe(true);
});

test("a radius tap fills the Small guide and leaves one undoable, editable shape", async ({
    page,
    hasTouch,
}) => {
    const before = await drawSmall(page);
    await drawingTool(page, "Radius").click();
    const hint = page.locator(".border-bar__hint");
    await expect(hint).toContainText("Drag from the center");
    const { x, y } = await center(page.locator(".game-map__leaflet"));
    await tap(page, hasTouch, x, y);
    const handles = page.locator(".border-corner");
    await expect(handles).toHaveCount(16);
    await expect(hint).toContainText(/\d+ of 16 points snapped to roads/);
    const snapped = await page.locator(".border-bar__stats").innerText();
    await page.getByRole("radio", { name: "Manual" }).check();
    await expect(hint).toContainText("Drawn by hand");
    await expect(page.locator(".border-bar__stats")).toContainText(
        "99.9 sq mi",
    );
    await page.getByRole("radio", { name: "Major roads" }).check();
    await expect(page.locator(".border-bar__stats")).toHaveText(snapped);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(handles).toHaveCount(0);
    await expect(page.getByRole("radio", { name: "Radius" })).toBeChecked();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 46, y + 50, { steps: 6 });
    await expect(page.locator(".stroke-readout")).toContainText("mi radius");
    await page.mouse.up();
    await expect(handles).toHaveCount(16);
    await page.getByRole("button", { name: "Redraw" }).click();
    await expect(handles).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(handles).toHaveCount(16);
    await page.keyboard.press("Escape");
    await expect(page.locator(".summary__count")).toHaveText(before);
});

test("an interrupted drag never commits a border or adds a stray point", async ({
    page,
}) => {
    await drawSmall(page);
    await page.getByRole("radio", { name: "Manual" }).check();
    const { x, y } = await center(page.locator(".game-map__leaflet"));
    const handles = page.locator(".border-corner");
    const readout = page.locator(".stroke-readout");
    await page.mouse.move(x - 60, y - 50);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 50, { steps: 10 });
    await expect(readout).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.mouse.up();
    await expect(readout).toBeHidden();
    await expect(handles).toHaveCount(0);
    await page.mouse.down();
    for (const [dx, dy] of [
        [60, -50],
        [-60, 50],
        [-60, -50],
        [60, 50],
    ]) {
        await page.mouse.move(x + dx, y + dy, { steps: 8 });
    }
    await page.mouse.up();
    await expect(page.locator(".border-bar__hint")).toContainText(
        "crosses itself",
    );
    await expect(handles).toHaveCount(0);
    await drawingTool(page, "Pan").click();
    const first = await streetView(page);
    await drag(page, { x, y }, { x: x + 55, y: y + 35 });
    await expect(handles).toHaveCount(0);
    expect(await streetView(page)).not.toEqual(first);
});

test("one finger draws, a second finger cancels, and a completed touch stroke can be undone", async ({
    page,
    browserName,
    hasTouch,
}) => {
    test.skip(
        !hasTouch || browserName !== "chromium",
        "Multi-touch input uses Chromium’s protocol",
    );
    await drawSmall(page);
    await page.getByRole("radio", { name: "Manual" }).check();
    const { x, y } = await center(page.locator(".game-map__leaflet"));
    const session = await page.context().newCDPSession(page);
    const touch = (
        type: "touchStart" | "touchMove" | "touchEnd",
        ...points: number[][]
    ) =>
        session.send("Input.dispatchTouchEvent", {
            type,
            touchPoints: points.map(([dx, dy], id) => ({
                x: x + dx,
                y: y + dy,
                id,
            })),
        });
    const handles = page.locator(".border-corner");
    await touch("touchStart", [-65, -50]);
    await touch("touchMove", [40, -50]);
    await expect(page.locator(".stroke-readout")).toBeVisible();
    await touch("touchStart", [40, -50], [-35, 20]);
    await touch("touchMove", [45, -55], [-40, 25]);
    await touch("touchEnd");
    await expect(page.locator(".stroke-readout")).toBeHidden();
    await expect(handles).toHaveCount(0);
    await touch("touchStart", [-65, -50]);
    for (const at of [
        [60, -50],
        [60, 55],
        [-65, 55],
        [-65, -50],
    ])
        await touch("touchMove", at);
    await touch("touchEnd");
    await expect(handles).toHaveCount(4);
    await page.getByRole("button", { name: "Undo" }).tap();
    await expect(handles).toHaveCount(0);
    await expect(page.getByRole("radio", { name: "Freehand" })).toBeChecked();
});

test("a slow road download snaps the untouched outline but never overwrites a player's edit", async ({
    page,
}) => {
    const file = "**/live/denver-roads.json";
    const { promise, resolve } = Promise.withResolvers<void>();
    await page.route(file, async (route) => {
        await promise;
        await route.continue();
    });
    await drawSmall(page);
    await drawingTool(page, "Radius").click();
    await page.getByRole("button", { name: "Use center" }).click();
    const finish = page.getByRole("button", { name: "Finish" });
    const hint = page.locator(".border-bar__hint");
    await expect(finish).toBeDisabled();
    await expect(hint).toContainText(
        "Loading major roads to snap your outline",
    );
    await page.getByRole("radio", { name: "Manual" }).check();
    await expect(finish).toBeEnabled();
    await expect(hint).toContainText("Drawn by hand");
    await page.getByRole("radio", { name: "Major roads" }).check();
    await expect(finish).toBeDisabled();
    await page.locator(".border-corner").first().click();
    await page.getByRole("button", { name: "Remove point" }).click();
    await expect(page.locator(".border-bar__stats")).toContainText(
        "98.9 sq mi",
    );
    const edited = await page.locator(".border-bar__stats").innerText();
    const loaded = page.waitForResponse(file);
    resolve();
    await (await loaded).finished();
    await expect(hint).toContainText("Drag a point");
    await expect(page.locator(".border-corner")).toHaveCount(15);
    await expect(page.locator(".border-bar__stats")).toHaveText(edited);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(hint).toContainText(/\d+ of 16 points snapped to roads/);
    await expect(finish).toBeEnabled();
});

test("the drawing heatmap recovers after a failed timetable and shows streets outside the saved border", async ({
    page,
}) => {
    const timetable = "**/live/times/platforms.json";
    await page.route(timetable, (r) => r.abort());
    await open(page);
    await page.getByRole("tab", { name: "Border" }).click();
    await page.getByRole("button", { name: "Draw border" }).click();
    const toggle = page.getByRole("button", { name: "Heatmap" });
    await toggle.click();
    await expect(page.locator(".border-heat")).toContainText(
        "Couldn’t load service",
    );
    await page.unroute(timetable);
    await page
        .locator(".border-heat")
        .getByRole("button", { name: "Try again" })
        .click();
    await expect(heatCanvas(page)).toBeVisible({ timeout: 20_000 });
    await expect
        .poll(() => shadeAt(page, OUTSIDE_AT_FLATIRON))
        .not.toBe("clear");
    await toggle.click();
    await expect(heatCanvas(page)).toHaveCount(0);
    await expect(page.getByRole("radio", { name: "Freehand" })).toBeChecked();
});

test("a Medium radius keeps the 1,000 square mile guide and can be refitted", async ({
    page,
}) => {
    await open(page);
    await page.getByRole("tab", { name: "Border" }).click();
    await page.getByRole("button", { name: "Draw border" }).click();
    await drawingTool(page, "Radius").click();
    await page.getByRole("radio", { name: "Manual" }).check();
    await page.getByRole("button", { name: "Use center" }).click();
    const stats = page.locator(".border-bar__stats");
    await expect(stats).toContainText("999 sq mi");
    await page.getByRole("button", { name: "Fit to 1,000 sq mi" }).click();
    await expect(stats).toContainText("1,000 sq mi");
    await page.getByRole("button", { name: "Finish" }).click();
    await page.getByRole("button", { name: "Create game" }).click();
    const [setup] = await created(page);
    expect(ringAreaSqMi(setup.boundary)).toBeLessThanOrEqual(1000);
    expect(ringAreaSqMi(setup.boundary)).toBeGreaterThan(999.9);
    expect(createBoard(catalog, setup).ok).toBe(true);
});
