import { type BrowserContext, expect, type Page, test } from "@playwright/test";

import type { Snapshot } from "@/live/api";
import { starterSetup } from "@/live/board";
import { newCreateRequest } from "@/live/session/invite";
import { parseCatalog } from "@/live/transit";

const TILE = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48/4TAAWYAs6Ajxp/AAAAAElFTkSuQmCC",
    "base64",
);
const button = (page: Page, name: string) =>
    page.getByRole("button", { name, exact: true });
const tab = (page: Page, name: string) =>
    page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
const count = (page: Page) => page.locator(".play-count strong");

async function confirm(page: Page, name: string) {
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name, exact: true }).click();
    await expect(dialog).toHaveCount(0);
}

async function pickStop(page: Page, name: string) {
    await page
        .getByRole("searchbox", { name: "Find your hiding stop" })
        .fill(name);
    await page
        .getByRole("list", { name: "Find your hiding stop: results" })
        .getByRole("button", { name })
        .first()
        .click();
}

test("seekers doubt an answer privately, then hiders shrink the zone and move", async ({
    browser,
    baseURL,
    request,
}, info) => {
    test.setTimeout(210_000);
    const catalog = parseCatalog(
        await (await request.get("/live/denver-transit.json")).json(),
    );
    const body = newCreateRequest(
        { ...starterSetup(catalog, "small", "2026-12-26"), hidingMinutes: 1 },
        crypto,
    );
    expect((await request.post("/api/games", { data: body })).status()).toBe(
        201,
    );

    const contexts: BrowserContext[] = [];
    const join = async (team: "a" | "b") => {
        const context = await browser.newContext(info.project.use);
        contexts.push(context);
        await context.route("https://tile.openstreetmap.org/**", (route) =>
            route.fulfill({ contentType: "image/png", body: TILE }),
        );
        const page = await context.newPage();
        await page.goto(`${baseURL}#join=${body.gameId}.${body.tokens[team]}`);
        await expect(count(page)).toHaveText("31");
        return page;
    };
    const shot = (page: Page, name: string) =>
        page.screenshot({ path: info.outputPath(`${name}.png`) });

    try {
        const [hider, seeker] = await Promise.all([join("a"), join("b")]);
        const seen: string[] = [];
        seeker.on("response", async (response) => {
            if (response.url().includes(`/api/games/${body.gameId}?`))
                seen.push(await response.text().catch(() => ""));
        });
        const sent: string[] = [];
        seeker.on("request", (outgoing) => {
            if (outgoing.method() !== "GET")
                sent.push(outgoing.postData() ?? "");
        });

        await button(hider, "Start hiding").click();
        await confirm(hider, "Start hiding");
        await pickStop(hider, "Union Station");
        await button(hider, "I'm here").click();
        await confirm(hider, "I'm here");
        await expect(
            seeker.getByRole("heading", { name: "Ask a question" }),
        ).toBeVisible({ timeout: 80_000 });

        await tab(seeker, "Plan");
        await seeker.getByRole("button", { name: /^Inside/ }).click();
        await button(seeker, "Save trial").click();
        await seeker.getByRole("button", { name: /^Outside/ }).click();
        await button(seeker, "Save trial").click();
        await button(seeker, "Send question").click();
        await confirm(seeker, "Send question");
        await hider.getByRole("heading", { name: /^Question 1/ }).waitFor();
        await button(hider, "Send answer").click();
        await confirm(hider, "Send answer");

        await tab(seeker, "History");
        const use = seeker.getByRole("checkbox", { name: /Use on my map/ });
        await expect(use).toBeChecked();
        await expect(count(seeker)).not.toHaveText("31");
        const narrowed = await count(seeker).innerText();
        const before = sent.length;
        await use.uncheck();
        await expect(count(seeker)).toHaveText("31");
        await expect(seeker.locator(".play-count")).toContainText("1 ignored");
        await shot(seeker, "history-ignored");
        await seeker.reload();
        await expect(count(seeker)).toHaveText("31");
        await tab(seeker, "Plan");
        await expect(use).not.toBeChecked();
        await use.scrollIntoViewIfNeeded();
        await shot(seeker, "plan-ignored");
        await use.check();
        await expect(count(seeker)).toHaveText(narrowed);
        expect(sent).toHaveLength(before);

        await seeker.getByRole("button", { name: /^Inside/ }).click();
        await button(seeker, "Save trial").click();
        await expect(seeker.locator(".play-tab__count")).toHaveText("1");

        await hider.getByText("Cards that change your zone").click();
        await expect(hider.getByLabel("Zone radius")).toHaveValue("0.125");
        await button(hider, "Change zone").scrollIntoViewIfNeeded();
        await shot(hider, "zone-tools");
        await button(hider, "Change zone").click();
        await confirm(hider, "Change zone");
        await expect(hider.getByText(/Your zone is the/)).toContainText(
            "0.125 mi",
        );
        await expect(
            seeker.getByText("The hiding zone is now 0.125 mi."),
        ).toBeVisible();
        await expect(count(seeker)).toHaveText(narrowed);

        await hider.getByText("Cards that change your zone").click();
        await hider.getByLabel("Move time on your card").fill("1");
        await button(hider, "Play Move").click();
        await expect(hider.getByRole("alertdialog")).toContainText(
            "tell them yourself",
        );
        await confirm(hider, "Start moving");
        await expect(hider.getByText(/You left Union Station/)).toBeVisible();

        await expect(count(seeker)).toHaveText("31");
        await expect(seeker.locator(".play-tab__count")).toHaveCount(0);
        await expect(
            seeker.getByText(/Wait for the countdown and a new lock/),
        ).toBeVisible();
        await tab(seeker, "Play");
        await expect(
            seeker.getByRole("heading", { name: "Team A is moving" }),
        ).toBeVisible();
        await shot(seeker, "seeker-moving");

        await pickStop(hider, "Union Station");
        await expect(
            hider.getByText("Move needs a new stop. Choose a different one."),
        ).toBeVisible();
        await pickStop(hider, "Evans Station");
        await shot(hider, "hider-moving");
        await expect(hider.getByRole("timer")).toContainText("Move ends in");
        const seekerView = async () => {
            const response = await request.get(`/api/games/${body.gameId}`, {
                headers: { Authorization: `Bearer ${body.tokens.b}` },
            });
            const { view } = (await response.json()) as Snapshot;
            return { ...view, serverNow: 0 };
        };
        const beforeLock = await seekerView();
        await expect(button(hider, "I'm here")).not.toHaveAttribute(
            "aria-disabled",
            "true",
        );
        await button(hider, "I'm here").click();
        await expect(hider.getByRole("alertdialog")).toContainText(
            "resume automatically",
        );
        await confirm(hider, "I'm here");
        await expect(
            hider.getByRole("heading", { name: "New stop locked" }),
        ).toBeVisible();
        await expect(button(hider, "I'm here")).toHaveCount(0);
        expect(await seekerView()).toEqual(beforeLock);
        await expect(seeker.getByRole("timer")).toContainText("Move ends in");
        await expect(hider.getByText(/Your zone is the/)).toContainText(
            "0.25 mi",
        );

        await expect(
            seeker.getByRole("heading", { name: "Ask a question" }),
        ).toBeVisible({ timeout: 75_000 });
        await expect(seeker.getByRole("timer")).toContainText(
            /Seeking for\s*0:/,
        );
        await expect(seeker.locator(".play-score")).toContainText(
            "Rests and moves",
        );
        await tab(seeker, "History");
        await expect(seeker.locator(".play-move")).toContainText(
            "Team A moved to a new stop",
        );
        await expect(seeker.locator(".play-exchange")).toHaveCount(1);
        await expect(use).toHaveCount(0);
        await expect(count(seeker)).toHaveText("31");
        await shot(seeker, "history-moved");

        const response = await request.get(`/api/games/${body.gameId}`, {
            headers: { Authorization: `Bearer ${body.tokens.b}` },
        });
        const { view } = (await response.json()) as Snapshot;
        expect(view.moves).toHaveLength(1);
        expect(view.moves?.[0].endedAt).toBeGreaterThan(0);
        expect(view.moves?.[0].endedAt).toBe(view.moves?.[0].deadline);
        expect(seen.length).toBeGreaterThan(0);
        for (const text of [...seen, JSON.stringify(view)])
            expect(text).not.toMatch(/stationId/i);
    } finally {
        await Promise.all(contexts.map((context) => context.close()));
    }
});
