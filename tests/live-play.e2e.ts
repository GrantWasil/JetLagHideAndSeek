import { readFileSync } from "node:fs";

import { expect, type Page, test } from "@playwright/test";

import { SMALL_BOUNDARY } from "@/live/board";
import type { CommandBody } from "@/live/screen";

import {
    expectWholeLine,
    linePath,
    markAt,
    NO_STOP_NEARBY,
    OSAGE,
    pickFromLine,
    spotOf,
    tapPlace,
    W,
} from "./live-line-map";

const TILE = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48/4TAAWYAs6Ajxp/AAAAAElFTkSuQmCC",
    "base64",
);
const STRIPED_STREETS = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><path fill="#fff" d="M0 0h256v256H0z"/><path stroke="#000" stroke-width="256" stroke-dasharray="8" d="M0 128h256"/></svg>`,
);
const UNION = { id: "33727", lat: 39.754338, lng: -105.00214 };
const AURORA = { latitude: 39.7294, longitude: -104.8319, accuracy: 20 };
const HIDING_MS = 30 * 60_000;
const RADIUS_QUESTION = {
    kind: "radius",
    center: { lat: UNION.lat, lng: UNION.lng },
    miles: 2,
} as const;

function fixture(name: string): Buffer {
    return readFileSync(
        new URL(`./live-play-fixtures/${name}`, import.meta.url),
    );
}

function segment(marker: number, payload: Buffer): Buffer {
    const head = Buffer.alloc(4);
    head.writeUInt8(0xff, 0);
    head.writeUInt8(marker, 1);
    head.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([head, payload]);
}

function cameraPhoto(): Buffer {
    const tiff = Buffer.alloc(26);
    tiff.write("MM", 0, "latin1");
    tiff.writeUInt16BE(42, 2);
    tiff.writeUInt32BE(8, 4);
    tiff.writeUInt16BE(1, 8);
    tiff.writeUInt16BE(0x0112, 10);
    tiff.writeUInt16BE(3, 12);
    tiff.writeUInt32BE(1, 14);
    tiff.writeUInt16BE(6, 18);
    tiff.writeUInt32BE(0, 22);
    const exif = Buffer.concat([
        Buffer.from("Exif\0\0", "latin1"),
        tiff,
        Buffer.from("GPSLatitude 39.7392 GPSLongitude -104.9903", "latin1"),
    ]);
    const source = fixture("iphone-15.jpg");
    return Buffer.concat([
        source.subarray(0, 2),
        segment(0xe1, exif),
        segment(0xfe, Buffer.from("Taken at 1701 Wynkoop", "latin1")),
        source.subarray(2),
    ]);
}

function jpegFacts(bytes: Buffer) {
    const markers: number[] = [];
    let width = 0;
    let height = 0;
    let i = 2;
    while (i + 4 <= bytes.length && bytes[i] === 0xff) {
        const marker = bytes[i + 1];
        if (marker === 0xda) break;
        markers.push(marker);
        if (marker >= 0xc0 && marker <= 0xc3) {
            height = bytes.readUInt16BE(i + 5);
            width = bytes.readUInt16BE(i + 7);
        }
        i += 2 + bytes.readUInt16BE(i + 2);
    }
    return { markers, width, height };
}

async function open(
    page: Page,
    team: "a" | "b",
    {
        start,
        size = "small",
        streets = { contentType: "image/png", body: TILE },
    }: {
        start?: string;
        size?: "small" | "medium";
        streets?: { contentType: string; body: Buffer };
    } = {},
): Promise<string[]> {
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
    await page.route("https://tile.openstreetmap.org/**", (route) =>
        route.fulfill(streets),
    );
    const params = new URLSearchParams({ team, size });
    if (start) params.set("start", start);
    await page.goto(`/?${params}`);
    await expect(page.locator(".play")).toBeVisible();
    if (size === "small")
        await expect(page.locator(".play-count strong")).toHaveText("31");
    return outside;
}

async function act(
    page: Page,
    team: "a" | "b",
    body: CommandBody,
    photo?: string,
): Promise<void> {
    const problem = await page.evaluate(
        ([who, command, attached]) =>
            window.livePlay
                ? window.livePlay.act(who, command, attached)
                : "no harness",
        [team, body, photo] as const,
    );
    expect(problem).toBeNull();
}

async function advance(page: Page, ms: number) {
    await page.evaluate((by) => window.livePlay?.advance(by), ms);
}

async function sent(page: Page) {
    return page.evaluate(() => window.livePlay?.sent ?? []);
}

async function reviewCount(page: Page) {
    return page.evaluate(() => window.livePlay?.reviews.length ?? 0);
}

async function confirm(page: Page, title: string | RegExp, verb: string) {
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText(title);
    await dialog.getByRole("button", { name: verb, exact: true }).click();
    await expect(dialog).toBeHidden();
}

async function tab(page: Page, name: string) {
    await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
}

async function seekingWithQuestion(page: Page) {
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1_000);
    await act(page, "b", { type: "ask", question: RADIUS_QUESTION });
}

test("hiders start the round and lock a stop after one review each", async ({
    page,
}) => {
    const outside = await open(page, "a");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Team A · Hiding",
    );
    await expect(page.getByText("Round 1", { exact: true })).toBeVisible();

    const start = page.getByRole("button", { name: "Start hiding" });
    await start.click();
    await page
        .getByRole("dialog")
        .getByRole("button", { name: "Cancel" })
        .click();
    expect(await sent(page)).toEqual([]);

    await start.click();
    await confirm(page, "Start hiding?", "Start hiding");
    await expect(
        page.getByRole("heading", { name: "Choose your hiding stop" }),
    ).toBeVisible();
    await expect(page.getByRole("timer")).toContainText("Hiding ends in");

    const lock = page.getByRole("button", { name: "I'm here" });
    await expect(lock).toHaveAttribute("aria-disabled", "true");
    await expect(
        page.getByText("Choose a stop on the map or in the list first."),
    ).toBeVisible();
    const reviewed = await reviewCount(page);
    await lock.click({ force: true });
    expect(await reviewCount(page)).toBe(reviewed);

    await page.getByLabel("Find your hiding stop").fill("union");
    await page
        .getByRole("button", { name: /^Union Station/ })
        .first()
        .click();
    await lock.click();
    await expect(page.getByRole("dialog")).toContainText(
        "won't see which stop it is",
    );
    await confirm(page, "Hide at Union Station?", "I'm here");

    await expect(page.getByText("Your hiding stop")).toBeVisible();
    await expect(page.getByRole("button", { name: "I'm here" })).toHaveCount(0);
    expect((await sent(page)).map((item) => item.body)).toEqual([
        { type: "start" },
        { type: "lock", stationId: UNION.id },
    ]);
    const seekerView = await page.evaluate(() => window.livePlay?.view("b"));
    expect(seekerView && "lock" in seekerView).toBe(false);
    expect(outside).toEqual([]);
});

for (const timing of ["early", "overdue"]) {
    test(`Move tells the locking hider when seeking resumes after an ${timing} arrival`, async ({
        page,
    }) => {
        await open(page, "a");
        await act(page, "a", { type: "start" });
        await act(page, "a", { type: "lock", stationId: UNION.id });
        await advance(page, HIDING_MS + 1_000);
        await act(page, "a", { type: "move", minutes: 1 });
        await tab(page, "Play");
        const banner = page.locator(".play-notices");
        const warning = page.getByText(/Move time is up/);
        await expect(warning).toHaveCount(0);
        if (timing === "overdue") {
            await advance(page, 61_000);
            await expect(page.getByRole("timer")).toContainText(
                "Awaiting new stop",
            );
            await expect(warning).toContainText("Seeking and scoring resume");
        }
        await page.getByLabel("Find your hiding stop").fill("Evans");
        await page
            .getByRole("button", { name: /^Evans Station/ })
            .first()
            .click();
        await page.getByRole("button", { name: "I'm here" }).click();
        await confirm(page, "Hide at Evans Station?", "I'm here");
        if (timing === "early") {
            await expect(
                page.getByRole("heading", { name: "New stop locked" }),
            ).toBeVisible();
            await expect(banner).not.toContainText("Seeking is back on");
            await advance(page, 61_000);
        }
        await expect(page.getByRole("timer")).toContainText("Seeking for");
        await expect(banner).toContainText("Seeking is back on");
        await expect(warning).toHaveCount(0);
    });
}

test("a short waiting panel leaves the rest of the phone screen for the map", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, "b");
    await act(page, "a", { type: "start" });
    const plan = page.getByRole("button", { name: "Plan questions" });
    await expect(plan).toBeInViewport();
    await page.evaluate(() => document.fonts.ready);
    const map = page.getByRole("region", { name: "Game map" });
    const waiting = await map.evaluate((node) => node.clientHeight);
    await plan.click();
    await expect(
        page.getByRole("button", { name: "Send question" }),
    ).toBeInViewport();
    await expect
        .poll(() => map.evaluate((node) => node.clientHeight))
        .toBeLessThan(waiting);
    await tab(page, "Play");
    await expect
        .poll(() => map.evaluate((node) => node.clientHeight))
        .toBe(waiting);
});

test("seekers try private trials, then send one question when seeking starts", async ({
    page,
}) => {
    const outside = await open(page, "b");
    await act(page, "a", { type: "start" });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Team B · Seeking",
    );
    await expect(
        page.getByRole("heading", { name: "Team A is hiding" }),
    ).toBeVisible();

    await tab(page, "Plan");
    await page.getByRole("textbox", { name: "Distance" }).fill("2");
    await expect(page.locator(".play-question__text")).toHaveText(
        "Are you within 2 mi of Union Station?",
    );
    const inside = page.getByRole("button", { name: /^Inside/ });
    await expect(inside).toContainText("9 zones");
    await expect(page.getByRole("button", { name: /^Outside/ })).toContainText(
        "24 zones",
    );
    await expect(page.getByText("2 zones fit either answer.")).toBeVisible();

    await inside.click();
    await expect(page.locator(".play-count")).toContainText(
        "9 of 31 zones possible",
    );
    await expect(page.locator(".play-count")).toContainText("with trials");
    await page.getByRole("button", { name: "Save trial" }).click();
    await expect(
        page.getByRole("heading", { name: "Saved trials (1)" }),
    ).toBeVisible();

    await page.getByLabel("Show confirmed map").check();
    await expect(page.locator(".play-count strong")).toHaveText("31");
    await page.getByLabel("Show confirmed map").uncheck();
    await expect(page.locator(".play-count strong")).toHaveText("9");

    const send = page.getByRole("button", { name: "Send question" });
    await expect(send).toHaveAttribute("aria-disabled", "true");
    await expect(
        page.getByText("You can send questions once seeking starts."),
    ).toBeVisible();
    await send.click({ force: true });
    expect(await reviewCount(page)).toBe(0);

    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1_000);
    await expect(page.getByText("Seeking has started.")).toBeVisible();
    await expect(page.getByRole("timer")).toContainText("Seeking for");

    await send.click();
    await expect(page.getByRole("dialog")).toContainText(
        "must answer before you can ask another",
    );
    await confirm(page, "Send this question to Team A?", "Send question");
    const asked = (await sent(page)).at(-1);
    expect(asked?.body).toEqual({ type: "ask", question: RADIUS_QUESTION });

    await expect(
        page.getByRole("heading", { name: "Waiting for Team A" }),
    ).toBeVisible();
    await tab(page, "Plan");
    await expect(
        page.getByText("Wait for Team A to answer question 1."),
    ).toBeVisible();
    await expect(
        page.getByRole("button", { name: "Send this question" }),
    ).toHaveCount(0);

    await act(page, "a", {
        type: "answer",
        questionSeq: 1,
        answer: { type: "code", code: "inside", note: "Near a fountain" },
    });
    await expect(page.locator(".play-notices")).toContainText(
        "Team A answered question 1: Inside",
    );
    await page.getByLabel("Show confirmed map").check();
    await expect(page.locator(".play-count")).toContainText(
        "9 of 31 zones possible · 1 answer",
    );
    expect(outside).toEqual([]);
});

test("every question type fits on a narrow phone and the review includes a photo request", async ({
    page,
}) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await open(page, "b");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1000);
    await tab(page, "Plan");
    const types = page.getByRole("radiogroup", { name: "Question type" });
    await expect(types.getByRole("radio")).toHaveCount(6);
    for (const element of [types, page.getByRole("heading", { level: 1 })]) {
        expect(
            await element.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
    }
    await types.getByRole("radio", { name: "Photo or text" }).click();
    await expect(page.locator(".leaflet-tooltip:empty")).toHaveCount(0);
    const text = "What can you see from the platform?";
    await page.getByLabel("Question", { exact: true }).fill(text);
    await page.getByLabel("Ask for a photo").check();
    await page.getByRole("button", { name: "Send question" }).click();
    await expect(page.getByRole("dialog")).toContainText("Photo requested.");
    await confirm(page, "Send this question to Team A?", "Send question");
    expect((await sent(page)).at(-1)?.body).toEqual({
        type: "ask",
        question: { kind: "manual", text, requestPhoto: true },
    });
});

async function pickQuestion(page: Page, group: string, label: RegExp) {
    await page.getByRole("button", { name: "Official questions" }).click();
    await page
        .getByRole("dialog")
        .getByRole("button", { name: group, exact: true })
        .click();
    await page.getByRole("button", { name: label }).click();
}

test("the catalog uses Denver's divisions and sends only the reviewed question", async ({
    page,
}) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await open(page, "b");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1000);
    await tab(page, "Plan");
    await pickQuestion(page, "Matching", /1st.*county/i);
    await expect(page.locator(".play-question__text")).toContainText(
        "same county",
    );
    const same = page.getByRole("button", { name: /^Same/ });
    await expect(same).toContainText("20 zones");
    await same.click();
    await pickQuestion(page, "Matching", /2nd.*city/i);
    await expect(page.locator(".play-question__text")).toContainText(
        "city or unincorporated area",
    );
    await expect(same).toHaveAttribute("aria-pressed", "false");
    await pickQuestion(page, "Measuring", /1st.*border.*Map/);
    const subject = page.getByRole("combobox", { name: "Closer to" });
    await expect(subject).toHaveValue("county-border");
    await expect(page.locator(".play-question__text")).toContainText(/county/i);
    const closer = page.getByRole("button", { name: /^Closer/ });
    await closer.click();
    await pickQuestion(page, "Measuring", /2nd.*border.*Map/);
    await expect(subject).toHaveValue("municipality-border");
    await expect(closer).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".play-question__text")).toContainText(
        /city|town|municipal/i,
    );
    await closer.click();
    const remaining = page.locator(".play-count strong");
    await expect(remaining).not.toHaveText("31");
    const predicted = await remaining.innerText();
    await page.getByRole("button", { name: "Send question" }).click();
    expect(await sent(page)).toEqual([]);
    await confirm(page, "Send this question to Team A?", "Send question");
    expect((await sent(page)).at(-1)?.body).toEqual({
        type: "ask",
        question: {
            kind: "measuring",
            catalogId: "measure-admin-2",
            subject: { type: "municipality-border" },
            at: { lat: UNION.lat, lng: UNION.lng },
        },
    });
    await act(page, "a", {
        type: "answer",
        questionSeq: 1,
        answer: { type: "code", code: "closer" },
    });
    await tab(page, "History");
    await expect(page.locator(".play-count")).toContainText("1 answer");
    await expect(remaining).toHaveText(predicted);
});

test("the count and evidence controls recover together when area data is retried", async ({
    page,
}) => {
    const areas = "**/live/denver-areas.json";
    await page.route(areas, (route) => route.abort());
    await open(page, "b");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1000);
    await act(page, "b", {
        type: "ask",
        question: {
            kind: "measuring",
            catalogId: "measure-admin-2",
            subject: { type: "municipality-border" },
            at: { lat: UNION.lat, lng: UNION.lng },
        },
    });
    await act(page, "a", {
        type: "answer",
        questionSeq: 1,
        answer: { type: "code", code: "closer" },
    });
    await tab(page, "History");
    await expect(page.getByText(/Place data didn.t load/)).toBeVisible();
    const use = page.getByRole("checkbox", { name: /Use on my map/ });
    const header = page.locator(".play-count");
    const count = header.locator("strong");
    await expect(page.locator(".play-exchange")).toContainText(/closer/i);
    await expect(use).toHaveCount(0);
    await expect(header).toContainText("0 answers");
    await expect(count).toHaveText("31");
    await page.unroute(areas);
    await page
        .locator(".play-places-alert")
        .getByRole("button", { name: "Try again" })
        .click();
    await expect(use).toBeChecked();
    await expect(header).toContainText("1 answer");
    await expect(count).not.toHaveText("31");
    await use.uncheck();
    await expect(count).toHaveText("31");
    await expect(header).toContainText("0 answers, 1 ignored");
});

test("missing area data keeps a border question playable by hand", async ({
    page,
}) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.route("**/live/denver-areas.json", (route) => route.abort());
    await open(page, "b");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1000);
    await tab(page, "Plan");
    await expect(page.getByText(/Place data didn.t load/)).toBeVisible();
    await pickQuestion(page, "Measuring", /2nd.*border.*Manual/i);
    const question = page.getByLabel("Question", { exact: true });
    await expect(question).toHaveValue(/(municipal|city)/i);
    await expect(question).toBeInViewport({ ratio: 0.95 });
    await expect(page.getByLabel("Ask for a photo")).not.toBeChecked();
    await expect(
        page.getByRole("group", { name: "Preview an answer" }),
    ).toHaveCount(0);
    await expect(
        page.getByRole("button", { name: "Send question" }),
    ).toHaveAttribute("aria-disabled", "true");
    const edited = (await question.inputValue()).replace("___", "0.5");
    await question.fill(edited);
    await expect(page.locator(".play-question__text")).toHaveText(edited);
    const catalog = page.getByRole("button", { name: "Official questions" });
    await catalog.click();
    await expect(
        page.getByRole("button", { name: "Send question" }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(catalog).toBeFocused();
    await expect(question).toHaveValue(edited);
    await page.getByRole("button", { name: "Send question" }).click();
    expect(await sent(page)).toEqual([]);
    await confirm(page, "Send this question to Team A?", "Send question");
    expect((await sent(page)).at(-1)?.body).toEqual({
        type: "ask",
        question: {
            kind: "manual",
            catalogId: "measure-admin-2",
            text: edited,
        },
    });
    await act(page, "a", {
        type: "answer",
        questionSeq: 1,
        answer: { type: "text", text: "Closer" },
    });
    await tab(page, "History");
    await expect(page.getByText(edited, { exact: true })).toBeVisible();
    await expect(page.locator(".play-count strong")).toHaveText("31");
});

test("Oak Station is farther from a county line and closer to a city limit than Union Station", async ({
    page,
}) => {
    await open(page, "a");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: "34239" });
    await advance(page, HIDING_MS + 1000);
    for (const [type, answer] of [
        ["county-border", "Farther"],
        ["municipality-border", "Closer"],
    ] as const) {
        await act(page, "b", {
            type: "ask",
            question: {
                kind: "measuring",
                at: { lat: UNION.lat, lng: UNION.lng },
                subject: { type },
            },
        });
        await expect(page.getByText(`Suggested: ${answer}.`)).toBeVisible();
        await page.getByRole("button", { name: "Send answer" }).click();
        await confirm(page, /Send your answer to question/, "Send answer");
        expect((await sent(page)).at(-1)?.body).toMatchObject({
            type: "answer",
            answer: { type: "code", code: answer.toLowerCase() },
        });
    }
});

test("Small games explain missing Tentacles and prepare photo requests privately", async ({
    page,
}) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await open(page, "b", { start: UNION.id });
    await tab(page, "Game");
    await page.getByRole("button", { name: "Show on map start" }).click();
    await tab(page, "Plan");
    await page.getByRole("button", { name: "Official questions" }).click();
    const catalog = page.getByRole("dialog", { name: /Official questions/i });
    await catalog.getByRole("button", { name: /^Tentacles/ }).click();
    await expect(catalog).toContainText(/Small/i);
    await expect(catalog.getByRole("button", { name: /museum/i })).toHaveCount(
        0,
    );
    await catalog.getByRole("button", { name: /^Photos/ }).click();
    await expect(catalog.getByRole("button", { name: /grocery/i })).toHaveCount(
        0,
    );
    await catalog.getByRole("button", { name: /tree\b/i }).click();
    await expect(catalog).toBeHidden();
    const question = page.getByLabel("Question", { exact: true });
    await expect(question).toHaveValue(/tree/i);
    await expect(question).toBeInViewport({ ratio: 0.95 });
    await expect(page.getByLabel("Ask for a photo")).toBeChecked();
    await expect(page.locator(".play-question")).toContainText(
        "Photo requested",
    );
    await page.getByRole("button", { name: "Show more map" }).click();
    await pickQuestion(page, "Measuring", /1st.*border/i);
    await expect(
        page.getByRole("button", { name: "Show more of the panel" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(await sent(page)).toEqual([]);
});

test("Medium games offer one-mile Tentacles without dropping downtown museums", async ({
    page,
}) => {
    await open(page, "b", { size: "medium" });
    await tab(page, "Plan");
    await pickQuestion(page, "Tentacles", /museum/i);
    await expect(page.locator(".play-question__text")).toContainText(
        "Within 1 mi of Union Station",
    );
    await page.getByRole("button", { name: "Find stop" }).click();
    await page
        .getByRole("searchbox", { name: "Find a stop for center" })
        .fill("15th St & Cleveland");
    await page
        .getByRole("button", { name: /15th St & Cleveland Pl/ })
        .first()
        .click();
    await expect(page.locator(".play-question")).toContainText(/12|manual/i);
    await expect(
        page.getByRole("group", { name: "Preview an answer" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Ask manually" }).click();
    await expect(page.getByLabel("Question", { exact: true })).toHaveValue(
        /museum within 1 mi/,
    );
    expect(await sent(page)).toEqual([]);
});

test("hiders answer with the suggestion, a note and a photo without camera details", async ({
    page,
    context,
}) => {
    const outside = await open(page, "a");
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation(AURORA);
    await seekingWithQuestion(page);

    const notice = page
        .locator(".play-notices li")
        .filter({ hasText: "New question 1 from Team B." });
    await tab(page, "History");
    await notice.getByRole("button", { name: "Answer" }).click();
    await expect(page.getByRole("tab", { name: /^Play/ })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.getByText("Suggested: Inside.")).toBeVisible();
    await expect(page.getByRole("radio", { name: /^Inside/ })).toBeChecked();

    await page.getByRole("button", { name: "Check with my location" }).click();
    await expect(
        page.getByText(
            "Your GPS position is outside your zone. Choose an answer.",
        ),
    ).toBeVisible();
    await expect(
        page.getByRole("radio", { name: /^Inside/ }),
    ).not.toBeChecked();
    await page.getByRole("button", { name: "Use my zone instead" }).click();
    await expect(page.getByText("Suggested: Inside.")).toBeVisible();

    await page.getByLabel("Note (optional)").fill("By the fountain");
    await page.locator('input[type="file"]').setInputFiles({
        name: "IMG_0001.jpg",
        mimeType: "image/jpeg",
        buffer: cameraPhoto(),
    });
    const preview = page.getByRole("img", { name: "The photo you will send" });
    await expect(preview).toBeVisible();
    await expect(page.locator(".play-photo figcaption")).toContainText(
        "960 × 1280",
    );
    await expect(page.locator(".play-photo figcaption")).toContainText(
        "location and camera details removed",
    );

    await page.getByRole("button", { name: "Send answer" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(
        "Team B will see “Inside” with your note “By the fountain”.",
    );
    await expect(dialog).toContainText("Your photo goes with it.");
    await confirm(page, "Send your answer to question 1?", "Send answer");

    const answer = (await sent(page)).at(-1);
    expect(answer?.body).toEqual({
        type: "answer",
        questionSeq: 1,
        answer: { type: "code", code: "inside", note: "By the fountain" },
    });
    expect(answer?.photoBytes).toBeLessThanOrEqual(480 * 1024);
    expect(JSON.stringify(answer)).not.toMatch(/39\.72|104\.83/);

    const stored = await page.evaluate(
        () => window.livePlay?.photo("1-1") ?? null,
    );
    const bytes = Buffer.from(stored ?? "", "base64");
    const facts = jpegFacts(bytes);
    expect([facts.width, facts.height]).toEqual([960, 1280]);
    expect(
        facts.markers.filter((marker) => marker >= 0xe1 && marker <= 0xef),
    ).toEqual([]);
    expect(facts.markers).not.toContain(0xfe);
    expect(bytes.includes("GPS")).toBe(false);
    expect(bytes.includes("Wynkoop")).toBe(false);

    await expect(
        page.getByRole("heading", { name: "No question waiting" }),
    ).toBeVisible();
    await expect(page.locator(".play-notices")).not.toContainText(
        "answered question 1",
    );
    await tab(page, "History");
    await expect(page.locator(".play-exchange")).toContainText("Inside");
    await expect(page.locator(".play-exchange")).toContainText(
        "By the fountain",
    );
    await page.evaluate(() => {
        if (window.livePlay) window.livePlay.failPhotos = 1;
    });
    await page.getByRole("button", { name: "Show photo" }).click();
    await expect(page.getByText("The photo didn’t load.")).toBeVisible();
    await page.getByRole("button", { name: "Try photo again" }).click();
    const shown = page.locator(".play-exchange img");
    await expect(shown).toBeVisible();
    await expect
        .poll(() => shown.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBe(960);
    expect(outside).toEqual([]);
});

test("a teammate's answer during review clears the unsent answer and keeps trials", async ({
    page,
}) => {
    await open(page, "a");
    await seekingWithQuestion(page);

    await tab(page, "Plan");
    await page.getByRole("button", { name: /^Outside/ }).click();
    await page.getByRole("button", { name: "Save trial" }).click();
    await tab(page, "Play");
    await page.getByRole("radio", { name: /^Outside/ }).check();
    await page.getByLabel("Note (optional)").fill("Draft note");
    await page.getByRole("button", { name: "Send answer" }).click();
    await expect(page.getByRole("dialog")).toContainText(
        "“Outside” with your note “Draft note”",
    );

    await act(page, "a", {
        type: "answer",
        questionSeq: 1,
        answer: { type: "code", code: "inside" },
    });
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.locator(".play-notices")).toContainText(
        "A teammate answered question 1. Your unsent answer was cleared.",
    );
    await expect(
        page.getByRole("heading", { name: "No question waiting" }),
    ).toBeVisible();
    expect(
        (await sent(page)).filter((item) => item.body.type === "answer"),
    ).toEqual([]);
    const view = await page.evaluate(() => window.livePlay?.view("a"));
    expect(view?.exchanges[0]?.reply?.answer).toEqual({
        type: "code",
        code: "inside",
    });
    await expect(page.getByRole("tab", { name: /^Plan/ })).toContainText("1");
});

test("seekers end the round with a catch time, then swap roles", async ({
    page,
}) => {
    await open(page, "b");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 5 * 60_000);
    await expect(page.getByRole("timer")).toContainText(/Seeking for\s*5:0\d/);

    await expect(page.locator(".play-found")).toContainText("within 5 feet");
    await page.getByRole("button", { name: "Found" }).click();
    await expect(page.getByRole("dialog")).toContainText(
        "This ends round 1 for both teams.",
    );
    await confirm(page, "Found Team A?", "Found");
    await expect(page.getByRole("timer")).toContainText(/Found after\s*5:0\d/);
    await expect(page.getByRole("button", { name: "Found" })).toHaveCount(0);

    const ended = await page.evaluate(() => window.livePlay?.view("b"));
    expect(ended?.phase).toBe("finished");
    await advance(page, 60_000);
    await expect(page.getByRole("timer")).toContainText(/Found after\s*5:0\d/);

    await page.getByRole("button", { name: "Swap roles" }).click();
    await expect(page.getByRole("dialog")).toContainText(
        "Round 2 starts with Team B hiding and Team A seeking.",
    );
    await confirm(page, "Swap roles?", "Swap roles");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Team B · Hiding",
    );
    await expect(page.getByText("Round 2", { exact: true })).toBeVisible();
    await expect(
        page.getByRole("button", { name: "Start hiding" }),
    ).toBeVisible();

    await tab(page, "History");
    await expect(
        page.getByRole("heading", { name: "Earlier rounds" }),
    ).toBeVisible();
    await expect(page.locator(".play-tabpanel")).toContainText(
        /found after 5:0\d/i,
    );
});

test("offline and busy phones explain why shared actions wait", async ({
    page,
}) => {
    await open(page, "a");
    await page.evaluate(() => window.livePlay?.setConnected(false));
    const start = page.getByRole("button", { name: "Start hiding" });
    await expect(
        page.getByText(
            "You're offline. Shared actions come back when you reconnect.",
        ),
    ).toBeVisible();
    await expect(start).toHaveAttribute("aria-disabled", "true");
    await start.click({ force: true });
    expect(await reviewCount(page)).toBe(0);

    await page.evaluate(() => window.livePlay?.setConnected(true));
    await start.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(
        page.getByText("Wait for the last action to finish."),
    ).toBeAttached();
    await page
        .getByRole("dialog")
        .getByRole("button", { name: "Cancel" })
        .click();
    await expect(start).not.toHaveAttribute("aria-disabled", "true");
});

test("the panel fits the screen and the clock never repaints the map", async ({
    page,
}) => {
    await page.addInitScript(() => {
        const counts = { draws: 0 };
        Object.assign(window, { mapDraws: counts });
        const clear = CanvasRenderingContext2D.prototype.clearRect;
        CanvasRenderingContext2D.prototype.clearRect = function (...args) {
            counts.draws++;
            return clear.apply(this, args);
        };
    });
    await open(page, "a");
    const viewport = page.viewportSize();
    if (!viewport) throw new Error("no viewport");

    const fits = async (name: string) => {
        const box = await page
            .getByRole("button", { name, exact: true })
            .boundingBox();
        expect(box).not.toBeNull();
        if (!box) return;
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
        expect(box.height).toBeGreaterThanOrEqual(44);
        const overflow = await page.evaluate(
            () =>
                document.documentElement.scrollWidth -
                document.documentElement.clientWidth,
        );
        expect(overflow).toBe(0);
    };
    await fits("Start hiding");
    for (const name of ["Play", "Plan", "History", "Game"]) {
        const box = await page
            .getByRole("tab", { name: new RegExp(`^${name}`) })
            .boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    await act(page, "a", { type: "start" });
    await fits("I'm here");
    const timer = page.getByRole("timer");
    await page.waitForTimeout(1_500);
    const before = await timer.textContent();
    const draws = await page.evaluate(
        () =>
            (window as unknown as { mapDraws: { draws: number } }).mapDraws
                .draws,
    );
    await page.waitForTimeout(3_200);
    expect(await timer.textContent()).not.toBe(before);
    expect(
        await page.evaluate(
            () =>
                (window as unknown as { mapDraws: { draws: number } }).mapDraws
                    .draws,
        ),
    ).toBe(draws);

    await tab(page, "Game");
    await expect(
        page.getByRole("link", { name: /OpenStreetMap contributors/ }),
    ).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
    await expect(page.getByRole("link", { name: /ODbL/ })).toHaveAttribute(
        "href",
        "https://opendatacommons.org/licenses/odbl/1-0/",
    );
});

test("HEIC photos open where the browser can decode them and explain otherwise", async ({
    page,
    browserName,
}) => {
    await open(page, "a");
    await seekingWithQuestion(page);
    await tab(page, "Play");
    await page.locator('input[type="file"]').setInputFiles({
        name: "IMG_0002.HEIC",
        mimeType: "image/heic",
        buffer: fixture("camera.heic"),
    });
    if (browserName === "webkit") {
        await expect(
            page.getByRole("img", { name: "The photo you will send" }),
        ).toBeVisible();
    } else {
        await expect(page.getByRole("alert")).toHaveText(
            "This browser can't open that photo. Take a new one with the camera or choose a JPEG.",
        );
    }
    await expect(
        page.getByRole("button", { name: "Send answer" }),
    ).not.toHaveAttribute("aria-disabled", "true");
});

function mapLabels() {
    const box = (el: Element) => el.getBoundingClientRect();
    const map = box(document.querySelector(".game-map__leaflet") as Element);
    const shown = (el: Element) => {
        const style = getComputedStyle(el);
        const r = box(el);
        return (
            style.visibility !== "hidden" &&
            Number(style.opacity) > 0 &&
            r.width > 0 &&
            r.left < map.right &&
            r.right > map.left &&
            r.top < map.bottom &&
            r.bottom > map.top
        );
    };
    const hit = (a: DOMRect, b: DOMRect) =>
        a.left + 1 < b.right &&
        b.left + 1 < a.right &&
        a.top + 1 < b.bottom &&
        b.top + 1 < a.bottom;
    const labels = [...document.querySelectorAll(".map-label")]
        .filter(shown)
        .map((el) => ({ name: el.textContent ?? "", rect: box(el) }));
    const points = [
        ...document.querySelectorAll(
            ".leaflet-marker-pane path, .start-pin__star",
        ),
    ]
        .filter(shown)
        .map(box);
    const controls = [
        ...document.querySelectorAll(
            ".map-tools .icon-button, .map-badge, .map-retry, .leaflet-control-attribution",
        ),
    ]
        .filter(shown)
        .map((el) => ({
            name: el.getAttribute("aria-label") ?? el.className,
            rect: box(el),
        }));
    const problems: string[] = [];
    labels.forEach(({ name, rect }, i) => {
        if (!name.trim()) problems.push("a blank label");
        if (
            rect.left < map.left - 1 ||
            rect.top < map.top - 1 ||
            rect.right > map.right + 1 ||
            rect.bottom > map.bottom + 1
        )
            problems.push(`${name} is cut off`);
        for (const other of labels.slice(i + 1))
            if (hit(rect, other.rect))
                problems.push(`${name} overlaps ${other.name}`);
        if (points.some((point) => hit(rect, point)))
            problems.push(`${name} covers a point`);
        for (const control of controls)
            if (hit(rect, control.rect))
                problems.push(`${name} covers ${control.name}`);
    });
    return {
        names: labels.map((label) => label.name),
        problems,
        layout: JSON.stringify([
            ...labels.map((label) => label.rect),
            ...points,
        ]),
    };
}

async function settledLabels(page: Page) {
    let last = "";
    let result: ReturnType<typeof mapLabels> | undefined;
    await expect
        .poll(
            async () => {
                result = await page.evaluate(mapLabels);
                const steady = result.layout === last;
                last = result.layout;
                return steady;
            },
            { intervals: [250] },
        )
        .toBe(true);
    if (!result) throw new Error("no map labels measured");
    return result;
}

test("map labels stay clear of each other, points and controls as players zoom, pan and resize", async ({
    page,
}) => {
    await open(page, "b");
    await act(page, "a", { type: "start" });
    await tab(page, "Plan");
    const preview = page.getByRole("group", { name: "Preview an answer" });

    await page.getByRole("radio", { name: "Thermometer", exact: true }).click();
    await expect(preview).toBeVisible();
    let labels = await settledLabels(page);
    expect(labels.problems).toEqual([]);
    expect(labels.names.toSorted()).toEqual(["End", "Start"]);

    await page.getByRole("radio", { name: "Tentacles", exact: true }).click();
    await page.getByRole("textbox", { name: "Distance" }).fill("2");
    await expect(preview).toBeVisible();
    labels = await settledLabels(page);
    expect(labels.problems).toEqual([]);
    expect(labels.names).toContain("Center");
    const overview = labels.names;
    const revealed = new Set<string>();

    for (let zoom = 1; zoom <= 3; zoom++) {
        await page.getByRole("button", { name: "Zoom in" }).click();
        labels = await settledLabels(page);
        expect(labels.problems).toEqual([]);
        for (const name of labels.names)
            if (!overview.includes(name)) revealed.add(name);
    }
    expect(revealed.size).toBeGreaterThan(0);

    const map = await page
        .getByRole("region", { name: "Game map" })
        .boundingBox();
    if (!map) throw new Error("no map");
    const middle = { x: map.x + map.width / 2, y: map.y + map.height / 2 };
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    await page.mouse.move(middle.x - map.width / 3, middle.y + 40, {
        steps: 8,
    });
    await page.mouse.up();
    const zoomed = labels.layout;
    labels = await settledLabels(page);
    expect(labels.layout).not.toBe(zoomed);
    expect(labels.problems).toEqual([]);

    await page.setViewportSize({ width: 320, height: 568 });
    labels = await settledLabels(page);
    expect(labels.problems).toEqual([]);
});

test("the start star keeps clear of clue points, labels and controls on both teams' maps", async ({
    page,
}) => {
    await open(page, "b", { start: UNION.id });
    const star = page.getByRole("img", { name: "Start: Union Station" });
    await expect(star).toBeInViewport({ ratio: 1 });
    let labels = await settledLabels(page);
    expect(labels.problems).toEqual([]);

    await act(page, "a", { type: "start" });
    await tab(page, "Plan");
    await page.getByRole("radio", { name: "Thermometer", exact: true }).click();
    labels = await settledLabels(page);
    expect(labels.problems).toEqual([]);
    expect(labels.names.toSorted()).toEqual(["End", "Start"]);
    await expect(star).toBeInViewport({ ratio: 1 });

    await page.getByRole("radio", { name: "Radius", exact: true }).click();
    for (let zoom = 1; zoom <= 3; zoom++) {
        await page.getByRole("button", { name: "Zoom in" }).click();
        labels = await settledLabels(page);
        expect(labels.problems).toEqual([]);
    }

    await open(page, "a", { start: UNION.id });
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await page.getByRole("tab", { name: "Game" }).click();
    await page.getByRole("button", { name: "Show on map start" }).click();
    await expect(star).toBeInViewport({ ratio: 1 });
    await expect(
        page.getByText("Your hiding stop", { exact: true }),
    ).toHaveCount(0);
    labels = await settledLabels(page);
    expect(labels.problems).toEqual([]);
});

test("blank and long custom place names never leave an empty or cut-off label", async ({
    page,
}) => {
    await open(page, "b");
    await act(page, "a", { type: "start" });
    await tab(page, "Plan");
    await page.getByRole("radio", { name: "Tentacles", exact: true }).click();
    await page.getByLabel("Your own").check();
    const map = page.getByRole("region", { name: "Game map" });
    const box = await map.boundingBox();
    if (!box) throw new Error("no map");
    const names = [
        "   ",
        "The old brick warehouse across from the bike shop on Blake Street",
    ];
    for (const [i, name] of names.entries()) {
        await page.getByRole("button", { name: "Add place" }).click();
        await map.click({
            position: { x: box.width * (0.35 + i * 0.3), y: box.height / 2 },
        });
        await page.getByLabel(`Name of place ${i + 1}`).fill(name);
    }
    const labels = await settledLabels(page);
    expect(labels.problems).toEqual([]);
    expect(labels.names).not.toContain(names[0]);
});

test("a street map that fails after the labels are placed keeps them clear of the retry button", async ({
    page,
}) => {
    let fail = () => {};
    const failing = new Promise<void>((resolve) => (fail = resolve));
    await page.route("https://tile.openstreetmap.org/**", async (route) => {
        await failing;
        await route.abort();
    });
    await page.goto("/?team=b", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".play")).toBeVisible();
    await act(page, "a", { type: "start" });
    await tab(page, "Plan");
    await expect(
        page.getByRole("group", { name: "Preview an answer" }),
    ).toBeVisible();
    const map = page.locator(".game-map__leaflet");
    const box = await map.boundingBox();
    if (!box) throw new Error("no map");
    await map.click({ position: { x: 96, y: box.height - 13 } });
    const pin = page.locator(".leaflet-marker-pane path");
    const labels = await settledLabels(page);
    expect(labels.problems).toEqual([]);
    expect(labels.names).toContain("Center");
    const placed = await pin.boundingBox();

    fail();
    const retry = page.getByRole("button", { name: "Retry street map" });
    await expect(retry).toBeVisible();
    expect((await settledLabels(page)).problems).toEqual([]);
    expect(await pin.boundingBox()).toEqual(placed);

    await page.unroute("https://tile.openstreetmap.org/**");
    await page.route("https://tile.openstreetmap.org/**", (route) =>
        route.fulfill({ contentType: "image/png", body: TILE }),
    );
    await retry.click();
    await expect(retry).toBeHidden();
    expect((await settledLabels(page)).names).toContain("Center");
});

const stopCard = (page: Page) => page.locator(".stop-card");
const gameSearch = (page: Page) =>
    page.getByRole("searchbox", { name: "Find a stop in the game" });

async function findInGame(page: Page, name: string) {
    await tab(page, "Game");
    await gameSearch(page).fill(name);
    await page
        .getByRole("button", { name: new RegExp(`^${name}`) })
        .first()
        .click();
    await expect(stopCard(page)).toBeVisible();
}

test("seekers see a whole line with possible, ruled out and left out stops apart", async ({
    page,
    hasTouch,
}) => {
    const outside = await open(page, "b", { start: "34241" });
    await findInGame(page, "Lakewood-Wadsworth");
    const card = stopCard(page);
    await expect(card).toContainText("12 of 15 stops in the game");
    await expect(card).toContainText("3 left out");
    await expect(card).not.toContainText("ruled out");
    await expectWholeLine(page);
    const star = page.getByRole("img", { name: /^Start: .*Golden Station$/ });
    await expect(star).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(gameSearch(page)).toHaveValue("Lakewood-Wadsworth");
    await expect(
        page.getByRole("button", { name: /^Lakewood-Wadsworth/ }).first(),
    ).toBeFocused();

    await seekingWithQuestion(page);
    await act(page, "a", {
        type: "answer",
        questionSeq: 1,
        answer: { type: "code", code: "inside" },
    });
    await expect(page.locator(".play-count strong")).toHaveText("9");
    await findInGame(page, "Lakewood-Wadsworth");
    await expect(card.locator(".stop-status")).toHaveText(
        "Ruled out by the answers",
    );
    await expect(card).toContainText("12 of 15 stops in the game");
    await expect(card).toContainText("3 left out");
    const [possible, ruledOut] = await card
        .getByRole("list", { name: "Marks on this line" })
        .getByRole("listitem")
        .evaluateAll((items) =>
            items.map((item) => parseInt(item.textContent ?? "")),
        );
    expect(possible).toBeGreaterThan(0);
    expect(possible + ruledOut).toBe(12);
    await expectWholeLine(page);
    expect(await markAt(page, W.garrison)).toBe("hollow");
    expect(await markAt(page, W.redRocks)).toBe("cross");
    await pickFromLine(page, "Red Rocks College Station");
    await expect(card.locator(".stop-status")).toHaveText("Not in this game");
    await expect(page.locator(".play-count strong")).toHaveText("9");

    await tab(page, "Plan");
    await expect(card).toHaveCount(0);
    await expect(linePath(page)).toHaveCount(0);
    await tapPlace(page, hasTouch, W.garrison);
    await expect(page.locator(".play-question__text")).toContainText(
        "Garrison Station",
    );
    await expect(card).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
    expect(outside).toEqual([]);
});

test("hiders can look at a line without changing their pick or missing a question", async ({
    page,
    hasTouch,
}) => {
    await open(page, "a");
    await act(page, "a", { type: "start" });
    await tapPlace(page, hasTouch, W.garrison);
    const picked = page.getByRole("button", {
        name: "I'm here",
        exact: true,
    });
    await expect(picked).not.toHaveAttribute("aria-disabled");
    await expect(stopCard(page)).toHaveCount(0);
    await expect(linePath(page)).toHaveCount(0);

    await findInGame(page, "Lakewood-Wadsworth");
    await expectWholeLine(page);
    await pickFromLine(page, "Jefferson CO Government-Golden Station");
    await expect(stopCard(page).locator(".stop-status")).toHaveText(
        "Not in this game",
    );
    await tapPlace(page, hasTouch, W.lakewood);
    await expect(stopCard(page)).toHaveCount(0);
    await tab(page, "Play");
    await expect(stopCard(page)).toHaveCount(0);
    await picked.click();
    await confirm(page, "Hide at Garrison Station?", "I'm here");

    await tapPlace(page, hasTouch, W.lakewood);
    await expectWholeLine(page);
    await advance(page, HIDING_MS + 1_000);
    await act(page, "b", { type: "ask", question: RADIUS_QUESTION });
    await expect(page.getByRole("tab", { name: /^Play/ })).toContainText(
        "question waiting",
    );
    await page.getByRole("button", { name: "Answer", exact: true }).click();
    await expect(stopCard(page)).toHaveCount(0);
    await expect(
        page.getByRole("button", { name: "Send answer" }),
    ).toBeInViewport();
});

test("the first map tap on an open line in the game only closes it", async ({
    page,
    hasTouch,
}) => {
    await open(page, "b");
    const card = stopCard(page);
    for (const place of [OSAGE, W.garrison, W.golden, NO_STOP_NEARBY]) {
        await findInGame(page, "Lakewood-Wadsworth");
        await expectWholeLine(page);
        await tapPlace(page, hasTouch, place);
        await expect(card).toHaveCount(0);
        await expect(linePath(page)).toHaveCount(0);
        await expect(gameSearch(page)).toHaveValue("Lakewood-Wadsworth");
    }
    expect(await sent(page)).toEqual([]);
});

const INK = [31, 47, 63];
const TINTED_WHITE = [238, 240, 242];
const SHADED_WHITE = [98, 113, 128];
const SPOT = 8;
const CLEAR_OF_BORDER = 20;

interface Spot {
    x: number;
    y: number;
    lightest: number[];
    darkest: number[];
}

type XY = Pick<Spot, "x" | "y">;

const openWithStreets = (page: Page, team: "a" | "b", start?: string) =>
    open(page, team, {
        start,
        streets: { contentType: "image/svg+xml", body: STRIPED_STREETS },
    });

function distanceTo({ x, y }: XY, from: XY, to: XY): number {
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    const along = ((x - from.x) * dx + (y - from.y) * dy) / (dx * dx + dy * dy);
    const t = Math.min(1, Math.max(0, along));
    return Math.hypot(x - from.x - t * dx, y - from.y - t * dy);
}

function isWithin({ x, y }: XY, ring: XY[]): boolean {
    return ring.slice(1).reduce((inside, to, i) => {
        const from = ring[i];
        const crosses =
            from.y > y !== to.y > y &&
            x < from.x + ((y - from.y) * (to.x - from.x)) / (to.y - from.y);
        return crosses ? !inside : inside;
    }, false);
}

async function lookAt(page: Page, points: XY[]): Promise<Spot[]> {
    const image = (await page.screenshot({ scale: "css" })).toString("base64");
    return page.evaluate(
        async ({ image, points, reach }) => {
            const bytes = Uint8Array.from(atob(image), (c) => c.charCodeAt(0));
            const bitmap = await createImageBitmap(new Blob([bytes]));
            const canvas = document.createElement("canvas");
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
            ctx.drawImage(bitmap, 0, 0);
            return points.map(({ x, y }) => {
                const { data } = ctx.getImageData(
                    Math.round(x) - reach,
                    Math.round(y) - reach,
                    reach * 2,
                    reach * 2,
                );
                const pixels = Array.from(
                    { length: data.length / 4 },
                    (_, i) => [...data.subarray(i * 4, i * 4 + 3)],
                ).sort((a, b) => a[0] + a[1] + a[2] - b[0] - b[1] - b[2]);
                return {
                    x,
                    y,
                    darkest: pixels[0],
                    lightest: pixels[pixels.length - 1],
                };
            });
        },
        { image, points, reach: SPOT },
    );
}

async function eachSide(page: Page) {
    const ring: XY[] = [];
    for (const [lng, lat] of SMALL_BOUNDARY)
        ring.push(await spotOf(page, { lat, lng }));
    const { map, covers } = await page.evaluate(() => {
        const box = (element: Element) => {
            const { left, top, right, bottom } =
                element.getBoundingClientRect();
            return { left, top, right, bottom };
        };
        return {
            map: box(document.querySelector(".game-map")!),
            covers: [
                ...document.querySelectorAll(
                    ".map-tools, .map-badge, .leaflet-control, .map-label, .start-pin__star, .leaflet-marker-pane path",
                ),
            ].map(box),
        };
    });
    const inside: XY[] = [];
    const outside: XY[] = [];
    const room = SPOT + 6;
    for (let x = map.left + SPOT; x <= map.right - SPOT; x += 24)
        for (let y = map.top + SPOT; y <= map.bottom - SPOT; y += 24) {
            const covered = covers.some(
                (box) =>
                    x > box.left - room &&
                    x < box.right + room &&
                    y > box.top - room &&
                    y < box.bottom + room,
            );
            const nearBorder = ring
                .slice(1)
                .some(
                    (to, i) =>
                        distanceTo({ x, y }, ring[i], to) < CLEAR_OF_BORDER,
                );
            if (covered || nearBorder) continue;
            (isWithin({ x, y }, ring) ? inside : outside).push({ x, y });
        }
    expect(inside.length, "spots inside the border").toBeGreaterThan(3);
    expect(outside.length, "spots outside the border").toBeGreaterThan(3);
    const spots = await lookAt(page, [...inside, ...outside]);
    return {
        inside: spots.slice(0, inside.length),
        outside: spots.slice(inside.length),
    };
}

const near = (color: number[], wanted: number[]) =>
    color.every((channel, i) => Math.abs(channel - wanted[i]) <= 4);
const showsStreets = ({ lightest, darkest }: Spot) =>
    lightest[1] - darkest[1] > 40;
const isInk = ({ lightest, darkest }: Spot) =>
    near(lightest, INK) && near(darkest, INK);

async function expectShaded(page: Page) {
    await expect(async () => {
        const { inside, outside } = await eachSide(page);
        expect(inside.filter((spot) => !showsStreets(spot))).toEqual([]);
        expect(outside.filter((spot) => !showsStreets(spot))).toEqual([]);
        expect(
            outside.filter(({ lightest }) => !near(lightest, SHADED_WHITE)),
        ).toEqual([]);
        expect(
            inside.some(({ lightest }) => near(lightest, TINTED_WHITE)),
        ).toBe(true);
    }).toPass({ timeout: 15_000 });
}

async function expectOnlyTheGameArea(page: Page) {
    const { inside, outside } = await eachSide(page);
    expect(outside.filter((spot) => !isInk(spot))).toEqual([]);
    expect(inside.filter((spot) => !showsStreets(spot))).toEqual([]);
    expect(inside.some(({ lightest }) => near(lightest, TINTED_WHITE))).toBe(
        true,
    );
}

test("streets outside the border darken before a round, disappear during it and come back with an open line", async ({
    page,
    hasTouch,
}) => {
    await openWithStreets(page, "b", "34241");
    await expectShaded(page);

    await act(page, "a", { type: "start" });
    await expect(page.getByRole("timer")).toContainText("Hiding ends in");
    await expect(() => expectOnlyTheGameArea(page)).toPass();

    await findInGame(page, "Lakewood-Wadsworth");
    await expectWholeLine(page);
    await expect(
        page.getByRole("img", { name: /^Start: .*Golden Station$/ }),
    ).toBeInViewport({ ratio: 1 });
    expect(await markAt(page, W.redRocks)).toBe("cross");
    const [pastBorder] = await lookAt(page, [
        await spotOf(page, NO_STOP_NEARBY),
    ]);
    expect(showsStreets(pastBorder)).toBe(true);
    expect(near(pastBorder.lightest, SHADED_WHITE)).toBe(true);
    await tapPlace(page, hasTouch, W.golden);
    await expect(linePath(page)).toHaveCount(0);
    await expectOnlyTheGameArea(page);

    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1_000);
    await expect(page.getByRole("timer")).toContainText("Seeking for");
    await expect(() => expectOnlyTheGameArea(page)).toPass();

    await act(page, "b", { type: "finish" });
    await expect(page.getByRole("timer")).toContainText("Found after");
    await expectShaded(page);
});

test("streets outside the border stay hidden while the map is dragged, pinched, zoomed and resized", async ({
    page,
}) => {
    await openWithStreets(page, "b");
    await act(page, "a", { type: "start" });
    await expect(() => expectOnlyTheGameArea(page)).toPass();
    const map = await page
        .getByRole("region", { name: "Game map" })
        .boundingBox();
    if (!map) throw new Error("no map");
    const middle = { x: map.x + map.width / 2, y: map.y + map.height / 2 };

    await test.step("mid-drag", async () => {
        await page.mouse.move(middle.x, middle.y);
        await page.mouse.down();
        await page.mouse.move(middle.x - map.width / 3, middle.y + 40, {
            steps: 6,
        });
        await expectOnlyTheGameArea(page);
        await page.mouse.move(middle.x + map.width / 3, middle.y - 40, {
            steps: 6,
        });
        await expectOnlyTheGameArea(page);
        await page.mouse.move(middle.x, middle.y);
        await page.mouse.up();
    });

    await test.step("mid-pinch", async () => {
        const pinch = (type: string, reaches: number[]) =>
            page.locator(".game-map__leaflet").evaluate(
                async (map, { type, x, y, reaches }) => {
                    const touches = reaches.map((reach) => ({
                        clientX: x + reach,
                        clientY: y,
                    }));
                    const event = new Event(type, { bubbles: true });
                    map.dispatchEvent(Object.assign(event, { touches }));
                    await new Promise(requestAnimationFrame);
                },
                { type, ...middle, reaches },
            );
        await pinch("touchstart", [-80, 80]);
        await pinch("touchmove", [-50, 50]);
        await expectOnlyTheGameArea(page);
        await pinch("touchmove", [-110, 110]);
        await expectOnlyTheGameArea(page);
        await pinch("touchend", []);
    });

    await page.getByRole("button", { name: "Show the whole border" }).click();
    await expect(() => expectOnlyTheGameArea(page)).toPass();
    await page.getByRole("button", { name: "Zoom out" }).click();
    await expect(() => expectOnlyTheGameArea(page)).toPass();
    for (const width of [411, 412]) {
        await page.setViewportSize({ width, height: 731 });
        await expect(() => expectOnlyTheGameArea(page)).toPass();
        const { bottom } = await page
            .getByRole("region", { name: "Game map" })
            .evaluate((node) => node.getBoundingClientRect().toJSON());
        const [corner] = await lookAt(page, [
            { x: width - SPOT, y: bottom - 40 },
        ]);
        expect(isInk(corner), `the edge of a ${width}px map`).toBe(true);
    }
});

test("clues and taps outside the border still work while its streets are hidden", async ({
    page,
    hasTouch,
}) => {
    await openWithStreets(page, "b");
    await act(page, "a", { type: "start" });
    await tab(page, "Plan");
    await page.getByRole("textbox", { name: "Distance" }).fill("6");
    await expect(
        page.getByRole("group", { name: "Preview an answer" }),
    ).toBeVisible();
    const sixMilesSouthwest = { lat: 39.6801, lng: -105.0608 };
    await expect(async () => {
        const [clue] = await lookAt(page, [
            await spotOf(page, sixMilesSouthwest),
        ]);
        expect(near(clue.darkest, INK)).toBe(true);
        expect(clue.lightest[1]).toBeGreaterThan(200);
    }).toPass();

    await tapPlace(page, hasTouch, sixMilesSouthwest);
    const tapped = await spotOf(page, sixMilesSouthwest);
    await expect
        .poll(async () => {
            const pin = await page
                .locator(".leaflet-marker-pane path")
                .boundingBox();
            if (!pin) return Infinity;
            return Math.hypot(
                pin.x + pin.width / 2 - tapped.x,
                pin.y + pin.height / 2 - tapped.y,
            );
        })
        .toBeLessThan(3);
});

test("a legal null pays the repeated draw and leaves every stop possible", async ({
    page,
}) => {
    await open(page, "a");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1000);
    for (const type of ["veto", "null"] as const) {
        await act(page, "b", {
            type: "ask",
            question: {
                kind: "manual",
                catalogId: "measure-coast",
                text: "Which team is closer to a coastline?",
            },
        });
        await page.getByText("Other outcomes and cards").click();
        await page
            .getByRole("radio", {
                name: type === "null" ? /^Null answer/ : /^Veto /,
            })
            .check();
        if (type === "null") {
            await expect(
                page.getByText(
                    "On-time answer · Draw 3, keep 1 · 2 separate draws",
                ),
            ).toBeVisible();
        } else {
            await expect(page.getByText(/On-time answer/)).toHaveCount(0);
        }
        await page.getByRole("button", { name: "Send answer" }).click();
        await confirm(page, /Send your answer to question/, "Send answer");
        expect((await sent(page)).at(-1)?.body).toMatchObject({
            answer: { type },
        });
    }
    await tab(page, "History");
    await expect(page.getByText("No draw.", { exact: true })).toBeVisible();
    await expect(
        page.getByText("Draw 3, keep 1 · 2 separate draws"),
    ).toBeVisible();
    await expect(page.locator(".play-count strong")).toHaveText("31");
});

test("Move waits until the Randomize replacement is asked and answered", async ({
    page,
}) => {
    await open(page, "a");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1000);
    const question = {
        kind: "thermometer" as const,
        catalogId: "thermometer-0.5",
        from: { lat: 39.75, lng: -105 },
        to: { lat: 39.74, lng: -105 },
    };
    await act(page, "b", { type: "ask", question });
    await act(page, "a", {
        type: "answer",
        questionSeq: 1,
        answer: { type: "randomize" },
    });
    await expect(page.locator("#play-title")).toHaveText(
        "Waiting for the replacement",
    );
    await page.getByText("Cards that change your zone").click();
    await page.getByLabel("Move time on your card").fill("10");
    const move = page.getByRole("button", { name: "Play Move" });
    await expect(move).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByText(/Wait for the replacement/)).toBeVisible();
    await act(page, "b", {
        type: "ask",
        question: {
            ...question,
            catalogId: "thermometer-3",
            to: { lat: 39.69, lng: -105 },
        },
    });
    await expect(
        page.getByText(/Answer question 2 before you move/),
    ).toBeVisible();
    await act(page, "a", {
        type: "answer",
        questionSeq: 2,
        answer: { type: "code", code: "hotter" },
    });
    await expect(move).toBeEnabled();
    await move.click();
    await expect(page.getByRole("dialog")).toBeVisible();
});

test("an impossible catalog photo earns the normal draw only after the hiders confirm the rule applies", async ({
    page,
}) => {
    await open(page, "a");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1000);
    await act(page, "b", {
        type: "ask",
        question: {
            kind: "manual",
            catalogId: "photo-tree",
            text: "A tree in your zone",
            requestPhoto: true,
        },
    });
    await page.getByLabel("We can’t answer this").check();
    await expect(
        page.getByText(/Check the sheet before drawing/),
    ).toBeVisible();
    await expect(page.getByText(/Draw 1, keep 1/)).toHaveCount(0);
    await page.getByLabel(/The subject is missing/).check();
    await expect(page.getByText(/Draw 1, keep 1/)).toBeVisible();
    await page.getByRole("button", { name: "Send answer" }).click();
    await confirm(page, "Send your answer to question 1?", "Send answer");
    expect((await sent(page)).at(-1)?.body).toEqual({
        type: "answer",
        questionSeq: 1,
        answer: { type: "unable", photoUnavailable: true },
    });
    await tab(page, "History");
    await expect(page.locator(".play-exchange")).toContainText(
        "Draw 1, keep 1",
    );
});

test("a randomized question loads the only unused replacement and releases the original", async ({
    page,
}) => {
    await open(page, "b");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1000);
    const question = {
        kind: "thermometer" as const,
        catalogId: "thermometer-0.5",
        from: { lat: 39.75, lng: -105 },
        to: { lat: 39.74, lng: -105 },
    };
    await act(page, "b", { type: "ask", question });
    await act(page, "a", {
        type: "answer",
        questionSeq: 1,
        answer: { type: "randomize" },
    });
    await tab(page, "Plan");
    await expect(
        page.getByRole("button", { name: "Send question" }),
    ).toHaveAttribute("aria-disabled", "true");
    await page.getByRole("button", { name: "Load replacement" }).click();
    await expect(page.getByText(/Randomize · 3 mi is next/)).toBeVisible();
    await act(page, "b", {
        type: "ask",
        question: {
            ...question,
            catalogId: "thermometer-3",
            to: { lat: 39.69, lng: -105 },
        },
    });
    await act(page, "a", {
        type: "answer",
        questionSeq: 2,
        answer: { type: "code", code: "hotter" },
    });
    await pickQuestion(page, "Thermometer", /^0.5 mi/);
    await expect(
        page.getByText("0.5 mi · Draw 2, keep 1", { exact: true }),
    ).toBeVisible();
});

for (const team of ["a", "b"] as const) {
    test(`Team ${team} can check shared Denver rules, settings and optional rules without leaving the game`, async ({
        page,
    }) => {
        await page.setViewportSize({ width: 320, height: 568 });
        await open(page, team);
        if (team === "b") {
            await act(page, "a", { type: "start" });
            await act(page, "a", { type: "lock", stationId: UNION.id });
            await advance(page, HIDING_MS + 1000);
        }
        await tab(page, "Game");
        const trigger = page.getByRole("button", { name: "Read the rules" });
        await trigger.click();
        const rules = page.getByRole("dialog", { name: "Rules" });
        for (const [section, heading] of [
            ["Official", "Official rules"],
            ["Denver", "Denver changes"],
            ["House", "House rules"],
        ]) {
            await rules
                .getByRole("button", { name: section, exact: true })
                .click();
            await expect(
                rules.getByRole("heading", { name: heading, exact: true }),
            ).toBeInViewport();
        }
        await expect(rules).toContainText("0.25 mi");
        await expect(rules).toContainText("30 min");
        await page.keyboard.press("Escape");
        await expect(trigger).toBeFocused();
        expect(await sent(page)).toEqual([]);
    });
}

test("a card confirmation crossing the deadline leaves the original question open for an answer", async ({
    page,
}) => {
    await open(page, "a");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1000);
    await act(page, "b", {
        type: "ask",
        question: { ...RADIUS_QUESTION, catalogId: "radar-choose" },
    });
    await page.getByText("Other outcomes and cards").click();
    await page.getByRole("radio", { name: /^Veto/ }).check();
    const send = page.getByRole("button", { name: "Send answer" });
    await send.click();
    await advance(page, 5 * 60_000 + 1);
    await confirm(page, /Send your answer to question/, "Send answer");
    await expect(
        page.getByText("The card window closed. Choose an answer."),
    ).toBeVisible();
    await expect(send).toHaveAttribute("aria-disabled", "true");
    const pending = await page.evaluate(
        () => window.livePlay?.view("b").exchanges[0],
    );
    expect(pending?.reply).toBeUndefined();
    await page.getByRole("radio", { name: /^Inside/ }).check();
    await send.click();
    await confirm(page, /Send your answer to question/, "Send answer");
    await tab(page, "History");
    await expect(page.locator(".play-exchange")).toContainText(
        "Late reply · no draw",
    );
});

test("an overdue null reply pauses the clock and earns no cards, even after a swap", async ({
    page,
}) => {
    await open(page, "a");
    await act(page, "a", { type: "start" });
    await act(page, "a", { type: "lock", stationId: UNION.id });
    await advance(page, HIDING_MS + 1000);
    await act(page, "b", {
        type: "ask",
        question: {
            kind: "manual",
            catalogId: "measure-coast",
            text: "Which team is nearer a coastline?",
        },
    });
    await advance(page, 6 * 60_000);
    const clock = page.locator(".play-top__time");
    await expect(clock).toHaveText(/^5:/);
    const frozen = await clock.innerText();
    await advance(page, 2 * 60_000);
    await expect(clock).toHaveText(frozen);
    await page.getByText("Other outcomes and cards").click();
    await expect(page.getByRole("radio", { name: /^Veto/ })).toHaveCount(0);
    await page.getByRole("radio", { name: /^Null answer/ }).check();
    await page.getByRole("button", { name: "Send answer" }).click();
    await confirm(page, /Send your answer to question/, "Send answer");
    await expect(page.getByText(/Late reply · no draw/).first()).toBeVisible();
    await act(page, "b", { type: "finish" });
    await act(page, "a", { type: "swap" });
    await tab(page, "History");
    await page.getByText(/Round 1 · Team A hid/).click();
    await expect(page.locator(".play-exchange")).toContainText(
        "Late reply · no draw",
    );
    await expect(page.locator(".play-exchange")).not.toContainText("Draw 3");
});
