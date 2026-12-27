import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { createBoard, type Setup, type Size, starterSetup } from "@/live/board";
import { RulesPage } from "@/live/play/RulesPage";
import { parseCatalog } from "@/live/transit";

const catalog = parseCatalog(
    JSON.parse(readFileSync("public-live/live/denver-transit.json", "utf8")),
);

function boardOf(size: Size, change: Partial<Setup> = {}) {
    const made = createBoard(catalog, {
        ...starterSetup(catalog, size, "2026-12-26"),
        ...change,
    });
    if (!made.ok) throw new Error("board");
    return made.board;
}

const rules = (size: Size, change: Partial<Setup> = {}) =>
    renderToStaticMarkup(
        createElement(RulesPage, { board: boardOf(size, change) }),
    );

const text = (html: string) =>
    html
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();

function section(html: string, id: string) {
    const found = html
        .split("<section")
        .find((part) => part.includes(`aria-labelledby="${id}"`));
    if (!found) throw new Error(`no ${id} section`);
    return text(found);
}

function setting(html: string, label: string) {
    const row = html
        .split("<dt>")
        .find((part) => part.startsWith(`${label}</dt>`));
    if (!row) throw new Error(`no ${label} setting`);
    return text(row.slice(row.indexOf("<dd>"), row.indexOf("</dd>")));
}

describe("rules page", () => {
    test("labels every section with its own heading", () => {
        const html = rules("small");
        const labels = [...html.matchAll(/aria-labelledby="([^"]+)"/g)].map(
            ([, id]) => id,
        );
        const headings = [...html.matchAll(/<h3 id="([^"]+)"/g)].map(
            ([, id]) => id,
        );
        expect(labels).toEqual(headings);
        expect(new Set(headings).size).toBe(headings.length);
        expect(html).toMatch(/<nav[^>]*aria-label="Rules sections"/);
    });

    test("keeps Denver's division and border rulings out of the official rules", () => {
        const html = rules("medium");
        const denver = section(html, "rules-denver");
        expect(denver).toContain("state to county to municipality");
        expect(denver).toContain("Denver skips the state");
        expect(denver).toMatch(/1st division is the county/);
        expect(denver).toMatch(/2nd is the city or town/);
        expect(denver).toMatch(
            /county line or city limit , use only the real parts of it on or inside the game border/,
        );
        expect(denver).toMatch(/incorporated cities and towns/);
        const official = section(html, "rules-official");
        expect(official).not.toMatch(/county|city limit|Denver/i);
        expect(official).toMatch(/within 5 feet/);
        expect(official).toContain("Vol. 1’s Gilded Inquiry");
        expect(official).toContain(
            "subject is missing from the zone or endgame",
        );
    });

    test("shows a standard board as the book's settings", () => {
        const small = rules("small");
        expect(setting(small, "Hiding time")).toBe(
            "30 min Book default 30 min",
        );
        expect(setting(small, "Zone radius")).toBe(
            "0.25 mi Book default 0.25 mi",
        );
        expect(setting(small, "Hiding stops")).toBe(
            "31 Book suggests 30 to 100",
        );
        expect(small).not.toContain("House setting");
        expect(setting(rules("medium"), "Hiding time")).toBe(
            "60 min Book default 60 min",
        );
    });

    test("names each board override and the value it replaces", () => {
        const html = rules("small", { hidingMinutes: 45, radiusMiles: 0.5 });
        expect(setting(html, "Hiding time")).toBe(
            "45 min House setting. Book default 30 min",
        );
        expect(setting(html, "Zone radius")).toBe(
            "0.5 mi House setting. Book default 0.25 mi",
        );
        expect(setting(html, "Map area")).not.toMatch(/House setting/);
    });

    test("flags a stop list outside the suggested size", () => {
        const { stops } = boardOf("small");
        const html = rules("small", {
            excludedStopIds: stops.slice(0, 2).map(({ id }) => id),
        });
        expect(setting(html, "Hiding stops")).toBe(
            "29 Outside the suggested range. Book suggests 30 to 100",
        );
    });

    test("keeps open travel a house rule and finishes on the list", () => {
        const html = rules("small");
        const house = section(html, "rules-house");
        expect(house).toMatch(/Take any RTD route, walk or run/);
        expect(house).toMatch(/must physically reach a stop in the game/);
        expect(section(html, "rules-official")).not.toMatch(/any RTD route/);
    });

    test("mentions zones past the border and the meeting point only when the board has them", () => {
        const plain = section(rules("small"), "rules-house");
        expect(plain).not.toMatch(/the game border|meeting point is/);
        expect(section(rules("medium"), "rules-house")).toMatch(
            /1 hiding zone crosses the game border/,
        );
        expect(
            section(rules("small", { startStopId: "34343" }), "rules-house"),
        ).toMatch(/The meeting point is Union Station/);
    });
});
