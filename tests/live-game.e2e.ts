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
