import { readFileSync } from "node:fs";

import { expect, type Page } from "@playwright/test";

export interface Place {
    lat: number;
    lng: number;
}

const { stops } = JSON.parse(
    readFileSync(
        new URL("../public-live/live/denver-transit.json", import.meta.url),
        "utf8",
    ),
) as { stops: [string, string, number, number][] };

function place(id: string): Place {
    const stop = stops.find(([stopId]) => stopId === id);
    if (!stop) throw new Error(`no stop ${id}`);
    return { lat: stop[2], lng: stop[3] };
}

export const W = {
    union: place("33727"),
    lakewood: place("34237"),
    garrison: place("34238"),
    knox: place("34233"),
    federalCenter: place("33741"),
    redRocks: place("34240"),
    golden: place("34241"),
};
export const OSAGE = place("34109");
export const NO_STOP_NEARBY = { lat: 39.76, lng: -105.18 };

export async function spotOf(page: Page, { lat, lng }: Place) {
    return page.locator(".game-map").evaluate(
        (map, [lat, lng]) => {
            const level = [
                ...map.querySelectorAll<HTMLElement>(".leaflet-tile-container"),
            ]
                .filter((level) =>
                    level.querySelector("img.leaflet-tile-loaded"),
                )
                .sort((a, b) => +b.style.zIndex - +a.style.zIndex)[0];
            const tile = level.querySelector<HTMLImageElement>(
                "img.leaflet-tile-loaded",
            )!;
            const [z, x, y] = tile.src.match(/\d+/g)!.map(Number);
            const at = tile.getBoundingClientRect();
            const world = at.width * 2 ** z;
            const north = Math.asinh(Math.tan((lat * Math.PI) / 180));
            return {
                x: at.x + ((lng + 180) / 360) * world - x * at.width,
                y: at.y + ((1 - north / Math.PI) / 2) * world - y * at.height,
            };
        },
        [lat, lng],
    );
}

export async function tapPlace(page: Page, touch: boolean, place: Place) {
    // Chromium reads two taps within about 300 ms as one double tap.
    await page.waitForTimeout(400);
    let spot = await spotOf(page, place);
    await expect
        .poll(
            async () => {
                const last = spot;
                spot = await spotOf(page, place);
                return Math.hypot(spot.x - last.x, spot.y - last.y);
            },
            { intervals: [150] },
        )
        .toBe(0);
    const { x, y } = spot;
    if (touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
}

export async function pickFromLine(page: Page, name: string) {
    const list = page.locator(".line-stops");
    if (!(await list.evaluate((box: HTMLDetailsElement) => box.open)))
        await list.getByText(/^See all/).click();
    await list.getByRole("button", { name }).click();
}

export async function markAt(page: Page, place: Place) {
    const spot = await spotOf(page, place);
    return page.evaluate(({ x, y }) => {
        const tiles = document.querySelectorAll<HTMLCanvasElement>(
            ".leaflet-live-line-stops-pane canvas",
        );
        for (const tile of tiles) {
            const box = tile.getBoundingClientRect();
            if (
                x < box.left ||
                y < box.top ||
                x >= box.right ||
                y >= box.bottom
            )
                continue;
            const scale = tile.width / box.width;
            const read = (dx: number, dy: number) => [
                ...tile
                    .getContext("2d")!
                    .getImageData(
                        Math.round((x + dx - box.left) * scale),
                        Math.round((y + dy - box.top) * scale),
                        1,
                        1,
                    ).data,
            ];
            const dark = ([r, , , a]: number[]) => a > 200 && r < 90;
            const middle = read(0, 0);
            if (middle[3] < 200) return "nothing";
            if (!dark(middle)) return "hollow";
            return dark(read((2.5 * box.width) / 256, 0)) ? "stop" : "cross";
        }
        return "nothing";
    }, spot);
}

function lineBox(map: Element) {
    const frame = map.getBoundingClientRect();
    const covers = [
        ...document.querySelectorAll(
            ".map-tools .icon-button, .map-legend, .map-badge, .map-retry, .leaflet-control-attribution",
        ),
    ].map((cover) => cover.getBoundingClientRect());
    const path = map.querySelector<SVGPathElement>(
        ".leaflet-live-line-pane path",
    );
    const length = path?.getTotalLength() ?? 0;
    if (!path || !length) return { drawn: false, hidden: 0, fills: 0 };
    const toScreen = path.getScreenCTM()!;
    const points = Array.from({ length: 601 }, (_, i) =>
        path.getPointAtLength((length * i) / 600).matrixTransform(toScreen),
    );
    const within = ({ x, y }: DOMPoint, box: DOMRect) =>
        x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    const xs = points.map(({ x }) => x);
    const ys = points.map(({ y }) => y);
    return {
        drawn: true,
        hidden: points.filter(
            (point) =>
                !within(point, frame) ||
                covers.some((cover) => within(point, cover)),
        ).length,
        fills: Math.max(
            (Math.max(...xs) - Math.min(...xs)) / frame.width,
            (Math.max(...ys) - Math.min(...ys)) / frame.height,
        ),
    };
}

export async function expectWholeLine(page: Page) {
    let last = "";
    let line = { drawn: false, hidden: 0, fills: 0 };
    await expect
        .poll(
            async () => {
                line = await page.locator(".game-map").evaluate(lineBox);
                const steady = JSON.stringify(line) === last;
                last = JSON.stringify(line);
                return steady && line.drawn;
            },
            { intervals: [300] },
        )
        .toBe(true);
    expect(line.hidden).toBe(0);
    expect(line.fills).toBeGreaterThan(0.6);
}

export const linePath = (page: Page) =>
    page.locator(".leaflet-live-line-pane path");
