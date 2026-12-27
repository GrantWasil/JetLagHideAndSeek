import { readFileSync } from "node:fs";

import { expect, type Locator, type Page, test } from "@playwright/test";

import { SMALL_BOUNDARY } from "@/live/board";
import type { CommandBody } from "@/live/screen";
import { stopsInside } from "@/live/setup/draft";
import { parseCatalog, serviceDay } from "@/live/transit";

import { expectFocusStays, historyEntry } from "./live-focus";

const TILE = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48/4TAAWYAs6Ajxp/AAAAAElFTkSuQmCC",
    "base64",
);
const UNION = "33727";
const HIDING_MS = 30 * 60_000;
const SCHEDULE = "**/live/denver-transit.json";
const SAT_STOPS = "2,157";
const SUN_STOPS = "2,073";
const MON_STOPS = "2,305";
const SATURDAY_11AM = "2026-12-26T11:00:00-07:00";
const SUNDAY_11AM = "2027-01-03T11:00:00-07:00";
const TUESDAY_NIGHT = "2026-12-22T18:10:00-07:00";
const TWO_DAYS = "2026-12-26,2027-01-03";

async function open(
    page: Page,
    options: {
        team?: "a" | "b";
        days?: string;
        now?: string;
        start?: string;
        name?: string;
        suggest?: string;
        expires?: string;
    } = {},
) {
    await page.route("https://tile.openstreetmap.org/**", (route) =>
        route.fulfill({ contentType: "image/png", body: TILE }),
    );
    const query = new URLSearchParams({
        team: "a",
        days: TWO_DAYS,
        now: SATURDAY_11AM,
        name: "Saturday crew",
        ...options,
    });
    await page.goto(`/?${query}`);
    await expect(page.locator(".play")).toBeVisible();
}

async function act(page: Page, team: "a" | "b", body: CommandBody) {
    const problem = await page.evaluate(
        ([who, command]) => window.livePlay?.act(who, command) ?? null,
        [team, body] as const,
    );
    expect(problem).toBeNull();
}

const sent = (page: Page) =>
    page.evaluate(() => (window.livePlay?.sent ?? []).map(({ body }) => body));
const viewOf = (page: Page, team: "a" | "b") =>
    page.evaluate((who) => window.livePlay?.view(who), team);
const advance = (page: Page, ms: number) =>
    page.evaluate((by) => window.livePlay?.advance(by), ms);

const tab = (page: Page, name: string) =>
    page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
const button = (page: Page, name: string) =>
    page.getByRole("button", { name, exact: true });
const zones = (page: Page) => page.locator(".play-count");
const confirmation = (page: Page) => page.getByRole("alertdialog");
const startDay = (page: Page) => page.getByLabel("Play day", { exact: true });
const days = (page: Page) => page.getByRole("region", { name: "Play days" });
const review = (page: Page) =>
    page.getByRole("dialog", { name: "Review this day" });

function smallBoard(date: string) {
    const catalog = parseCatalog(
        JSON.parse(
            readFileSync(
                new URL(
                    "../public-live/live/denver-transit.json",
                    import.meta.url,
                ),
                "utf8",
            ),
        ),
    );
    const inside = stopsInside(serviceDay(catalog, date).stops, SMALL_BOUNDARY);
    return { catalog, inside };
}

function smallLines(date: string): string[] {
    const { catalog, inside } = smallBoard(date);
    const routeIds = new Set(inside.flatMap((stop) => stop.routeIds));
    return [...routeIds].map((id) => catalog.routeById.get(id)!.code).sort();
}

async function confirm(page: Page, title: string, verb: string) {
    const dialog = confirmation(page);
    await expect(dialog.getByRole("heading")).toHaveText(title);
    await dialog.getByRole("button", { name: verb, exact: true }).click();
    await expect(dialog).toBeHidden();
}

async function cancel(page: Page) {
    await confirmation(page).getByRole("button", { name: "Cancel" }).click();
    await expect(confirmation(page)).toBeHidden();
}

async function start(page: Page, date: string, version = 0) {
    await act(page, "a", {
        type: "start",
        dayKey: `${version}-${date}`,
        expectedPlanVersion: version,
    });
}

test("hiders pick a day, see it in one confirmation and move both maps to it", async ({
    page,
}) => {
    const banner = page.getByRole("banner");
    await open(page, { team: "b" });
    await expect(banner).toContainText("Map Sat, Dec 26");
    await open(page);
    await expect(banner).toContainText("Map Sat, Dec 26");
    await expect(zones(page)).toContainText(`${SAT_STOPS} of ${SAT_STOPS}`);
    await expect(startDay(page).locator("option:checked")).toHaveText(
        /^Today · Sat, Dec 26/,
    );
    await expect(page.getByText(/outside this day/)).toHaveCount(0);

    await startDay(page).selectOption("2027-01-03");
    await expect(
        page.getByText(`10 AM – 5 PM Denver time · ${SUN_STOPS} stops`),
    ).toBeVisible();
    await expect(page.getByRole("tabpanel")).toContainText(
        /The map still shows Sat, Dec 26.*outside this day's hours/,
    );
    await expect(banner).toContainText("Map Sat, Dec 26");
    await expect(zones(page)).toContainText(SAT_STOPS);

    await button(page, "Start hiding").click();
    const dialog = confirmation(page);
    await expect(dialog).toContainText("Sun, Jan 3 · 10 AM – 5 PM Denver time");
    await expect(dialog).toContainText(`${SUN_STOPS} stops`);
    await expect(dialog).toContainText("30-minute countdown");
    await expect(dialog).toContainText("outside this day's hours");
    await expect(dialog).toContainText("Both maps switch from Sat, Dec 26");
    await cancel(page);
    expect(await sent(page)).toEqual([]);
    await expect(startDay(page)).toHaveValue("2027-01-03");

    await button(page, "Start hiding").click();
    await confirm(page, "Start hiding?", "Start hiding");
    await expect(page.getByRole("timer")).toContainText("Hiding ends in");
    await expect(zones(page)).toContainText(`${SUN_STOPS} of ${SUN_STOPS}`);
    await expect(banner).toContainText("Sun, Jan 3");
    await expect(banner).not.toContainText("Map");
    await expect(page.locator(".play-notices li")).toHaveCount(0);
    expect(await sent(page)).toEqual([
        { type: "start", dayKey: "0-2027-01-03", expectedPlanVersion: 0 },
    ]);
});

test("today is offered first even when the map shows another day", async ({
    page,
}) => {
    await open(page, { now: SUNDAY_11AM });
    await expect(startDay(page)).toHaveValue("2027-01-03");
    await expect(
        page.getByText(/The map still shows Sat, Dec 26/),
    ).toBeVisible();
    await button(page, "Start hiding").click();
    await expect(confirmation(page)).not.toContainText("outside");
    await confirm(page, "Start hiding?", "Start hiding");
    await expect(zones(page)).toContainText(SUN_STOPS);
});

test("a single day outside its hours warns and still starts", async ({
    page,
}) => {
    await open(page, { days: "2026-12-26", now: TUESDAY_NIGHT });
    await expect(startDay(page)).toHaveCount(0);
    const lobby = page.getByRole("tabpanel");
    await expect(lobby).toContainText("Sat, Dec 26");
    await expect(lobby).toContainText(`10 AM – 5 PM Denver time`);
    const warning =
        "It's Tue, Dec 22, 6:10 PM in Denver, outside this day's hours. You can still start.";
    await expect(lobby).toContainText(warning);
    await button(page, "Start hiding").click();
    await expect(confirmation(page)).toContainText(warning);
    await confirm(page, "Start hiding?", "Start hiding");
    await expect(page.getByRole("timer")).toContainText("Hiding ends in");
});

test("a start confirmed for old hours is refused, and the next one names the new hours", async ({
    page,
}) => {
    await open(page);
    await startDay(page).selectOption("2027-01-03");
    await button(page, "Start hiding").click();
    await expect(confirmation(page)).toContainText("10 AM – 5 PM");
    const feedVersion = (await viewOf(page, "b"))?.plan?.template.feedVersion;
    await act(page, "b", {
        type: "save-day",
        day: { date: "2027-01-03", startMinute: 720, endMinute: 1080 },
        replaces: "2027-01-03",
        expectedPlanVersion: 0,
        feedVersion: feedVersion ?? "",
    });
    await expect(confirmation(page)).toContainText("nothing was sent");
    await confirmation(page).getByRole("button", { name: "Back" }).click();
    await expect(startDay(page)).toHaveValue("2027-01-03");
    await button(page, "Start hiding").click();
    await expect(confirmation(page)).toContainText("12 PM – 6 PM");
    await confirm(page, "Start hiding?", "Start hiding");
    expect(await sent(page)).toEqual([
        { type: "start", dayKey: "1-2027-01-03", expectedPlanVersion: 1 },
    ]);
});

test("a removed pick is reported and falls back to a planned day", async ({
    page,
}) => {
    await open(page);
    await startDay(page).selectOption("2027-01-03");
    await act(page, "b", {
        type: "remove-day",
        date: "2027-01-03",
        expectedPlanVersion: 0,
    });
    const lobby = page.getByRole("tabpanel");
    await expect(lobby).toContainText("Sun, Jan 3 was removed.");
    await button(page, "Start hiding").click();
    await expect(confirmation(page)).toContainText("Sat, Dec 26");
});

test("a slow map after an accepted start doesn't read as offline", async ({
    page,
}) => {
    await open(page);
    await page.evaluate(() => window.livePlay?.delayBoards?.(1_500));
    await startDay(page).selectOption("2027-01-03");
    await button(page, "Start hiding").click();
    await confirm(page, "Start hiding?", "Start hiding");
    await expect(
        page.getByText("The countdown is on. Loading the Sun, Jan 3 map…"),
    ).toBeVisible();
    await expect(page.getByText(/You're offline/)).toHaveCount(0);
    await expect(zones(page)).toContainText(SUN_STOPS);
    expect(await sent(page)).toHaveLength(1);
});

test("seekers keep trials through date edits and lose them only with the map", async ({
    page,
}) => {
    await open(page, { team: "b" });
    await expect(startDay(page)).toHaveCount(0);
    await expect(page.getByRole("tabpanel")).toContainText(
        "Team A picks the day when they start. The map shows Sat, Dec 26",
    );
    await tab(page, "Plan");
    await page.getByRole("button", { name: /^Inside/ }).click();
    await page.getByRole("button", { name: "Save trial" }).click();
    await act(page, "a", {
        type: "remove-day",
        date: "2027-01-03",
        expectedPlanVersion: 0,
    });
    await tab(page, "Game");
    await expect(days(page).getByRole("listitem")).toHaveCount(1);
    await tab(page, "Plan");
    await expect(
        page.getByRole("heading", { name: "Saved trials (1)" }),
    ).toBeVisible();
    const feedVersion = (await viewOf(page, "b"))?.plan?.template.feedVersion;
    await act(page, "a", {
        type: "save-day",
        day: { date: "2027-01-03", startMinute: 600, endMinute: 1020 },
        expectedPlanVersion: 1,
        feedVersion: feedVersion ?? "",
    });
    await start(page, "2027-01-03", 2);

    await expect(zones(page)).toContainText(`${SUN_STOPS} of ${SUN_STOPS}`);
    await expect(page.locator(".play-notices li")).toContainText(
        "Team A started hiding. The countdown is on. The map now shows Sun, Jan 3. Your saved trials were cleared.",
    );
    await expect(page.getByRole("tab", { name: /^Plan/ })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(
        page.getByRole("heading", { name: "Saved trials (0)" }),
    ).toBeVisible();
});

test("a lobby map follows the first day and says so", async ({ page }) => {
    await open(page, { team: "b" });
    await tab(page, "Game");
    await act(page, "a", {
        type: "remove-day",
        date: "2026-12-26",
        expectedPlanVersion: 0,
    });
    await expect(zones(page)).toContainText(`${SUN_STOPS} of ${SUN_STOPS}`);
    await expect(page.locator(".play-notices li")).toContainText(
        "The map now shows Sun, Jan 3, 10 AM – 5 PM.",
    );
    await expect(page.getByRole("tab", { name: /^Game/ })).toHaveAttribute(
        "aria-selected",
        "true",
    );
});

for (const team of ["a", "b"] as const) {
    test(`Team ${team.toUpperCase()} edits days mid-round without touching that round`, async ({
        page,
    }) => {
        await open(page, { team });
        await start(page, "2026-12-26");
        await act(page, "a", { type: "lock", stationId: UNION });
        await advance(page, HIDING_MS + 1_000);
        await expect(page.getByRole("timer")).toContainText("Seeking for");
        await tab(page, "Game");
        const list = days(page);
        await expect(list).toContainText("Round 1 uses");

        await button(page, "Remove Sat, Dec 26").click();
        const dialog = confirmation(page);
        await expect(dialog).toContainText(`${SAT_STOPS} stops`);
        await expect(dialog).toContainText(
            "Round 1 keeps its own day, stops and time.",
        );
        await cancel(page);
        expect(await sent(page)).toEqual([]);
        await button(page, "Remove Sat, Dec 26").click();
        await confirm(page, "Remove Sat, Dec 26?", "Remove day");
        expect(await sent(page)).toEqual([
            {
                type: "remove-day",
                date: "2026-12-26",
                expectedPlanVersion: 0,
            },
        ]);

        await expect(list.getByRole("listitem")).toHaveCount(1);
        await expect(list).toContainText("Sat, Dec 26");
        await expect(list).toContainText("This day is no longer planned.");
        await expect(zones(page)).toContainText(`${SAT_STOPS} of ${SAT_STOPS}`);
        await expect(page.getByRole("timer")).toContainText("Seeking for");
        const remove = button(page, "Remove Sun, Jan 3");
        await expect(remove).toHaveAttribute("aria-disabled", "true");
        await expect(list).toContainText("Keep at least one day.");
        await remove.click({ force: true });
        await expect(confirmation(page)).toHaveCount(0);
        if (team === "b") {
            await expect(page.locator(".play")).not.toContainText(
                "Your hiding stop",
            );
            expect(await viewOf(page, "b")).not.toHaveProperty("lock");
        }
    });
}

test("adding a day recovers from a failed schedule, checks the date, and saves once", async ({
    page,
    hasTouch,
}) => {
    const press = (button: Locator) =>
        hasTouch ? button.tap() : button.click();
    await open(page, { team: "b", start: UNION });
    let schedules = 0;
    let fail = true;
    await page.route(SCHEDULE, (route) => {
        schedules++;
        return fail ? route.abort() : route.continue();
    });
    await tab(page, "Game");
    expect(schedules).toBe(0);
    await button(page, "Add a day").click();
    const form = page.getByRole("dialog", { name: "Add a day" });
    await expect(form.getByRole("alert")).toContainText(
        "The RTD schedule didn’t load.",
    );
    fail = false;
    await form.getByRole("button", { name: "Try again" }).click();
    const date = form.getByLabel("Game date");
    await expect(date).toHaveValue("2027-01-04");
    await expect(form.getByLabel("Start time")).toHaveValue("10:00");

    const next = form.getByRole("button", { name: "Review stops" });
    await date.fill("2027-01-03");
    await expect(form).toContainText("Sun, Jan 3 is already planned.");
    await next.click();
    await expect(date).toBeFocused();
    await date.fill("2027-01-04");
    await form.getByLabel("End time").fill("09:00");
    await expect(form).toContainText(
        "The end time must be after the start time.",
    );
    await next.click();
    await expect(review(page)).toHaveCount(0);
    await form.getByLabel("End time").fill("00:00");
    await next.click();

    await expect(form).toHaveCount(0);
    await expect(review(page)).toContainText("Mon, Jan 4");
    await expect(review(page)).toContainText("10 AM – midnight");
    await expect(review(page)).toContainText(`${MON_STOPS} stops`);
    expect(schedules).toBe(2);

    const check = review(page).getByRole("button", { name: "Check service" });
    const reviewEntry = await historyEntry(page);
    await press(check);
    const service = page.getByRole("dialog", { name: "Check service" });
    await expect(service.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(service).toHaveAccessibleDescription(
        "Mon, Jan 4 · 10 AM to midnight · 30 min to hide",
    );
    const lineW = service
        .getByRole("list", { name: "Lines by frequency" })
        .getByRole("button", { name: /^W / });
    await expect(lineW).toBeVisible({ timeout: 20_000 });
    const codes = await service.locator(".service-badge").allTextContents();
    expect(codes.sort()).toEqual(smallLines("2027-01-04"));
    await lineW.click();
    const lineTitle = service.getByRole("heading", { name: /^W Line/ });
    await expect(lineTitle).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(lineTitle).toHaveCount(0);
    await expect(lineW).toBeFocused();
    await service.getByRole("tab", { name: "Reach" }).click();
    await expect(
        service.getByRole("tabpanel", { name: "Reach" }),
    ).toContainText(/Leaving the meeting point\s*Union Station/);
    await expect(
        service.getByRole("group", { name: /^Hiding stops in reach/ }),
    ).toContainText(new RegExp(`of ${MON_STOPS}(?!\\d)`), { timeout: 20_000 });
    await press(service.getByRole("button", { name: "Close service check" }));
    await expect(service).toHaveCount(0);
    await expectFocusStays(check, reviewEntry);
    await expect(review(page)).toContainText(`${MON_STOPS} stops`);
    const afterCheck = schedules;
    await review(page).getByRole("button", { name: "Review change" }).click();

    const dialog = confirmation(page);
    await expect(dialog.getByRole("heading")).toHaveText("Add Mon, Jan 4?");
    await expect(dialog).toContainText(
        "Mon, Jan 4 · 10 AM – midnight Denver time",
    );
    await expect(dialog).toContainText(`${MON_STOPS} stops`);
    await cancel(page);
    expect(await sent(page)).toEqual([]);
    await expect(review(page)).toContainText(`${MON_STOPS} stops`);
    await review(page).getByRole("button", { name: "Review change" }).click();
    await confirm(page, "Add Mon, Jan 4?", "Add day");

    await expect(review(page)).toHaveCount(0);
    await expect(days(page).getByRole("listitem")).toHaveCount(3);
    await expect(days(page).getByRole("status")).toHaveText(
        "Mon, Jan 4 is saved.",
    );
    const plan = (await viewOf(page, "b"))?.plan;
    expect(await sent(page)).toEqual([
        {
            type: "save-day",
            day: { date: "2027-01-04", startMinute: 600, endMinute: 1440 },
            expectedPlanVersion: 0,
            feedVersion: plan?.template.feedVersion,
        },
    ]);
    expect(schedules).toBe(afterCheck);
});

test("the Game tab gives the stored removal time and the days it cuts off", async ({
    page,
}) => {
    for (const [expires, time, cut] of [
        ["2027-01-03T17:00:00-07:00", "Sun, Jan 3, 5:00 PM", null],
        ["2027-01-03T16:59:59-07:00", "Sun, Jan 3, 4:59 PM", "ends"],
        ["2027-01-03T00:00:00-07:00", "Sun, Jan 3, 12:00 AM", "starts"],
        ["2027-01-02T23:59:59-07:00", "Sat, Jan 2, 11:59 PM", "starts"],
    ] as const) {
        await open(page, { team: "b", expires });
        await tab(page, "Game");
        const list = days(page);
        await expect(list).toContainText(
            `This game will be removed ${time} Denver time`,
        );
        if (cut)
            await expect(list).toContainText(
                `Denver time, before play ${cut} on Sun, Jan 3.`,
            );
        else await expect(list).not.toContainText("before play");
        await expect(button(page, "Change Sun, Jan 3")).not.toHaveAttribute(
            "aria-disabled",
        );
    }
});

test("a day past the removal warns before its one confirmation and still saves", async ({
    page,
}) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await open(page, { expires: "2027-01-12T15:05:00-07:00" });
    await tab(page, "Game");
    await button(page, "Add a day").click();
    const form = page.getByRole("dialog", { name: "Add a day" });
    const warning = form.getByRole("status");
    const lead =
        "This game will be removed Tue, Jan 12, 3:05 PM Denver time, before play";
    await expect(form.getByLabel("Game date")).toHaveValue("2027-01-04");
    await expect(warning).toHaveCount(0);
    await form.getByLabel("Game date").fill("2027-01-12");
    await expect(warning).toContainText(`${lead} ends on Tue, Jan 12.`);
    await form.getByLabel("End time").fill("15:05");
    await expect(warning).toHaveCount(0);
    await form.getByLabel("End time").fill("00:00");
    await expect(warning).toContainText(`${lead} ends on Tue, Jan 12.`);
    await form.getByLabel("Game date").fill("2027-01-13");
    await expect(warning).toContainText(`${lead} starts on Wed, Jan 13.`);
    await warning.scrollIntoViewIfNeeded();
    await expect(warning).toBeInViewport({ ratio: 1 });

    await form.getByRole("button", { name: "Review stops" }).click();
    await review(page).getByRole("button", { name: "Review change" }).click();
    const dialog = confirmation(page);
    await expect(dialog).toHaveAccessibleDescription(
        new RegExp(`${lead} starts on Wed, Jan 13\\.`),
    );
    const words = dialog.getByText(lead);
    await words.scrollIntoViewIfNeeded();
    await expect(words).toBeInViewport({ ratio: 1 });
    for (const box of [dialog, words])
        expect(
            await box.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBe(0);
    await confirm(page, "Add Wed, Jan 13?", "Add day");
    await expect(days(page).getByRole("listitem")).toHaveCount(3);
    await expect(days(page)).toContainText(`${lead} starts on Wed, Jan 13.`);
    expect(await sent(page)).toHaveLength(1);
});

test("changing a suggested day reviews fresh stops and saves exactly those", async ({
    page,
}) => {
    await open(page, { suggest: "1", start: UNION });
    await tab(page, "Game");
    await expect(days(page)).toContainText("20 stops");
    await button(page, "Change Sun, Jan 3").click();
    const form = page.getByRole("dialog", { name: "Change Sun, Jan 3" });
    await expect(form.getByLabel("Game date")).toHaveValue("2027-01-03");
    await form.getByLabel("Start time").fill("08:00");
    await form.getByRole("button", { name: "Review stops" }).click();
    await expect(review(page).getByRole("status").first()).toContainText(
        "40 stops",
        { timeout: 20_000 },
    );
    let searches = 0;
    page.on("worker", () => searches++);
    await review(page).getByRole("button", { name: "Review change" }).click();
    const dialog = confirmation(page);
    await expect(dialog).toContainText("8 AM – 5 PM Denver time");
    await expect(dialog).toContainText("40 stops");
    await expect(dialog).toContainText("Before: Sun, Jan 3 · 10 AM – 5 PM");
    await cancel(page);
    await expect(review(page)).toContainText("40 stops");
    expect(searches).toBe(0);
    await review(page).getByRole("button", { name: "Review change" }).click();
    await confirm(page, "Change Sun, Jan 3?", "Save change");

    await expect(days(page)).toContainText("8 AM – 5 PM · 40 stops");
    const [saved] = await sent(page);
    if (saved?.type !== "save-day") throw new Error("nothing saved");
    expect(saved.replaces).toBe("2027-01-03");
    expect(new Set(saved.day.stopIds).size).toBe(40);
    const plan = (await viewOf(page, "a"))?.plan;
    expect(plan?.version).toBe(1);
    expect(plan?.days.map(({ key }) => key)).toEqual([
        "0-2026-12-26",
        "1-2027-01-03",
    ]);
});

test("changing only the hours keeps the exact approved spaced stops", async ({
    page,
}) => {
    await open(page, { suggest: "spaced", start: UNION });
    await tab(page, "Game");
    const times: string[] = [];
    await page.route("**/live/times/**", (route) => {
        times.push(route.request().url());
        return route.abort();
    });
    await button(page, "Change Sun, Jan 3").click();
    const form = page.getByRole("dialog", { name: "Change Sun, Jan 3" });
    await form.getByLabel("Start time").fill("08:00");
    await button(page, "Review stops").click();
    await expect(review(page)).toContainText("20 stops");
    await button(page, "Review change").click();
    await confirm(page, "Change Sun, Jan 3?", "Save change");

    await expect(days(page)).toContainText("8 AM – 5 PM · 20 stops");
    const [saved] = await sent(page);
    if (saved?.type !== "save-day") throw new Error("nothing saved");
    const { inside } = smallBoard("2027-01-03");
    expect(saved.day.stopIds).toEqual(
        inside.slice(0, 20).map((stop) => stop.id),
    );
    expect(times).toEqual([]);
});

test("a slow saved list blocks replacing that date but allows picking a new one", async ({
    page,
}) => {
    await open(page, { suggest: "spaced" });
    await tab(page, "Game");
    await page.evaluate(() => window.livePlay?.delayBoards?.(20_000));
    await button(page, "Change Sun, Jan 3").click();
    const form = page.getByRole("dialog", { name: "Change Sun, Jan 3" });
    const date = form.getByLabel("Game date");
    await expect(date).toHaveValue("2027-01-03");
    await expect(form.getByRole("status")).toContainText("Loading saved stops");
    await expect(button(page, "Review stops")).toBeDisabled();
    await date.fill("2027-01-04");
    await button(page, "Review stops").click();
    await expect(review(page)).toContainText("40 stops");
    await button(page, "Back").click();
    await date.fill("2027-01-03");
    await expect(button(page, "Review stops")).toBeDisabled();
    expect(await sent(page)).toEqual([]);
});

test("a failed read lets the host retry their saved list or move to a new date", async ({
    page,
}) => {
    await open(page, { suggest: "spaced" });
    await tab(page, "Game");
    await page.evaluate(() => {
        window.livePlay!.failNextBoard = true;
    });
    await button(page, "Change Sun, Jan 3").click();
    const form = page.getByRole("dialog", { name: "Change Sun, Jan 3" });
    await expect(form.getByRole("alert")).toContainText("saved stops");
    await expect(button(page, "Review stops")).toHaveCount(0);
    const date = form.getByLabel("Game date");
    await date.fill("2027-01-04");
    await button(page, "Review stops").click();
    await expect(review(page)).toContainText("40 stops");
    await button(page, "Back").click();
    await date.fill("2027-01-03");
    await button(page, "Try again").click();
    await button(page, "Review stops").click();
    await expect(review(page)).toContainText("20 stops");
    expect(await sent(page)).toEqual([]);
});

test("a changed RTD schedule explains why the host sees fresh spaced stops", async ({
    page,
}) => {
    await open(page, { suggest: "spaced" });
    await page.route(SCHEDULE, async (route) => {
        const schedule = await (await route.fetch()).json();
        schedule.feedVersion += "-new";
        await route.fulfill({ json: schedule });
    });
    await tab(page, "Game");
    await button(page, "Change Sun, Jan 3").click();
    await page.getByLabel("Start time").fill("08:00");
    await button(page, "Review stops").click();
    await expect(review(page)).toContainText("40 stops");
    await expect(review(page)).toContainText("The RTD schedule changed");
    await expect(review(page)).toContainText("stops you added or removed");
    await button(page, "Review change").click();
    await cancel(page);
    await expect(review(page)).toContainText("The RTD schedule changed");
    expect(await sent(page)).toEqual([]);
    expect((await viewOf(page, "b"))?.plan?.days[1].count).toBe(20);
});

test("moving a spaced day to a different date picks fresh stops without a timetable", async ({
    page,
}) => {
    await open(page, { suggest: "spaced", start: UNION });
    await page.route("**/live/times/**", (route) => route.abort());
    await tab(page, "Game");
    await button(page, "Change Sun, Jan 3").click();
    const form = page.getByRole("dialog", { name: "Change Sun, Jan 3" });
    await form.getByLabel("Game date").fill("2027-01-04");
    await button(page, "Review stops").click();
    await expect(review(page)).toContainText("40 stops");
    await button(page, "Review change").click();
    await confirm(page, "Replace Sun, Jan 3 with Mon, Jan 4?", "Save change");
    await expect(days(page)).toContainText("Mon, Jan 4");
    const [saved] = await sent(page);
    if (saved?.type !== "save-day") throw new Error("nothing saved");
    expect(saved.replaces).toBe("2027-01-03");
    expect(saved.day.stopIds).toHaveLength(40);
});

test("an edit made on another phone blocks the stale review", async ({
    page,
}) => {
    await open(page);
    await tab(page, "Game");
    await button(page, "Change Sun, Jan 3").click();
    await button(page, "Review stops").click();
    await review(page).getByRole("button", { name: "Review change" }).click();
    await expect(confirmation(page)).toBeVisible();
    await act(page, "b", {
        type: "remove-day",
        date: "2027-01-03",
        expectedPlanVersion: 0,
    });
    await expect(confirmation(page)).toContainText("nothing was sent");
    await confirmation(page).getByRole("button", { name: "Back" }).click();
    const problem = "Another phone removed Sun, Jan 3.";
    await expect(review(page).getByRole("alert")).toContainText(problem);
    await expect(
        review(page).getByRole("button", { name: "Review change" }),
    ).toBeDisabled();
    await review(page).getByRole("button", { name: "Back" }).click();
    const form = page.getByRole("dialog", { name: "Change Sun, Jan 3" });
    await expect(form.getByRole("alert")).toContainText(problem);
    await form.getByRole("button", { name: "Review stops" }).click();
    await expect(review(page)).toHaveCount(0);
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toHaveCount(0);
    await expect(days(page).getByRole("listitem")).toHaveCount(1);
    expect(await sent(page)).toEqual([]);
});

test("an unrelated edit on another phone keeps the review and needs a new confirmation", async ({
    page,
}) => {
    await open(page, { days: `${TWO_DAYS},2027-01-04` });
    await tab(page, "Game");
    await button(page, "Change Sun, Jan 3").click();
    await page.getByLabel("Start time").fill("08:00");
    await button(page, "Review stops").click();
    await review(page).getByRole("button", { name: "Review change" }).click();
    await act(page, "b", {
        type: "remove-day",
        date: "2027-01-04",
        expectedPlanVersion: 0,
    });
    await expect(confirmation(page)).toContainText("nothing was sent");
    await confirmation(page).getByRole("button", { name: "Back" }).click();
    await review(page).getByRole("button", { name: "Review change" }).click();
    await confirm(page, "Change Sun, Jan 3?", "Save change");
    expect(await sent(page)).toMatchObject([
        { type: "save-day", replaces: "2027-01-03", expectedPlanVersion: 1 },
    ]);
    await expect(days(page)).toContainText(`8 AM – 5 PM · ${SUN_STOPS} stops`);
});

test("Back and Escape close one layer at a time and never reopen a review", async ({
    page,
    isMobile,
}) => {
    await open(page);
    await tab(page, "Game");
    await button(page, "Add a day").click();
    const form = page.getByRole("dialog", { name: "Add a day" });
    await form.getByRole("button", { name: "Review stops" }).click();
    await review(page).getByRole("button", { name: "Review change" }).click();
    await expect(confirmation(page)).toBeVisible();
    await expect(
        confirmation(page).getByRole("button", { name: "Cancel" }),
    ).toBeFocused();

    await page.goBack();
    await expect(confirmation(page)).toHaveCount(0);
    await expect(review(page)).toBeVisible();
    await page.goBack();
    await expect(review(page)).toHaveCount(0);
    await expect(form).toBeVisible();
    await page.goBack();
    await expect(form).toHaveCount(0);
    await expect(button(page, "Add a day")).toBeFocused();

    await button(page, "Add a day").click();
    await form.getByRole("button", { name: "Review stops" }).click();
    await review(page).getByRole("button", { name: "Review change" }).click();
    await cancel(page);
    await expect(review(page)).toBeVisible();
    await page.goBack();
    await expect(form).toBeVisible();
    await page.goBack();
    await expect(form).toHaveCount(0);
    await expect(button(page, "Add a day")).toBeFocused();

    if (isMobile) return;
    await button(page, "Add a day").click();
    await form.getByRole("button", { name: "Review stops" }).click();
    await review(page).getByRole("button", { name: "Review change" }).click();
    await expect(confirmation(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirmation(page)).toHaveCount(0);
    await expect(review(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(review(page)).toHaveCount(0);
    await expect(form).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
});

test("a service check returns to its button and takes its Back steps with it", async ({
    page,
    hasTouch,
}) => {
    const press = (target: Locator) =>
        hasTouch ? target.tap() : target.click();
    await open(page);
    await tab(page, "Game");
    await button(page, "Add a day").click();
    const form = page.getByRole("dialog", { name: "Add a day" });
    await form.getByRole("button", { name: "Review stops" }).click();
    const check = review(page).getByRole("button", { name: "Check service" });
    const service = page.getByRole("dialog", { name: "Check service" });
    const lineW = service
        .getByRole("list", { name: "Lines by frequency" })
        .getByRole("button", { name: /^W / });

    await expect(check).toBeVisible();
    const reviewEntry = await historyEntry(page);
    await press(check);
    await expect(lineW).toBeVisible({ timeout: 20_000 });
    await page.goBack();
    await expect(service).toHaveCount(0);
    await expectFocusStays(check, reviewEntry);

    await press(check);
    await press(lineW);
    await expect(
        service.getByRole("heading", { name: /^W Line/ }),
    ).toBeFocused();
    await press(service.getByRole("button", { name: "Close service check" }));
    await expect(service).toHaveCount(0);
    await expectFocusStays(check, reviewEntry);

    await review(page).getByRole("button", { name: "Review change" }).click();
    await cancel(page);
    await expect(review(page)).toBeVisible();
    await page.goBack();
    await expect(review(page)).toHaveCount(0);
    await expect(form).toBeVisible();
    await page.goBack();
    await expect(form).toHaveCount(0);
    await expect(button(page, "Add a day")).toBeFocused();
    expect(await sent(page)).toEqual([]);
    await page.goBack();
    await expect(page).toHaveURL("about:blank");
});

test("offline phones can't edit days and say why", async ({ page }) => {
    await open(page);
    await tab(page, "Game");
    await page.evaluate(() => window.livePlay?.setConnected(false));
    await expect(days(page)).toContainText("You're offline.");
    for (const name of [
        "Add a day",
        "Change Sun, Jan 3",
        "Remove Sun, Jan 3",
    ]) {
        await expect(button(page, name)).toHaveAttribute(
            "aria-disabled",
            "true",
        );
        await button(page, name).click({ force: true });
    }
    await expect(confirmation(page)).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a full calendar says why it can't grow", async ({ page }) => {
    const full = Array.from(
        { length: 21 },
        (_, i) => `2027-01-${String(i + 3).padStart(2, "0")}`,
    );
    await open(page, { days: full.join() });
    await expect(startDay(page).locator("option")).toHaveCount(21);
    await tab(page, "Game");
    await expect(button(page, "Add a day")).toHaveAttribute(
        "aria-disabled",
        "true",
    );
    await expect(days(page)).toContainText("A game can have up to 21 days.");
});

test("after a swap the other team picks its own day", async ({ page }) => {
    await open(page, { team: "b" });
    await start(page, "2026-12-26");
    await act(page, "a", { type: "lock", stationId: UNION });
    await advance(page, HIDING_MS + 1_000);
    await button(page, "Found").click();
    await confirm(page, "Found Team A?", "Found");
    await tab(page, "Game");
    await expect(days(page)).toContainText("Round 1 used");
    await tab(page, "Play");
    await button(page, "Swap roles").click();
    await confirm(page, "Swap roles?", "Swap roles");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Team B · Hiding",
    );
    await startDay(page).selectOption("2027-01-03");
    await button(page, "Start hiding").click();
    await confirm(page, "Start hiding?", "Start hiding");
    await expect(page.getByRole("banner")).toContainText("Round 2");
    await expect(page.getByRole("banner")).toContainText("Sun, Jan 3");
    await expect(zones(page)).toContainText(SUN_STOPS);
});

const SCREENS = [
    { width: 320, height: 568 },
    { width: 375, height: 667 },
    { width: 568, height: 320 },
    { width: 667, height: 375 },
    { width: 1280, height: 800 },
];

test("the name, Games, Team and the day fit every screen", async ({ page }) => {
    const name = "Grant and Tom's Denver test number twelve";
    await open(page, { name: name.slice(0, 40), now: TUESDAY_NIGHT });
    for (const size of SCREENS) {
        await page.setViewportSize(size);
        const at = `${size.width}x${size.height}`;
        for (const target of [
            button(page, "Games"),
            page.getByRole("button", { name: /^Team A: teammates/ }),
            startDay(page),
            button(page, "Start hiding"),
        ]) {
            if (size.height < 360) await target.scrollIntoViewIfNeeded();
            await expect(target, at).toBeInViewport({ ratio: 1 });
            const box = await target.boundingBox();
            expect(box?.height, at).toBeGreaterThanOrEqual(44);
            expect(box?.width, at).toBeGreaterThanOrEqual(44);
        }
        const banner = page.getByRole("banner");
        await expect(banner.getByText(name.slice(0, 40)), at).toBeVisible();
        const clipped = await banner.evaluate(
            (bar) =>
                [...bar.querySelectorAll("h1, button, [role=timer]")].filter(
                    (el) => el.scrollWidth > el.clientWidth + 1,
                ).length,
        );
        expect(clipped, at).toBe(0);
        const map = await page
            .getByRole("region", { name: "Game map" })
            .boundingBox();
        expect(map?.height, at).toBeGreaterThan(size.height > 400 ? 180 : 200);
        expect(
            await page.evaluate(
                () =>
                    document.documentElement.scrollWidth -
                    document.documentElement.clientWidth,
            ),
            at,
        ).toBe(0);
    }
});

test("day settings stay reachable on every screen", async ({ page }) => {
    await open(page);
    await tab(page, "Game");
    for (const size of SCREENS) {
        await page.setViewportSize(size);
        const at = `${size.width}x${size.height}`;
        for (const name of ["Change Sun, Jan 3", "Remove Sun, Jan 3"]) {
            const target = button(page, name);
            await target.scrollIntoViewIfNeeded();
            const box = await target.boundingBox();
            expect(box?.width, at).toBeGreaterThanOrEqual(44);
            expect(box?.height, at).toBeGreaterThanOrEqual(44);
        }
        await button(page, "Add a day").click();
        const form = page.getByRole("dialog", { name: "Add a day" });
        await expect(form.getByLabel("Game date")).toBeVisible();
        const next = form.getByRole("button", { name: "Review stops" });
        await next.scrollIntoViewIfNeeded();
        await expect(next, at).toBeInViewport({ ratio: 1 });
        expect(
            await form.evaluate((el) => el.scrollWidth - el.clientWidth),
            at,
        ).toBe(0);
        await form.getByRole("button", { name: "Cancel" }).click();
        await expect(form).toHaveCount(0);
    }
});

test("Games opens from old rooms too, which keep their one-step start", async ({
    page,
}) => {
    await page.route("https://tile.openstreetmap.org/**", (route) =>
        route.fulfill({ contentType: "image/png", body: TILE }),
    );
    await page.goto("/?team=a&games=1");
    await expect(page.getByText("Round 1", { exact: true })).toBeVisible();
    await button(page, "Games").click();
    expect(
        await page.evaluate(() => window.livePlay?.reviews.at(-1)?.title),
    ).toBe("games");
    await expect(startDay(page)).toHaveCount(0);
    await tab(page, "Game");
    await expect(days(page)).toHaveCount(0);
    await tab(page, "Play");
    await button(page, "Start hiding").click();
    await page
        .getByRole("dialog")
        .getByRole("button", { name: "Start hiding" })
        .click();
    expect(await sent(page)).toEqual([{ type: "start" }]);
});
