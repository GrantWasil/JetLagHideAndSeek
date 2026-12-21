import { randomBytes } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";

import type { CreateRequest } from "@/live/api";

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
