import { readFileSync, writeFileSync } from "node:fs";

import {
    type BrowserContext,
    devices,
    expect,
    type Locator,
    type Page,
    test,
} from "@playwright/test";

import type { CreateRequest } from "@/live/api";
import type { Board } from "@/live/board";
import type { DirectoryPage } from "@/live/directory";

const date = "2026-12-26";
const button = (root: Page | Locator, name: string) =>
    root.getByRole("button", { name, exact: true });

async function capture(page: Page, name: string) {
    await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
    writeFileSync(
        test.info().outputPath(`${name}.aria.txt`),
        await page.locator("body").ariaSnapshot(),
    );
}

function stubTiles(context: BrowserContext) {
    return context.route("https://tile.openstreetmap.org/**", (route) =>
        route.fulfill({
            contentType: "image/png",
            body: Buffer.from(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48/4TAAWYAs6Ajxp/AAAAAElFTkSuQmCC",
                "base64",
            ),
        }),
    );
}

test.beforeEach(async ({ context }) => stubTiles(context));

async function visibleStops(panel: Locator) {
    return panel
        .locator(".leaflet-live-stops-pane canvas:visible")
        .evaluateAll((tiles) => {
            const has = { rail: false, bus: false };
            for (const tile of tiles as HTMLCanvasElement[]) {
                const { data } = tile
                    .getContext("2d")!
                    .getImageData(0, 0, tile.width, tile.height);
                for (let i = 0; i < data.length; i += 4) {
                    if (data[i + 3] <= 200) continue;
                    if (data[i] < 40 && data[i + 1] < 60 && data[i + 2] < 80)
                        has.rail = true;
                    if (data[i] < 40 && data[i + 1] < 110 && data[i + 2] > 180)
                        has.bus = true;
                    if (has.rail && has.bus) return has;
                }
            }
            return has;
        });
}

test("check the empty game directory, live build and stop catalog", async ({
    page,
    request,
    baseURL,
}) => {
    const writes: string[] = [];
    page.on("request", (r) => {
        if (r.method() !== "GET") writes.push(r.method());
    });
    const home = await page.goto("/");
    expect(home?.status()).toBe(200);
    expect(await home?.text()).toBe(
        readFileSync("dist-live/index.html", "utf8"),
    );
    expect((await request.get("/api/games")).status()).toBe(405);
    const directory = await request.get("/api/directory");
    expect(directory.status()).toBe(200);
    expect(await directory.json()).toEqual({ games: [], next: null });
    await expect(
        page.getByRole("heading", { name: "Denver Hide & Seek" }),
    ).toBeVisible();
    await expect(
        page.getByText("No games are listed right now."),
    ).toBeVisible();
    await expect(button(page, "Join game")).toBeEnabled();
    await capture(page, "directory");
    await button(page.getByRole("banner"), "Create game").click();
    await expect(button(page, "Suggest stops")).toBeEnabled();
    await expect(page.getByLabel("Game date", { exact: true })).toBeVisible();
    expect(writes).toEqual([]);
    console.log(
        `READY ${baseURL} Denver Hide & Seek, empty directory, setup loaded`,
    );
});

for (const [size, count] of [
    ["Small", 100],
    ["Medium", 500],
] as const) {
    test(`${size} spaced board`, async ({ page, browser, baseURL }) => {
        const name = `Denver ${size} practice`;
        const posts: string[] = [];
        page.on("request", (r) => {
            if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
        });
        await page.goto("/");
        await button(page.getByRole("banner"), "Create game").click();
        await page.getByLabel("Public game name").fill(name);
        await page.getByLabel("Game date", { exact: true }).fill(date);
        await page.getByRole("radio", { name: size, exact: true }).check();
        await button(page, "Suggest stops").click();
        await expect(
            page.getByRole("radio", { name: "Spaced Rail + Bus" }),
        ).toBeChecked();
        await expect(page.getByLabel("Stop limit")).toHaveValue(String(count));
        await button(page, "Find stops").click();
        const apply = button(page, "Use these stops");
        await expect(apply).toBeVisible({ timeout: 45000 });
        await capture(page, "01-proposal");

        await button(
            page.getByRole("region", { name: "Suggested stops" }),
            "Check service",
        ).click();
        const panel = page.getByRole("dialog", { name: "Check service" });
        const w = panel
            .getByRole("list", { name: "Lines by frequency" })
            .getByRole("button", { name: /^W / });
        await expect(w).toBeVisible({ timeout: 20000 });
        const legend = panel.getByRole("list", { name: "Map key" });
        await expect(legend).toContainText(`${count} hiding stops`);
        const both = { rail: true, bus: true };
        await expect.poll(() => visibleStops(panel)).toEqual(both);
        await capture(page, "02-lines");
        await w.click();
        await expect(
            panel.getByRole("heading", { name: /^W Line/ }),
        ).toBeVisible();
        await expect.poll(() => visibleStops(panel)).toEqual(both);
        await capture(page, "03-w-line");
        await button(panel, "All lines").click();
        await panel.getByRole("tab", { name: "Heatmap" }).click();
        await expect(
            panel.locator(".leaflet-live-heat-pane canvas"),
        ).toBeVisible();
        await expect(legend).toContainText(`${count} hiding stops`);
        await expect.poll(() => visibleStops(panel)).toEqual(both);
        await capture(page, "04-heatmap");
        await button(panel, "Close service check").click();
        await apply.click();
        const create = button(page.getByRole("main"), "Create game");
        await create.click();
        const dialog = page.getByRole("alertdialog");
        await expect(dialog).toContainText(`${count} stops`);
        await capture(page, "05-confirm");
        expect(posts).toEqual([]);
        const saved = page.waitForResponse("**/api/games");
        await button(dialog, "Create game").click();
        const response = await saved;
        expect(response.status()).toBe(201);
        const { plan } = response.request().postDataJSON() as CreateRequest;
        expect(plan?.suggestion?.start).toBe("spaced");
        await expect(
            page.getByRole("heading", { name: "Which team are you on?" }),
        ).toBeVisible();
        expect(posts).toEqual(["/api/games"]);
        const team = page.getByRole("region", { name: /Team B/ });
        await button(team, "Show link").click();
        const link = await team
            .getByLabel("Team B link", { exact: true })
            .inputValue();

        const guest = await browser.newPage({
            ...devices["Pixel 7"],
            baseURL,
            timezoneId: "America/Denver",
            reducedMotion: "reduce",
        });
        try {
            await stubTiles(guest.context());
            await expect
                .poll(async () => {
                    const list = await guest.request.get("/api/directory");
                    const { games } = (await list.json()) as DirectoryPage;
                    return games.find((game) => game.name === name)?.status;
                })
                .toBe("waiting");
            await guest.goto("/");
            const row = guest
                .getByRole("region", { name: "Ongoing games" })
                .getByRole("button", { name: new RegExp(`^${name}.*Waiting`) });
            await expect(row).toBeVisible();
            await capture(guest, "06-listed");
            await row.click();
            await guest.getByLabel("Team link", { exact: true }).fill(link);
            const board = guest.waitForResponse(
                `**/api/games/*/board?key=*-${date}`,
            );
            await button(guest, "Open game").click();
            const readback = await board;
            expect(readback.status()).toBe(200);
            const result = (await readback.json()) as Board;
            const submitted = plan?.days[0].stopIds?.sort();
            const received = result.stops.map((stop) => stop.id).sort();
            const proof = {
                created: response.status(),
                board: readback.status(),
                size: result.setup.size,
                date: result.setup.date,
                submitted,
                received,
            };
            writeFileSync(
                test.info().outputPath("board.json"),
                JSON.stringify(proof, null, 2) + "\n",
            );
            expect(result.setup.size).toBe(size.toLowerCase());
            expect(result.setup.date).toBe(date);
            expect(received).toHaveLength(count);
            expect(received).toEqual(submitted);
            expect(new Set(result.stops.map((stop) => stop.mode))).toEqual(
                new Set(["bus", "rail"]),
            );
            await expect(
                guest.getByRole("heading", { name: /Team B.*Seeking/ }),
            ).toBeVisible();
            await expect(guest.getByRole("banner")).toContainText(name);
            await expect(
                guest.getByRole("complementary", { name: "Round" }),
            ).toContainText(`of ${count} zones possible`);
            await capture(guest, "07-team-b");
            console.log(
                `${name} · POST /api/games 201 · Team B received the same ${count} rail and bus stops for ${date}`,
            );
        } finally {
            await guest.close();
        }
    });
}
