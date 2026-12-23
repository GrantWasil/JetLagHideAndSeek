import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import {
    type DayDraft,
    DayFields,
    dayHours,
    draftDay,
    validDay,
} from "@/live/setup/DayFields";

const DRAFT: DayDraft = { date: "2026-12-26", start: "09:00", end: "17:00" };
const DAY = { date: "2026-12-26", startMinute: 540, endMinute: 1020 };

describe("day drafts", () => {
    test.each([
        [DAY, DRAFT],
        [
            { date: "2027-01-03", startMinute: 0, endMinute: 1 },
            { date: "2027-01-03", start: "00:00", end: "00:01" },
        ],
        [
            { date: "2027-01-03", startMinute: 1439, endMinute: 1440 },
            { date: "2027-01-03", start: "23:59", end: "00:00" },
        ],
        [
            { date: "2027-01-03", startMinute: 0, endMinute: 1440 },
            { date: "2027-01-03", start: "00:00", end: "00:00" },
        ],
    ])("opens and saves %o without changing it", (day, draft) => {
        expect(draftDay(day)).toEqual(draft);
        expect(validDay(draft)).toEqual(day);
    });

    test.each<[string, Partial<DayDraft>]>([
        ["no date", { date: "" }],
        ["a date that isn't real", { date: "2027-02-30" }],
        ["no start", { start: "" }],
        ["no end", { end: "" }],
        ["an end before the start", { end: "08:59" }],
        ["an end at the start", { end: "09:00" }],
        ["an hour that isn't real", { end: "24:00" }],
    ])("refuses %s", (_, change) => {
        expect(validDay({ ...DRAFT, ...change })).toBeNull();
    });

    test.each([
        [600, 1020, "10 AM – 5 PM"],
        [690, 785, "11:30 AM – 1:05 PM"],
        [720, 1440, "12 PM – midnight"],
        [0, 5, "12 AM – 12:05 AM"],
    ])("reads minutes %i to %i as %s", (startMinute, endMinute, text) => {
        expect(dayHours({ ...DAY, startMinute, endMinute })).toBe(text);
    });
});

describe("DayFields", () => {
    const show = (props: Partial<ComponentProps<typeof DayFields>> = {}) =>
        renderToStaticMarkup(
            createElement(DayFields, {
                value: DRAFT,
                onChange: () => {},
                min: "2026-12-15",
                max: "2027-05-22",
                index: 1,
                ...props,
            }),
        );
    const inputs = (html: string) => html.match(/<input[^>]*>/g) ?? [];
    const invalid = (html: string) =>
        inputs(html).map((input) => input.includes('aria-invalid="true"'));

    test("keeps the setup date's id, label and help on the primary day", () => {
        const html = show({ primary: true });
        expect(html).toContain('<label for="setup-date">Game date</label>');
        expect(html).toContain(">Start time</label>");
        expect(html).toContain(">End time</label>");
        expect(inputs(html)[0]).toContain('aria-describedby="setup-date-help"');
        expect(html).toContain(
            "Saturday, Dec 26, 2026 schedule. RTD data covers Dec 15, 2026 to May 22, 2027.",
        );
        expect(html).not.toContain("Day 1");
        expect(invalid(html)).toEqual([false, false, false]);
    });

    test("names each field of an extra day after that day", () => {
        const [second, third] = [show({ index: 2 }), show({ index: 3 })];
        for (const [html, day] of [
            [second, "Day 2"],
            [third, "Day 3"],
        ])
            for (const field of ["date", "start time", "end time"])
                expect(html).toContain(`aria-label="${day} ${field}"`);
        const ids = [second, third, show({ primary: true })].flatMap((html) =>
            inputs(html).map((input) => / id="([^"]+)"/.exec(input)?.[1]),
        );
        expect(new Set(ids).size).toBe(9);
    });

    test.each<[string, Partial<DayDraft>, boolean[]]>([
        ["a repeated date", {}, [true, false, false]],
        [
            "a date past the schedule",
            { date: "2027-06-01" },
            [true, false, false],
        ],
        ["a missing start", { start: "" }, [false, true, false]],
        ["an end before the start", { end: "08:00" }, [false, false, true]],
    ])("ties the message to %s", (_, change, expected) => {
        for (const primary of [true, false]) {
            const html = show({
                value: { ...DRAFT, ...change },
                error: "Check this day.",
                primary,
                index: 2,
            });
            expect(invalid(html)).toEqual(expected);
            const described = inputs(html)
                .filter((input) => input.includes('aria-invalid="true"'))
                .map((input) => /aria-describedby="([^"]+)"/.exec(input)?.[1]);
            const message = /<p id="([^"]+)" class="error"[^>]*>([^<]+)/.exec(
                html,
            );
            expect(message?.[2]).toBe("Check this day.");
            expect(described).toEqual([message?.[1]]);
        }
    });
});
