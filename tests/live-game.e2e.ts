import { randomBytes } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";

import type { CreateRequest } from "@/live/api";
import type { Board } from "@/live/board";

const TILE = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48/4TAAWYAs6Ajxp/AAAAAElFTkSuQmCC",
    "base64",
);

function stubTiles(page: Page) {
    return page.route("https://tile.openstreetmap.org/**", (route) =>
        route.fulfill({ contentType: "image/png", body: TILE }),
    );
}

async function prepareGame(page: Page) {
    await stubTiles(page);
    await page.goto("/");
    await page.getByLabel("Game date").fill("2026-12-26");
    await page.getByRole("radio", { name: "Small" }).check();
    await page.getByLabel("Hiding time").fill("1");
}

const create = (page: Page) =>
    page.getByRole("main").getByRole("button", { name: "Create game" });

async function waitForBoard(page: Page) {
    const response = await page.waitForResponse("**/api/games/*/board");
    expect(response.headers()["cache-control"]).toContain("no-store");
    return (await response.json()) as Board;
}

test("setup loads the stop catalog while EasyPrivacy blocks every address containing /rtd.js", async ({
    page,
}) => {
    await page.route(
        (url) => url.href.includes("/rtd.js"),
        (route) => route.abort("blockedbyclient"),
    );
    await stubTiles(page);
    await page.goto("/");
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
    await stubTiles(page);
    await page.goto("/");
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
    const first = waitForBoard(page);
    await page.getByRole("button", { name: "Open Team A anyway" }).click();
    const board = await first;
    expect(board.setup.size).toBe("medium");
    expect(board.setup.date).toBe("2027-01-04");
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
        const second = waitForBoard(phone);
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
    await stubTiles(page);
    await page.goto("/");
    await page.getByLabel("Game date").fill("2026-12-26");
    await button(page, "Suggest stops").click();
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
    const first = waitForBoard(page);
    await button(page, "Open Team A anyway").click();
    const board = await first;
    expect(board.stops).toHaveLength(500);
    expect(board.stops.some((stop) => stop.mode === "bus")).toBe(true);
    expect(board.stops.some((stop) => stop.mode === "rail")).toBe(true);
    const second = await browser.newPage({ baseURL });
    try {
        await stubTiles(second);
        const other = waitForBoard(second);
        await second.goto(`/#join=${gameId}.${tokens.b}`);
        expect((await other).stops.map((s) => s.id)).toEqual(
            board.stops.map((s) => s.id),
        );
    } finally {
        await second.close();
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
    await button(hider, "Find a stop").click();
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
