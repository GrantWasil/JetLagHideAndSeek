import { expect, type Page, test } from "@playwright/test";

import type { TeamId } from "@/live/protocol";
import type { CommandBody } from "@/live/screen";

const MIN = 60_000;
const UNION = { id: "33727", lat: 39.754338, lng: -105.00214 };

async function act(page: Page, team: TeamId, body: CommandBody) {
    const problem = await page.evaluate(
        ([who, command]) => window.livePlay?.act(who, command),
        [team, body] as const,
    );
    expect(problem).toBeNull();
}

const advance = (page: Page, minutes: number) =>
    page.evaluate((ms) => window.livePlay?.advance(ms), minutes * MIN);

async function openSeeking(page: Page, team: TeamId) {
    await page.route("https://tile.openstreetmap.org/**", (route) =>
        route.abort(),
    );
    await page.goto(`/?team=${team}&size=small`);
    await expect(page.locator(".play")).toBeVisible();
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, 30);
    await expect(page.getByRole("timer")).toContainText("Seeking for");
}

async function confirm(page: Page, title: string, verb: string) {
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText(title);
    await dialog.getByRole("button", { name: verb, exact: true }).click();
    await expect(dialog).toBeHidden();
}

test("a rest stops the clock, the reply window and the answer", async ({
    page,
}) => {
    await openSeeking(page, "a");
    await act(page, "b", {
        type: "ask",
        question: { kind: "radius", center: UNION, miles: 2 },
    });
    await expect(page.locator(".play-status__reply")).toContainText(
        /4:5\d left to answer question 1/,
    );
    await advance(page, 3);
    await page.getByRole("button", { name: "Pause for a rest" }).click();
    await confirm(page, "Pause the round?", "Pause");
    await advance(page, 60);
    await expect(page.getByRole("timer")).toContainText(/Paused\s*3:\d\d/);
    await expect(page.locator(".play-status")).toContainText(
        /Team A has 1:[45]\d left to answer question 1/,
    );
    await expect(
        page.getByRole("button", { name: "Send answer" }),
    ).toHaveAttribute("aria-disabled", "true");

    await page.getByRole("button", { name: "Resume the round" }).click();
    await confirm(page, "Resume the round?", "Resume");
    await advance(page, 6);
    await expect(page.locator(".play-status__reply")).toContainText(
        "Question 1 is overdue.",
    );
    await expect(page.getByRole("timer")).toContainText(
        /Answer overdue\s*5:0\d/,
    );
});

test("players see the privacy reminder before entering a score during play", async ({
    page,
}) => {
    await openSeeking(page, "a");
    const panel = page.locator(".play-score[data-round='1']");
    await panel.getByText("Add a bonus or penalty").click();
    await expect(
        panel.getByText(/Both teams see entries immediately.*until the catch/),
    ).toBeVisible();
    await expect(panel.getByLabel("Amount")).toBeEditable();
});

test("a bonus is added, undone and corrected, then the best run is shown", async ({
    page,
}, info) => {
    await openSeeking(page, "b");
    await advance(page, 20);
    await act(page, "b", { type: "finish" });
    const panel = page.locator(".play-score[data-round='1']");
    await panel.getByText("Add a bonus or penalty").click();
    await expect(panel).not.toContainText("cards still in your hand");
    await panel.getByLabel("Amount").fill("50");
    await panel.getByLabel("Reason").fill("Time Trap");
    await panel.getByRole("button", { name: "Add to score" }).click();
    await confirm(page, "Add +50 min to round 1?", "Add to score");
    await expect(panel.locator(".play-score__final")).toContainText(/1:10:0\d/);

    await panel.getByRole("button", { name: "Undo +50 min Time Trap" }).click();
    await confirm(page, "Undo +50 min?", "Undo");
    await expect(panel).toContainText("undone by Team B");
    await panel.getByText("% bonus").click();
    await panel.getByLabel("Amount").fill("25");
    await panel.getByLabel("Reason").fill("Percent card");
    await panel.getByRole("button", { name: "Add to score" }).click();
    await confirm(page, "Add +25% to round 1?", "Add to score");
    await expect(panel.locator(".play-score__final")).toContainText(/25:0\d/);
    await expect(page.getByRole("timer")).toContainText(/Final time\s*25:0\d/);
    await expect(page.locator("#play-title")).toContainText(
        /final time 25:0\d/,
    );
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
        true,
    );
    await page.screenshot({ path: info.outputPath("score.png") });

    await page.getByRole("tab", { name: "History" }).click();
    const standings = page.locator(".play-score[data-standings]");
    await expect(standings).toContainText(/Team A\s*Round 1\s*25:0\d/);
    await expect(standings).toContainText("No run yet");
    await page.screenshot({ path: info.outputPath("history.png") });
});

test("a catch closes a waiting question and a penalty corrects the previous round for both teams", async ({
    page,
}) => {
    await openSeeking(page, "b");
    await advance(page, 12);
    await act(page, "b", {
        type: "ask",
        question: {
            kind: "manual",
            catalogId: "measure-coast",
            text: "Closer to the coast?",
        },
    });
    await advance(page, 9);
    await act(page, "a", { type: "finish" });
    await act(page, "b", { type: "swap" });
    await page.getByRole("tab", { name: "History" }).click();
    await page.getByText(/Round 1 · Team A hid/).click();
    await expect(page.locator(".play-exchange")).toContainText(
        "Round ended before an answer. No draw.",
    );
    const panel = page.locator(".play-score[data-round='1']");
    await panel.getByText("Add a bonus or penalty").click();
    await panel.getByText("Penalty", { exact: true }).click();
    await panel.getByLabel("Amount").fill("2");
    await panel.getByLabel("Reason").fill("Agreed correction");
    await panel.getByRole("button", { name: "Add to score" }).click();
    await confirm(page, "Add −2 min to round 1?", "Add to score");
    await expect(page.locator(".play-score[data-standings]")).toContainText(
        /Team A\s*Round 1\s*15:0\d/,
    );
    const other = await page.evaluate(() => window.livePlay?.view("a"));
    expect(other?.history[0].adjustments?.[0]).toMatchObject({
        team: "b",
        amount: { unit: "minutes", value: -2 },
        reason: "Agreed correction",
    });
});
