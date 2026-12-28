import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import {
    type BrowserContext,
    expect,
    type Locator,
    type Page,
    test,
} from "@playwright/test";

import type { CreateRequest, Snapshot } from "@/live/api";
import { type Board, ringAreaSqMi, starterSetup } from "@/live/board";
import { type DirectoryPage, type Listing, listingId } from "@/live/directory";
import { inviteLink, newCreateRequest } from "@/live/session/invite";
import { parseCatalog } from "@/live/transit";

const TILE = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48/4TAAWYAs6Ajxp/AAAAAElFTkSuQmCC",
    "base64",
);

function stubTiles(page: Page | BrowserContext) {
    return page.route("https://tile.openstreetmap.org/**", (route) =>
        route.fulfill({ contentType: "image/png", body: TILE }),
    );
}

async function openSetup(page: Page) {
    await stubTiles(page);
    await page.goto("/");
    await page
        .getByRole("banner")
        .getByRole("button", { name: "Create game" })
        .click();
}

const GAME_NAME = "Capitol Hill test";

async function prepareGame(page: Page, name = GAME_NAME, date = "2026-12-26") {
    await openSetup(page);
    await page.getByLabel("Public game name").fill(name);
    await page.getByLabel("Game date").fill(date);
    await page.getByRole("radio", { name: "Small" }).check();
    await page.getByLabel("Hiding time").fill("1");
}

const create = (page: Page) =>
    page.getByRole("main").getByRole("button", { name: "Create game" });

async function waitForBoard(page: Page, date: string) {
    const response = await page.waitForResponse(
        `**/api/games/*/board?key=*-${date}`,
    );
    expect(response.headers()["cache-control"]).toContain("no-store");
    const board = (await response.json()) as Board;
    expect(board.setup.date).toBe(date);
    return board;
}

test("setup loads the stop catalog while EasyPrivacy blocks every address containing /rtd.js", async ({
    page,
}) => {
    await page.route(
        (url) => url.href.includes("/rtd.js"),
        (route) => route.abort("blockedbyclient"),
    );
    await openSetup(page);
    await expect(create(page)).toBeVisible();
    await page.getByLabel("Game date").fill("2026-12-26");
    await page.getByRole("radio", { name: "Small" }).check();
    await create(page).click();
    await expect(page.getByRole("alertdialog")).toContainText("31 stops");
});

test("a second phone without storage can paste its link and see the same custom service day", async ({
    page,
    browser,
    baseURL,
}) => {
    await openSetup(page);
    await page.getByLabel("Game date").fill("2027-01-04");
    await page.getByRole("tab", { name: /Routes/ }).click();
    await page.getByRole("button", { name: /All bus/ }).click();
    await page.getByRole("tab", { name: /Stops/ }).click();
    await page
        .getByLabel("Search stops inside the border")
        .fill("Union Station");
    await page
        .locator(".stop-row")
        .getByRole("button", { name: /^Exclude/ })
        .first()
        .click();
    await expect(page.getByText("Excluded stops (1)")).toBeVisible();
    await create(page).click();
    await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Create game" })
        .click();
    const teamB = page.getByRole("region", { name: /Team B/ });
    await teamB.getByRole("button", { name: "Show link" }).click();
    const link = await teamB
        .getByLabel("Team B link", { exact: true })
        .inputValue();
    await page.getByRole("button", { name: "I'm on Team A" }).click();
    const first = waitForBoard(page, "2027-01-04");
    await page.getByRole("button", { name: "Open Team A anyway" }).click();
    const board = await first;
    expect(board.setup.size).toBe("medium");
    expect(board.stops.length).toBeGreaterThan(5000);
    expect(board.setup.excludedStopIds).toHaveLength(1);
    expect(
        board.stops.some(({ id }) => board.setup.excludedStopIds.includes(id)),
    ).toBe(false);
    expect(board.setup.routeIds).not.toContain("101D");
    expect(board.setup.routeIds).not.toContain("101T");

    const phone = await browser.newPage({ baseURL });
    try {
        await stubTiles(phone);
        await phone.addInitScript(() => {
            for (const key of ["localStorage", "sessionStorage"]) {
                Object.defineProperty(window, key, {
                    get() {
                        throw new DOMException("Disabled", "SecurityError");
                    },
                });
            }
        });
        await phone.goto("/");
        await phone.getByRole("button", { name: "Join game" }).click();
        const field = phone.getByLabel("Team link", { exact: true });
        await field.fill(
            link.replace(new URL(link).origin, "https://example.invalid"),
        );
        const join = phone.getByRole("button", { name: "Open game" });
        await join.click();
        await expect(phone.getByText(/different site/)).toBeVisible();
        await field.fill(link);
        const second = waitForBoard(phone, "2027-01-04");
        await join.click();
        expect(JSON.stringify(await second) === JSON.stringify(board)).toBe(
            true,
        );
        await expect(phone.locator(".live-stage")).toBeVisible();
        await expect(phone.getByText(/isn't saving the game/)).toBeVisible();
        expect(phone.url()).toBe(baseURL);
    } finally {
        await phone.close();
    }
});

test("the creator can recover a lost response and a bad invite without losing either team", async ({
    page,
    baseURL,
}) => {
    const requests: CreateRequest[] = [];
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
            value: {
                writeText: async () => {
                    throw new DOMException("Blocked", "NotAllowedError");
                },
            },
        });
    });
    await page.route("**/api/games", async (route) => {
        requests.push(route.request().postDataJSON());
        if (requests.length !== 1) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(201);
        await route.abort();
    });
    await prepareGame(page);
    const dialog = page.getByRole("alertdialog");
    await create(page).click();
    await expect(dialog).toContainText("31 stops");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(requests).toHaveLength(0);

    await create(page).click();
    await dialog.getByRole("button", { name: "Create game" }).click();
    await expect(
        dialog.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await page.reload();
    const finish = page.getByRole("button", { name: "Finish creating" });
    await expect(finish).toBeVisible();
    expect(requests).toHaveLength(1);
    await finish.click();
    const openTeam = page.getByRole("button", { name: "I'm on Team A" });
    await expect(openTeam).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[0]) === JSON.stringify(requests[1])).toBe(
        true,
    );
    const { tokens, gameId } = requests[0];
    expect(tokens.a !== tokens.b).toBe(true);

    const teamB = page.getByRole("region", { name: /Team B/ });
    await teamB.getByRole("button", { name: "Copy link" }).click();
    await expect(teamB).toContainText("didn't copy");
    await expect(teamB).not.toContainText("Copied.");
    const link = await teamB
        .getByLabel("Team B link", { exact: true })
        .inputValue();
    expect(link === `${baseURL}#join=${gameId}.${tokens.b}`).toBe(true);
    await openTeam.click();
    await page.getByRole("button", { name: "Open Team A anyway" }).click();
    const game = page.locator(".live-stage");
    await expect(game).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(
                ({ a, b }) =>
                    [localStorage, sessionStorage].every((store) => {
                        const saved = JSON.stringify(store);
                        return saved.includes(a) && !saved.includes(b);
                    }),
                tokens,
            ),
        )
        .toBe(true);

    const typo = randomBytes(32).toString("base64url");
    await page.goto(`/#join=${gameId}.${typo}`);
    await expect(
        page.getByRole("heading", { name: "This link isn't for this game" }),
    ).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
    await page.reload();
    await expect(game).toBeVisible();
});

const button = (phone: Page, name: string) =>
    phone.getByRole("button", { name, exact: true });

function tab(phone: Page, name: "Plan" | "Play" | "History" | "Game") {
    return phone.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
}

async function confirm(phone: Page, name: string) {
    const dialog = phone.getByRole("alertdialog");
    await expect(dialog).toHaveCount(1);
    await dialog.getByRole("button", { name, exact: true }).click();
    await expect(dialog).toHaveCount(0);
}

test("a blocked search can retry and both teams get the suggested stops", async ({
    page,
    browser,
    baseURL,
}) => {
    await openSetup(page);
    await page.getByLabel("Game date").fill("2026-12-26");
    await button(page, "Suggest stops").click();
    await page.getByRole("radio", { name: "Different starts" }).check();
    await page.evaluate(() => {
        window.Worker = new Proxy(window.Worker, {
            construct(Worker) {
                window.Worker = Worker;
                throw new DOMException("Blocked by browser", "SecurityError");
            },
        });
    });
    await button(page, "Find stops").click();
    await expect(page.getByRole("alert")).toContainText("RTD schedule");
    await button(page, "Try again").click();
    await expect(page.locator(".summary__count")).toContainText("500 stops");
    await button(page, "Join game").click();
    const join = page.getByRole("dialog");
    await join.getByRole("button", { name: "Cancel" }).press("Escape");
    await expect(join).toHaveCount(0);
    await expect(button(page, "Use these stops")).toBeVisible();
    await button(page, "Use these stops").click();
    await create(page).click();
    await expect(page.getByRole("alertdialog")).toContainText("500 stops");
    const request = page.waitForRequest("**/api/games");
    await confirm(page, "Create game");
    const { gameId, tokens } = (await request).postDataJSON() as CreateRequest;
    await button(page, "I'm on Team A").click();
    const first = waitForBoard(page, "2026-12-26");
    await button(page, "Open Team A anyway").click();
    const board = await first;
    expect(board.stops).toHaveLength(500);
    expect(board.stops.some((stop) => stop.mode === "bus")).toBe(true);
    expect(board.stops.some((stop) => stop.mode === "rail")).toBe(true);
    const second = await browser.newPage({ baseURL });
    try {
        await stubTiles(second);
        const other = waitForBoard(second, "2026-12-26");
        await second.goto(`/#join=${gameId}.${tokens.b}`);
        expect((await other).stops.map((s) => s.id)).toEqual(
            board.stops.map((s) => s.id),
        );
    } finally {
        await second.close();
    }
});

test("both teams get the planned border and a hider can claim a stop after a run", async ({
    page,
    browser,
    baseURL,
}) => {
    const date = "2026-12-22";
    await openSetup(page);
    await page.getByLabel("Public game name").fill("One last run");
    await page.getByLabel("Game date").fill(date);
    await page.getByRole("radio", { name: "Small" }).check();
    await button(page, "Plan from start").click();
    await page.getByLabel("Search starting stops").fill("Union Station");
    await page
        .getByRole("list", { name: "Matching starts" })
        .getByRole("button", { name: /Rail/ })
        .first()
        .click();
    await page.getByLabel("Leaving at").fill("10:26");
    await button(page, "Preview border").click();
    await button(page, "Use border and stops").click();
    await create(page).click();
    const request = page.waitForRequest("**/api/games");
    await confirm(page, "Create game");
    const { gameId, tokens, setup, plan } = (
        await request
    ).postDataJSON() as CreateRequest;
    expect(setup.startStopId).toBe("33727");
    expect(plan?.days[0].startMinute).toBe(626);
    expect(plan?.suggestion).toMatchObject({ limit: 45, start: "fixed" });
    expect(ringAreaSqMi(setup.boundary)).toBeLessThanOrEqual(100);
    await button(page, "I'm on Team A").click();
    const ready = waitForBoard(page, date);
    await button(page, "Open Team A anyway").click();
    const board = await ready;
    const ids = board.stops.map(({ id }) => id);
    expect(ids).toHaveLength(45);
    expect(ids.slice().sort()).toEqual(plan?.days[0].stopIds?.slice().sort());
    expect(board.stops.map((stop) => stop.name)).toContain(
        "Westminster Station",
    );
    expect(board.stops.map((stop) => stop.name)).not.toContain(
        "Federal Blvd & W 70th Ave",
    );
    expect(board.setup.boundary).toEqual(setup.boundary);
    await button(page, "Start hiding").click();
    await confirm(page, "Start hiding");
    await page.getByLabel("Find your hiding stop").fill("Westminster Station");
    await page
        .getByRole("button", { name: /^Westminster Station/ })
        .first()
        .click();
    await button(page, "I'm here").click();
    await confirm(page, "I'm here");
    await expect(
        page.getByText("Your hiding stop", { exact: true }),
    ).toBeVisible();
    const guest = await browser.newPage({ baseURL });
    try {
        await stubTiles(guest);
        const other = waitForBoard(guest, date);
        await guest.goto(`/#join=${gameId}.${tokens.b}`);
        const shared = await other;
        expect(shared.setup.startStopId).toBe(setup.startStopId);
        expect(shared.setup.boundary).toEqual(setup.boundary);
        expect(shared.stops.map(({ id }) => id)).toEqual(ids);
        await expect(guest.getByRole("timer")).toContainText("Hiding ends in");
        await expect(guest.getByText("Your hiding stop")).toHaveCount(0);
    } finally {
        await guest.close();
    }
});

test("the other team gets the road border the host checked before starting", async ({
    page,
    browser,
    baseURL,
}) => {
    await prepareGame(page, "Drawn border");
    await page.getByRole("tab", { name: "Border" }).click();
    await button(page, "Draw border").click();
    await page.locator(".border-tools__modes").getByText("Radius").click();
    await button(page, "Use center").click();
    await expect(page.locator(".border-bar__hint")).toContainText(
        "points snapped",
    );
    await button(page, "Finish").click();
    await button(page, "Check service").click();
    await expect(
        page.getByRole("heading", { name: /stops by best line/ }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await create(page).click();
    const request = page.waitForRequest("**/api/games");
    await confirm(page, "Create game");
    const { gameId, tokens, setup } = (
        await request
    ).postDataJSON() as CreateRequest;
    const area = ringAreaSqMi(setup.boundary);
    expect(area).toBeGreaterThan(99);
    expect(area).toBeLessThanOrEqual(100);
    await button(page, "I'm on Team A").click();
    const host = waitForBoard(page, setup.date);
    await button(page, "Open Team A anyway").click();
    expect((await host).setup.boundary).toEqual(setup.boundary);
    await button(page, "Start hiding").click();
    await confirm(page, "Start hiding");
    const guest = await browser.newPage({ baseURL });
    try {
        await stubTiles(guest);
        const other = waitForBoard(guest, setup.date);
        await guest.goto(`/#join=${gameId}.${tokens.b}`);
        expect((await other).setup.boundary).toEqual(setup.boundary);
        await expect(guest.getByRole("timer")).toContainText("Hiding ends in");
    } finally {
        await guest.close();
    }
});

async function findsStart(phone: Page, name: string) {
    const star = phone.getByRole("img", { name: `Start: ${name}` });
    await tab(phone, "Game");
    const start = phone.getByRole("region", { name: "Start", exact: true });
    await expect(start).toContainText(name);
    await start.getByRole("button", { name: "Show on map start" }).click();
    await expect(star).toBeInViewport({ ratio: 1 });
    await button(phone, "Show the whole border").click();
    await expect(star).not.toBeInViewport();
    await tab(phone, "Play");
}

test("four independent players rehearse a timed round and swap on their original links", async ({
    page: hider,
    browser,
    baseURL,
}) => {
    await prepareGame(hider);
    const airport = "Denver Airport Station";
    await button(hider, "Set start").click();
    await hider.getByLabel("Search stops inside the border").fill(airport);
    await hider
        .locator(".stop-row__main", { hasText: `${airport}Rail` })
        .click();
    await button(hider, "Use as start").click();
    const started = hider.waitForRequest("**/api/games");
    await create(hider).click();
    await expect(hider.getByRole("alertdialog")).toContainText(
        `Start: ${airport}`,
    );
    await confirm(hider, "Create game");
    const { tokens, gameId } = (await started).postDataJSON() as CreateRequest;
    await button(hider, "I'm on Team A").click();
    await button(hider, "Open Team A anyway").click();

    const join = async (token: string) => {
        const phone = await browser.newPage({ baseURL });
        await stubTiles(phone);
        await phone.goto(`/#join=${gameId}.${token}`);
        await expect(phone.locator(".play-top")).toBeVisible();
        expect(new URL(phone.url()).hash).toBe("");
        return phone;
    };
    const [partner, seeker, other] = await Promise.all([
        join(tokens.a),
        join(tokens.b),
        join(tokens.b),
    ]);
    const phones = [hider, partner, seeker, other];
    const sent: string[] = [];
    for (const phone of phones)
        phone.on("request", (request) => {
            if (request.url().endsWith("/commands"))
                sent.push(request.postDataJSON().command.type);
        });
    try {
        await Promise.all(phones.map((phone) => findsStart(phone, airport)));
        await button(hider, "Start hiding").click();
        await confirm(hider, "Cancel");
        expect(sent).toEqual([]);
        await button(hider, "Start hiding").click();
        await confirm(hider, "Start hiding");
        await expect(partner.getByRole("timer")).toContainText(
            "Hiding ends in",
        );
        await partner.getByLabel("Find your hiding stop").fill("Union Station");
        await partner
            .getByRole("button", { name: /^Union Station/ })
            .first()
            .click();
        await button(partner, "I'm here").click();
        await confirm(partner, "I'm here");
        await expect(
            hider.getByText("Your hiding stop", { exact: true }),
        ).toBeVisible();
        await other.reload();
        await expect(other.getByRole("timer")).toContainText("Hiding ends in");
        await expect(other.getByText("Your hiding stop")).toHaveCount(0);

        await tab(seeker, "Plan");
        await seeker.getByRole("textbox", { name: "Distance" }).fill("2");
        await seeker.getByRole("button", { name: /^Inside/ }).click();
        await button(seeker, "Save trial").click();
        await expect(seeker.locator(".play-count strong")).toHaveText("9");
        await expect(other.locator(".play-count strong")).toHaveText("31");
        await tab(other, "Plan");
        await other.getByRole("textbox", { name: "Distance" }).fill("4");
        await other.getByRole("button", { name: /^Outside/ }).click();
        await expect(other.locator(".play-count strong")).toHaveText("13");
        await expect(button(seeker, "Send question")).toHaveAttribute(
            "aria-disabled",
            "true",
        );
        await expect(seeker.getByRole("timer")).toContainText("Seeking for", {
            timeout: 75000,
        });

        await button(seeker, "Send question").click();
        await button(other, "Send question").click();
        await expect(other.getByRole("alertdialog")).toBeVisible();
        expect(sent).toEqual(["start", "lock"]);
        await confirm(seeker, "Send question");
        await expect(other.getByRole("alertdialog")).toContainText(
            "nothing was sent",
        );
        await confirm(other, "Back");
        await expect(
            hider.getByText("New question 1 from Team B.", { exact: true }),
        ).toHaveCount(1);
        await expect(hider.getByText("Suggested: Inside.")).toBeVisible();
        await hider.getByRole("radio", { name: /^Outside/ }).check();
        await expect(
            partner.getByRole("radio", { name: /^Inside/ }),
        ).toBeChecked();
        await hider.getByLabel("Note (optional)").fill("On the platform");
        await hider
            .locator('input[type="file"]')
            .setInputFiles("tests/live-play-fixtures/iphone-15.jpg");
        await expect(
            hider.getByRole("img", { name: "The photo you will send" }),
        ).toBeVisible();
        await button(hider, "Send answer").click();
        await expect(hider.getByRole("alertdialog")).toContainText("Outside");
        await confirm(hider, "Cancel");
        expect(sent).toEqual(["start", "lock", "ask"]);
        await button(hider, "Send answer").click();
        await confirm(hider, "Send answer");
        await expect(seeker.locator(".play-notices")).toContainText(
            "Team A answered question 1: Outside.",
        );
        await expect(seeker.locator(".play-count strong")).toHaveText("24");
        await expect(seeker.locator(".play-tabpanel")).toContainText(
            "On the platform",
        );
        await button(seeker, "Show photo").click();
        const photo = seeker.getByRole("img", {
            name: "Photo from Team A for question 1",
        });
        await expect(photo).toBeVisible();
        await expect
            .poll(() =>
                photo.evaluate((img) => (img as HTMLImageElement).naturalWidth),
            )
            .toBeGreaterThan(100);
        await expect(partner.locator(".play-notices")).toContainText(
            "A teammate answered question 1",
        );
        await expect(button(partner, "Answer")).toHaveCount(0);

        await tab(other, "Play");
        await button(other, "Found").click();
        await confirm(other, "Found");
        await expect(partner.getByRole("timer")).toContainText("Found after");
        const time = await partner.locator(".play-top__time").innerText();
        await button(partner, "Swap roles").click();
        await confirm(partner, "Swap roles");
        for (const phone of phones)
            await expect(
                phone.getByText("Round 2", { exact: true }),
            ).toBeVisible();
        await seeker.reload();
        await expect(button(seeker, "Start hiding")).toBeVisible();
        await expect(
            hider.getByRole("heading", { name: "Team A · Seeking" }),
        ).toBeVisible();
        await Promise.all([hider, seeker].map((p) => findsStart(p, airport)));
        await tab(seeker, "History");
        await expect(seeker.locator(".play-round summary")).toContainText(
            `found after ${time}`,
        );
        expect(sent).toEqual([
            "start",
            "lock",
            "ask",
            "answer",
            "finish",
            "swap",
        ]);
    } finally {
        await Promise.all([partner.close(), seeker.close(), other.close()]);
    }
});

const catalog = parseCatalog(
    JSON.parse(
        readFileSync(
            new URL("../public-live/live/denver-transit.json", import.meta.url),
            "utf8",
        ),
    ),
);

async function createdGame(
    context: BrowserContext,
    baseURL: string | undefined,
    name: string,
    status: Listing["status"] = "waiting",
) {
    const request = newCreateRequest(
        starterSetup(catalog, "small", "2026-12-26"),
        crypto,
    );
    const response = await context.request.post("/api/games", {
        data: request,
    });
    expect(response.status()).toBe(201);
    const { gameId, tokens } = request;
    const link = (token: string) =>
        inviteLink(new URL(baseURL ?? "").origin, { gameId, token });
    const listing: Listing = {
        listingId: await listingId(gameId),
        name,
        status,
    };
    return { gameId, tokens, listing, a: link(tokens.a), b: link(tokens.b) };
}

async function publish(context: BrowserContext, listings: Listing[] | null) {
    const asked: string[] = [];
    await context.unroute("**/api/directory*");
    await context.route("**/api/directory*", (route) => {
        asked.push(route.request().url());
        return listings
            ? route.fulfill({ json: { games: listings, next: null } })
            : route.abort();
    });
    return asked;
}

const onPhone = (page: Page) =>
    page.getByRole("region", { name: "On this phone" });
const ongoing = (page: Page) =>
    page.getByRole("region", { name: "Ongoing games" });
const row = (list: Locator, name: string) =>
    list.getByRole("button", { name: new RegExp(`^${name}`) });
const playing = (page: Page, team: string) =>
    page.getByRole("heading", {
        name: new RegExp(`^${team}( ·)? (Hiding|Seeking)$`),
    });

async function backToGames(page: Page) {
    await page.getByRole("button", { name: /^Team/ }).first().click();
    await button(page, "Back to games").click();
    await expect(ongoing(page)).toBeVisible();
}

test("the public list shows a name and status, and only that game's link opens it", async ({
    page,
    context,
    baseURL,
}) => {
    await stubTiles(context);
    const first = await createdGame(context, baseURL, "Downtown test");
    const second = await createdGame(
        context,
        baseURL,
        "<b>West</b> side",
        "between",
    );
    const asked = await publish(context, [first.listing, second.listing]);
    const opened: string[] = [];
    page.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (pathname.startsWith("/api/games")) opened.push(pathname);
    });
    await page.goto("/");
    await expect(ongoing(page).getByRole("listitem")).toHaveText([
        /^Downtown test\s*Waiting\s*Join$/,
        /^<b>West<\/b> side\s*Between rounds\s*Join$/,
    ]);
    await expect(onPhone(page)).toHaveCount(0);

    await row(ongoing(page), "Downtown test").click();
    const dialog = page.getByRole("dialog", { name: "Join Downtown test" });
    const field = dialog.getByLabel("Team link", { exact: true });
    await field.fill(second.b);
    await button(page, "Open game").click();
    await expect(dialog.getByRole("alert")).toContainText("different game");
    await expect(dialog).toBeVisible();
    expect(opened).toEqual([]);

    await field.fill(first.b);
    await button(page, "Open game").click();
    await expect(playing(page, "Team B")).toBeVisible();
    expect(page.url()).toBe(baseURL);
    expect(opened.every((path) => path.includes(first.gameId))).toBe(true);

    await backToGames(page);
    await expect(onPhone(page).getByRole("listitem")).toHaveText([
        /^Downtown test\s*Team B · Waiting\s*Resume$/,
    ]);
    await expect(ongoing(page).getByRole("listitem")).toHaveCount(1);
    await row(onPhone(page), "Downtown test").click();
    await expect(playing(page, "Team B")).toBeVisible();
    expect(asked.length).toBeGreaterThan(1);
    expect(new Set(asked)).toEqual(new Set([`${baseURL}api/directory`]));
});

async function hostGame(host: BrowserContext, name: string, date: string) {
    const page = await host.newPage();
    await prepareGame(page, name, date);
    await create(page).click();
    const request = page.waitForRequest("**/api/games");
    await confirm(page, "Create game");
    const { gameId, tokens } = (await request).postDataJSON() as CreateRequest;
    await expect(handoff(page)).toBeVisible();
    const link = inviteLink(new URL(page.url()).origin, {
        gameId,
        token: tokens.b,
    });
    return { name, date, link };
}

test("two games on the real list each open with only their own link, on their own day", async ({
    page,
    browser,
    baseURL,
}) => {
    const tag = randomBytes(2).toString("hex");
    const host = await browser.newContext({ baseURL });
    const saturday = await hostGame(host, `Saturday ${tag}`, "2026-12-26");
    const monday = await hostGame(host, `Monday ${tag}`, "2027-01-04");
    await host.close();
    await expect
        .poll(async () => {
            const response = await page.request.get("/api/directory");
            const { games } = (await response.json()) as DirectoryPage;
            return games
                .filter(({ name }) => name.endsWith(tag))
                .map(({ name, status }) => `${name}: ${status}`)
                .sort();
        })
        .toEqual([`Monday ${tag}: waiting`, `Saturday ${tag}: waiting`]);

    await stubTiles(page);
    await page.goto("/");
    await expect(row(ongoing(page), monday.name)).toBeVisible();
    await expect(onPhone(page)).toHaveCount(0);
    for (const [game, other, day] of [
        [saturday, monday, "Sat, Dec 26"],
        [monday, saturday, "Mon, Jan 4"],
    ] as const) {
        await row(ongoing(page), `${game.name}\\s*Waiting`).click();
        const dialog = page.getByRole("dialog", { name: `Join ${game.name}` });
        const field = dialog.getByLabel("Team link", { exact: true });
        await field.fill(other.link);
        await button(page, "Open game").click();
        await expect(dialog.getByRole("alert")).toContainText("different game");

        await field.fill(game.link);
        const board = waitForBoard(page, game.date);
        await button(page, "Open game").click();
        await board;
        await expect(playing(page, "Team B")).toBeVisible();
        await expect(page.locator(".play-top")).toContainText(game.name);
        await expect(page.getByText(`Play day: ${day}`)).toBeVisible();

        await backToGames(page);
        await expect(
            row(onPhone(page), `${game.name}\\s*Team B · Waiting`),
        ).toBeVisible();
        await expect(row(ongoing(page), game.name)).toHaveCount(0);
    }
});

test("tabs keep their own games, and leaving one keeps the other", async ({
    page,
    context,
    baseURL,
}) => {
    await stubTiles(context);
    await publish(context, []);
    const first = await createdGame(context, baseURL, "First");
    const second = await createdGame(context, baseURL, "Second");
    await page.goto(first.a);
    await expect(playing(page, "Team A")).toBeVisible();
    const other = await context.newPage();
    await other.goto(second.b);
    await expect(playing(other, "Team B")).toBeVisible();
    await page.reload();
    await expect(playing(page, "Team A")).toBeVisible();
    await other.reload();
    await expect(playing(other, "Team B")).toBeVisible();

    const home = await context.newPage();
    await home.goto("/");
    await expect(ongoing(home)).toContainText("No other games");
    const saved = onPhone(home).getByRole("listitem");
    await expect(saved).toHaveText([
        /^Unlisted game\s*Team B\s*Resume$/,
        /^Unlisted game\s*Team A\s*Resume$/,
    ]);

    await page.getByRole("button", { name: /^Team/ }).first().click();
    await button(page, "Leave on this phone").click();
    await expect(onPhone(page).getByRole("listitem")).toHaveCount(1);
    await expect(saved).toHaveCount(1);
    await expect(saved).toContainText("Team B");
    await other.reload();
    await expect(playing(other, "Team B")).toBeVisible();
    await page.reload();
    await expect(ongoing(page)).toBeVisible();
});

function setAlerts(page: Page, gameId: string, on: boolean) {
    return page.evaluate(
        ([key, value]) => {
            const prefs = JSON.parse(localStorage.getItem(key) ?? "null");
            localStorage.setItem(
                key,
                JSON.stringify({ ...prefs, alerts: value === "on" }),
            );
            return prefs.deviceId as string;
        },
        [`denver-live:prefs:${gameId}:a`, on ? "on" : "off"],
    );
}

test("an alert opens its own game, and an unknown one opens the list", async ({
    page,
    context,
    baseURL,
}) => {
    await stubTiles(context);
    await publish(context, []);
    const first = await createdGame(context, baseURL, "First");
    const second = await createdGame(context, baseURL, "Second");
    await page.goto(first.a);
    await expect(playing(page, "Team A")).toBeVisible();
    const alerts = (on: boolean) => setAlerts(page, first.gameId, on);
    const deviceId = await alerts(true);

    const alert = await context.newPage();
    await alert.goto(second.b);
    await expect(playing(alert, "Team B")).toBeVisible();
    const tap = (id: string) =>
        alert.evaluate((hash) => {
            window.location.hash = hash;
        }, `#notice=${id}`);
    await tap(deviceId);
    await expect(playing(alert, "Team A")).toBeVisible();
    expect(new URL(alert.url()).hash).toBe("");
    await alert.reload();
    await expect(playing(alert, "Team A")).toBeVisible();

    for (const id of [crypto.randomUUID(), "", `${deviceId}.${deviceId}`]) {
        const stale = await context.newPage();
        await stale.goto(`/#notice=${id}`);
        await expect(onPhone(stale).getByRole("listitem")).toHaveCount(2);
        expect(new URL(stale.url()).hash).toBe("");
        await stale.close();
    }

    const fresh = await context.newPage();
    await fresh.goto(`/#notice=${deviceId}`);
    await expect(playing(fresh, "Team A")).toBeVisible();
    expect(new URL(fresh.url()).hash).toBe("");
    await alerts(false);
    await tap(deviceId);
    await expect(onPhone(alert).getByRole("listitem")).toHaveCount(2);
    await alert.reload();
    await expect(playing(alert, "Team A")).toBeVisible();
});

test("another game's link leaves an unconfirmed creation on the list", async ({
    page,
    context,
    baseURL,
}) => {
    await publish(context, []);
    const other = await createdGame(context, baseURL, "Other");
    await page.route("**/api/games", (route) => route.abort());
    await prepareGame(page);
    await create(page).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Create game" }).click();
    await expect(
        dialog.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await page.evaluate((link) => {
        window.location.hash = new URL(link).hash;
    }, other.b);
    await expect(playing(page, "Team B")).toBeVisible();
    await page.reload();
    await expect(playing(page, "Team B")).toBeVisible();

    await backToGames(page);
    await row(onPhone(page), `${GAME_NAME}\\s*Not finished`).click();
    const finish = page.getByRole("button", { name: "Finish creating" });
    await finish.click();
    await expect(
        dialog.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(finish).toBeEnabled();
    await page.unroute("**/api/games");
    await finish.click();
    const teams = page.getByRole("heading", { name: "Which team are you on?" });
    await expect(teams).toBeVisible();
    await page.reload();
    await expect(teams).toBeVisible();
    await button(page, "Back to games").click();
    await expect(onPhone(page).getByRole("listitem")).toHaveText([
        new RegExp(`^${GAME_NAME}\\s*Team links not sent\\s*Send links$`),
        /^Unlisted game\s*Team B\s*Resume$/,
    ]);
    await page.reload();
    await expect(ongoing(page)).toBeVisible();
});

async function loseAnswer(page: Page) {
    const requests: CreateRequest[] = [];
    await page.route("**/api/games", async (route) => {
        requests.push(route.request().postDataJSON());
        if (requests.length > 1) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(201);
        await route.abort();
    });
    await prepareGame(page);
    await create(page).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Create game" }).click();
    await expect(
        dialog.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    return requests;
}

const finishing = (page: Page) =>
    page.getByRole("heading", { name: "Finish creating your game" });
const handoff = (page: Page) =>
    page.getByRole("heading", { name: "Which team are you on?" });

const WAYS_OUT: Record<string, (page: Page) => Promise<unknown>> = {
    Cancel: (page) => button(page, "Cancel").click(),
    Escape: (page) => page.keyboard.press("Escape"),
    "the phone's Back": (page) => page.goBack(),
};

for (const [way, leave] of Object.entries(WAYS_OUT)) {
    test(`${way} after a lost response keeps both links to a listed game`, async ({
        page,
        context,
        baseURL,
    }) => {
        await publish(context, []);
        const requests = await loseAnswer(page);
        const { gameId, tokens, publicName } = requests[0];
        expect(publicName).toBe(GAME_NAME);
        await publish(context, [
            {
                listingId: await listingId(gameId),
                name: GAME_NAME,
                status: "waiting",
            },
        ]);
        await leave(page);
        await expect(finishing(page)).toBeVisible();
        await button(page, "Back to games").click();
        await page.reload();
        await expect(onPhone(page).getByRole("listitem")).toHaveText([
            new RegExp(`^${GAME_NAME}\\s*Not finished creating\\s*Finish$`),
        ]);
        await expect(ongoing(page)).toContainText("No other games");
        expect(requests).toHaveLength(1);

        await row(onPhone(page), GAME_NAME).click();
        await button(page, "Finish creating").click();
        await expect(handoff(page)).toBeVisible();
        expect(requests).toHaveLength(2);
        expect(
            JSON.stringify(requests[0]) === JSON.stringify(requests[1]),
        ).toBe(true);
        for (const team of ["A", "B"] as const) {
            const card = page.getByRole("region", {
                name: new RegExp(`Team ${team}`),
            });
            await card.getByRole("button", { name: "Show link" }).click();
            const link = await card
                .getByLabel(`Team ${team} link`, { exact: true })
                .inputValue();
            const token = team === "A" ? tokens.a : tokens.b;
            expect(link === `${baseURL}#join=${gameId}.${token}`).toBe(true);
        }
    });
}

test("canceling after another tab finished the game shows its links", async ({
    page,
    context,
}) => {
    await publish(context, []);
    await loseAnswer(page);
    const other = await context.newPage();
    await other.goto("/");
    await onPhone(other).getByRole("button").click();
    await button(other, "Finish creating").click();
    await expect(handoff(other)).toBeVisible();
    await button(page, "Cancel").click();
    await expect(handoff(page)).toBeVisible();
});

test("a refused creation goes back to setup with nothing to finish", async ({
    page,
    context,
}) => {
    await publish(context, []);
    await page.route("**/api/games", (route) =>
        route.fulfill({ status: 400, json: { error: "Pick another day." } }),
    );
    await prepareGame(page);
    await create(page).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Create game" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Pick another day.");
    await dialog.getByRole("button", { name: "Back" }).click();
    await expect(create(page)).toBeVisible();
    await page.reload();
    await expect(ongoing(page)).toBeVisible();
    await expect(onPhone(page)).toHaveCount(0);
});

test("starting over drops only this tab's unfinished game", async ({
    page,
    context,
}) => {
    await publish(context, []);
    const other = await context.newPage();
    for (const tab of [page, other]) await loseAnswer(tab);
    await button(page, "Cancel").click();
    await expect(finishing(page)).toBeVisible();
    await page.reload();
    await expect(finishing(page)).toBeVisible();
    const startOver = button(page, "Start over");
    await expect(startOver).toHaveAccessibleDescription(/both team links/);
    await startOver.click();
    await expect(create(page)).toBeVisible();
    await page.reload();
    await expect(onPhone(page).getByRole("listitem")).toHaveCount(1);
    await other.reload();
    await expect(finishing(other)).toBeVisible();
});

test("an earlier version's planned creation shows every agreed detail before it finishes", async ({
    page,
    context,
}) => {
    await publish(context, []);
    const template = starterSetup(catalog, "small", "2027-01-02");
    const request: CreateRequest = {
        ...newCreateRequest(
            { ...template, startStopId: "33727", hidingMinutes: 45 },
            crypto,
        ),
        publicName: "New Year test",
        plan: {
            days: [
                { date: "2027-01-02", startMinute: 540, endMinute: 1020 },
                { date: "2027-01-03", startMinute: 630, endMinute: 1440 },
            ],
        },
    };
    await page.addInitScript(
        (creation) => {
            if (sessionStorage.length === 0 && localStorage.length === 0)
                localStorage.setItem("denver-live:creation", creation);
        },
        JSON.stringify({ request, created: false }),
    );
    const sent = page.waitForRequest(
        (sending) => new URL(sending.url()).pathname === "/api/games",
    );
    await page.goto("/");
    await row(onPhone(page), "New Year test").click();
    const main = page.getByRole("main");
    for (const text of [
        "New Year test",
        "Anyone can see this name",
        /Sat, Jan 2 · 9 AM – 5 PM · \d+ stops/,
        /Sun, Jan 3 · 10:30 AM – midnight · \d+ stops/,
        "Denver time",
        "Start: Union Station",
        "45-minute hiding period",
    ])
        await expect(main).toContainText(text);
    await button(page, "Finish creating").click();
    expect((await sent).postDataJSON()).toEqual(request);
    await expect(main).toContainText("Anyone can see “New Year test”");
});

const LIFETIME_MS = 21 * 24 * 60 * 60 * 1000;
const inDenver = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Denver",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
});

async function viewFor(page: Page, gameId: string, token: string) {
    const response = await page.request.get(`/api/games/${gameId}`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status()).toBe(200);
    return ((await response.json()) as Snapshot).view;
}

test("the host learns what is fixed and when the game ends, and both teams get its stored time", async ({
    page,
    context,
    baseURL,
}) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.clock.setFixedTime(new Date("2026-12-22T05:30:00Z"));
    const name = `Late ${randomBytes(2).toString("hex")}`;
    const late = catalog.validTo;
    await prepareGame(page, name, late);
    await create(page).click();
    const dialog = page.getByRole("alertdialog");
    const about = (text: RegExp) =>
        expect(dialog).toHaveAccessibleDescription(text);
    await about(/Anyone can see this name .* until the game is removed\./);
    await about(
        /You can’t change the name later\. Joining takes a team link\./,
    );
    await about(
        /removed 21 days after you create it, about Mon, Jan 11, 10:30 PM Denver time\./,
    );
    await about(/The game will be removed before play starts on /);
    for (const name of ["Cancel", "Create game"]) {
        await expect(
            dialog.getByRole("button", { name, exact: true }),
        ).toBeInViewport({ ratio: 1, timeout: 3000 });
    }
    await expect(dialog.getByText(/removed before play starts/)).toBeInViewport(
        {
            ratio: 1,
        },
    );
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
        0,
    );
    const request = page.waitForRequest("**/api/games");
    const before = Date.now();
    await confirm(page, "Create game");
    await expect(handoff(page)).toBeVisible();
    const after = Date.now();
    const { gameId, tokens } = (await request).postDataJSON() as CreateRequest;

    const first = await viewFor(page, gameId, tokens.a);
    const { expiresAt = 0, plan, revision } = first;
    expect(expiresAt).toBeGreaterThanOrEqual(before + LIFETIME_MS);
    expect(expiresAt).toBeLessThanOrEqual(after + LIFETIME_MS);
    const saved = await page.request.post(`/api/games/${gameId}/commands`, {
        headers: { Authorization: `Bearer ${tokens.b}` },
        data: {
            command: {
                id: crypto.randomUUID(),
                expectedRevision: revision,
                type: "save-day",
                day: { date: "2026-12-26", startMinute: 600, endMinute: 1020 },
                expectedPlanVersion: plan?.version,
                feedVersion: catalog.feedVersion,
            },
        },
    });
    expect(saved.status()).toBe(200);
    expect(((await saved.json()) as Snapshot).view.expiresAt).toBe(expiresAt);

    await button(page, "I'm on Team A").click();
    await button(page, "Open Team A anyway").click();
    const other = await context.newPage();
    await stubTiles(other);
    await other.goto(
        inviteLink(new URL(baseURL ?? "").origin, { gameId, token: tokens.b }),
    );
    for (const phone of [page, other]) {
        await tab(phone, "Game");
        await expect(
            phone.getByRole("region", { name: "Play days" }),
        ).toContainText(
            `This game will be removed ${inDenver.format(expiresAt)} Denver time`,
        );
    }

    let listed: object | undefined;
    await expect
        .poll(async () => {
            const response = await page.request.get("/api/directory");
            const { games } = (await response.json()) as DirectoryPage;
            listed = games.find((game) => game.name === name);
            return listed;
        })
        .toBeDefined();
    expect(Object.keys(listed ?? {}).sort()).toEqual([
        "listingId",
        "name",
        "status",
    ]);
});

test("a room without planned days keeps its original view", async ({
    page,
    context,
    baseURL,
}) => {
    const { gameId, tokens } = await createdGame(context, baseURL, "Old room");
    for (const token of [tokens.a, tokens.b]) {
        const view = await viewFor(page, gameId, token);
        expect(view).not.toHaveProperty("plan");
        expect(view).not.toHaveProperty("expiresAt");
    }
});

test("a failed list still leaves create, join and saved games, then recovers", async ({
    page,
    context,
    baseURL,
}) => {
    await stubTiles(context);
    const game = await createdGame(context, baseURL, "Downtown test");
    await publish(context, null);
    await page.goto(game.a);
    await expect(playing(page, "Team A")).toBeVisible();
    await backToGames(page);
    await expect(ongoing(page)).toContainText("didn't load");
    const top = page.getByRole("banner");
    await expect(top.getByRole("button")).toHaveText([
        "Create game",
        "Join game",
    ]);
    await expect(row(onPhone(page), "Unlisted game")).toBeVisible();

    const other = { ...game.listing, listingId: "f".repeat(64), name: "Two" };
    await publish(context, [game.listing, other]);
    await button(page, "Try again").click();
    await expect(row(ongoing(page), "Two\\s*Waiting")).toBeVisible();
    await expect(row(onPhone(page), "Downtown test")).toBeVisible();

    await publish(context, [game.listing, { ...other, status: "playing" }]);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(row(ongoing(page), "Two\\s*Playing")).toBeVisible();
    await publish(context, null);
    await button(page, "Refresh").click();
    await expect(ongoing(page)).toContainText("may be out of date");
    await expect(row(ongoing(page), "Two\\s*Playing")).toBeVisible();
});

test("setup without a schedule still offers join and the way back", async ({
    page,
    context,
}) => {
    await publish(context, []);
    await page.route("**/denver-transit.json", (route) => route.abort());
    await openSetup(page);
    await button(page, "Join a game").click();
    await expect(
        page.getByRole("dialog", { name: "Join a game" }),
    ).toBeVisible();
    await button(page, "Cancel").click();
    await button(page, "Back to games").click();
    await expect(ongoing(page)).toBeVisible();
});

test("the phone's Back returns to the list", async ({
    page,
    context,
    baseURL,
}) => {
    await stubTiles(context);
    await publish(context, []);
    const game = await createdGame(context, baseURL, "Downtown test");
    await openSetup(page);
    await expect(create(page)).toBeVisible();
    await page.goBack();
    await expect(ongoing(page)).toBeVisible();

    await button(page, "Join game").click();
    await page.getByLabel("Team link", { exact: true }).fill(game.a);
    await button(page, "Open game").click();
    await expect(playing(page, "Team A")).toBeVisible();
    await page.getByRole("button", { name: /^Team/ }).first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(playing(page, "Team A")).toBeVisible();
    await page.goBack();
    await expect(ongoing(page)).toBeVisible();

    await row(onPhone(page), "Unlisted game").click();
    await expect(playing(page, "Team A")).toBeVisible();
    await page.evaluate((link) => {
        window.location.hash = new URL(link).hash;
    }, game.b);
    await expect(playing(page, "Team B")).toBeVisible();
    await page.getByRole("button", { name: /^Team/ }).first().click();
    await button(page, "Join a game").click();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(playing(page, "Team B")).toBeVisible();
    await page.goBack();
    await expect(onPhone(page)).toContainText("Team B");
});

for (const viewport of [
    { width: 320, height: 568 },
    { width: 568, height: 320 },
    { width: 1440, height: 900 },
])
    test(`the list fits ${viewport.width}x${viewport.height} with long names`, async ({
        page,
        context,
        baseURL,
    }) => {
        await stubTiles(context);
        await page.setViewportSize(viewport);
        const long = await createdGame(context, baseURL, "W".repeat(40));
        const statuses = ["waiting", "playing", "between"] as const;
        await publish(context, [
            long.listing,
            ...statuses.map((status, i) => ({
                listingId: String(i).repeat(64),
                name: `Colfax and Broadway evening ${i}`,
                status,
            })),
        ]);
        await page.goto(long.a);
        await expect(playing(page, "Team A")).toBeVisible();
        await backToGames(page);
        await expect(ongoing(page).getByRole("listitem")).toHaveCount(3);
        const sizes = await page.getByRole("button").evaluateAll((buttons) =>
            buttons.map((element) => {
                const { left, right, width, height } =
                    element.getBoundingClientRect();
                return { left, right, width, height };
            }),
        );
        for (const { left, right, width, height } of sizes) {
            expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
            expect(left).toBeGreaterThanOrEqual(0);
            expect(right).toBeLessThanOrEqual(viewport.width);
        }
        expect(
            await page.evaluate(() =>
                [...document.querySelectorAll("*")].every(
                    (element) =>
                        element.scrollWidth <= element.clientWidth ||
                        getComputedStyle(element).display === "inline" ||
                        element.classList.contains("sr-only") ||
                        element.closest("svg") !== null,
                ),
            ),
        ).toBe(true);
        await expect(page.getByRole("banner").getByRole("button")).toHaveCount(
            2,
        );
    });

async function reviewLastDay(page: Page) {
    await prepareGame(page);
    await button(page, "Add another day").click();
    await create(page).click();
    const review = page.getByRole("dialog", { name: "Review each day" });
    await expect(review).toContainText("Day 1 of 2");
    await button(page, "Use these stops").click();
    await expect(review).toContainText("Day 2 of 2");
    await expect(button(page, "Use these stops")).toBeEnabled();
}

function approveAndLeave(page: Page, approve: string, link?: string) {
    return page.evaluate(
        async ({ approve, hash }) => {
            const press = (name: string) =>
                [...document.querySelectorAll("button")]
                    .find((element) => element.textContent?.trim() === name)
                    ?.click();
            press(approve);
            await Promise.resolve();
            if (hash) {
                window.location.hash = hash;
                return;
            }
            press("Games");
            await new Promise((wentBack) =>
                window.addEventListener("popstate", wentBack, { once: true }),
            );
        },
        { approve, hash: link && new URL(link).hash },
    );
}

test("leaving setup while its last review closes never asks to create the game", async ({
    page,
    context,
}) => {
    await publish(context, []);
    await reviewLastDay(page);
    await approveAndLeave(page, "Use these stops");
    await expect(ongoing(page)).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL("about:blank");
});

test("leaving a game while a day's review closes never asks to save the day", async ({
    page,
    context,
}) => {
    await publish(context, []);
    await prepareGame(page);
    await create(page).click();
    await confirm(page, "Create game");
    await button(page, "I'm on Team A").click();
    await button(page, "Open Team A anyway").click();
    await expect(playing(page, "Team A")).toBeVisible();
    await tab(page, "Game");
    await button(page, "Add a day").click();
    await button(page, "Review stops").click();
    await expect(button(page, "Review change")).toBeEnabled();
    await approveAndLeave(page, "Review change");
    await expect(ongoing(page)).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL("about:blank");
});

for (const moment of ["is open", "closes"])
    test(`a team link opened while a review ${moment} opens that team, and Back lists games`, async ({
        page,
        context,
        baseURL,
    }) => {
        await publish(context, []);
        const game = await createdGame(context, baseURL, "Downtown test");
        await reviewLastDay(page);
        if (moment === "closes")
            await approveAndLeave(page, "Use these stops", game.b);
        else
            await page.evaluate((link) => {
                window.location.hash = new URL(link).hash;
            }, game.b);
        await expect(playing(page, "Team B")).toBeVisible();
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        await page.goBack();
        await expect(ongoing(page)).toBeVisible();
        await expect(page).toHaveURL("/");
    });

const HOLD = "holdHashChange";

function holdHashChanges(page: Page) {
    return page.addInitScript((hold) => {
        window.addEventListener("hashchange", (event) => {
            if (hold in document.body.dataset) event.stopImmediatePropagation();
        });
    }, HOLD);
}

/** The step back that Cancel starts lands between the link's two events. */
function cancelAsLinkArrives(page: Page, hash: string) {
    return page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Cancel" })
        .evaluate(
            async (cancel: HTMLElement, { hash, hold }) => {
                const go = history.go.bind(history);
                await new Promise<void>((landed) => {
                    history.go = (delta) => {
                        history.go = go;
                        go(delta);
                        window.location.hash = hash;
                        document.body.dataset[hold] = "";
                        window.addEventListener(
                            "popstate",
                            () => setTimeout(landed),
                            { once: true },
                        );
                    };
                    cancel.click();
                });
                delete document.body.dataset[hold];
                window.dispatchEvent(new HashChangeEvent("hashchange"));
            },
            { hash, hold: HOLD },
        );
}

for (const kind of ["a team link", "an alert"])
    test(`${kind} that arrives as a canceled confirmation closes opens its game, and Back lists games`, async ({
        page,
        context,
        baseURL,
    }) => {
        await stubTiles(context);
        await publish(context, []);
        const game = await createdGame(context, baseURL, "Downtown test");
        let { hash } = new URL(game.a);
        if (kind === "an alert") {
            const earlier = await context.newPage();
            await earlier.goto(game.a);
            await expect(playing(earlier, "Team A")).toBeVisible();
            hash = `#notice=${await setAlerts(earlier, game.gameId, true)}`;
            await earlier.close();
        }
        await holdHashChanges(page);
        await reviewLastDay(page);
        await button(page, "Use these stops").click();
        await cancelAsLinkArrives(page, hash);
        await expect(playing(page, "Team A")).toBeVisible();
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        await expect(page).toHaveURL("/");
        await page.goBack();
        await expect(ongoing(page)).toBeVisible();
        await expect(page).toHaveURL("/");
    });

test("Back waits with Cancel while a new game is being sent", async ({
    page,
    context,
}) => {
    await publish(context, []);
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route("**/api/games", async (route) => {
        await held;
        await route.continue();
    });
    await prepareGame(page);
    await create(page).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Create game" }).click();
    await expect(button(page, "Cancel")).toBeDisabled();
    for (let press = 0; press < 2; press++) {
        await page.goBack();
        await expect(dialog).toContainText("Sending");
    }
    answer();
    await expect(handoff(page)).toBeVisible();
    await page.goBack();
    await expect(ongoing(page)).toBeVisible();
});

test("joining from the list or the team panel adds one Back step, not two", async ({
    page,
    context,
    baseURL,
}) => {
    await publish(context, []);
    const game = await createdGame(context, baseURL, "Downtown test");
    await stubTiles(page);
    await page.goto("/");
    await button(page, "Join game").click();
    await page.getByLabel("Team link", { exact: true }).fill(game.a);
    await button(page, "Open game").click();
    await expect(playing(page, "Team A")).toBeVisible();
    await page.getByRole("button", { name: /^Team/ }).first().click();
    await button(page, "Join a game").click();
    await page.getByLabel("Team link", { exact: true }).fill(game.b);
    await button(page, "Open game").click();
    await expect(playing(page, "Team B")).toBeVisible();
    await page.goBack();
    await expect(ongoing(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL("about:blank");
});
