import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { starterSetup } from "@/live/board";
import { type DayRef, type GamePlan, MAX_PLAY_DAYS } from "@/live/plan";
import {
    changedElsewhere,
    dayError,
    dayToStart,
    nextPlayDay,
    outsideHours,
    removeReview,
    saveReview,
    startReview,
} from "@/live/play/days";
import { noticeBetween } from "@/live/play/notices";
import type { TeamView } from "@/live/protocol";
import { parseCatalog } from "@/live/transit";

const catalog = parseCatalog(
    JSON.parse(readFileSync("public-live/live/denver-transit.json", "utf8")),
);

const ref = (date: string, version = 0, change: Partial<DayRef> = {}) => ({
    date,
    startMinute: 600,
    endMinute: 1020,
    key: `${version}-${date}`,
    count: 412,
    ...change,
});
const SATURDAY = ref("2026-12-26");
const SUNDAY = ref("2027-01-03", 0, { count: 1 });
const planOf = (days: DayRef[], current = days[0], version = 0): GamePlan => ({
    template: starterSetup(catalog, "small", days[0].date),
    days,
    version,
    current: { ...current },
});
const plan = planOf([SATURDAY, SUNDAY]);

const viewOf = (view: Partial<TeamView>) =>
    ({
        team: "a",
        role: "hider",
        revision: 3,
        serverNow: 0,
        roundNumber: 2,
        hidingTeam: "a",
        phase: "lobby",
        exchanges: [],
        history: [],
        plan,
        ...view,
    }) as TeamView & { plan: GamePlan };

const at = (time: string) => Date.parse(time);

describe("the day a round starts with", () => {
    test("prefers the team's pick, then today in Denver, then the shown day", () => {
        const sundayNight = at("2027-01-04T05:30:00Z");
        const monday = at("2027-01-04T07:30:00Z");
        expect(dayToStart(plan, undefined, sundayNight)).toBe(SUNDAY);
        expect(dayToStart(plan, "2026-12-26", sundayNight)).toBe(SATURDAY);
        expect(dayToStart(plan, undefined, monday)).toBe(SATURDAY);
        expect(dayToStart(plan, "2026-12-30", monday)).toBe(SATURDAY);
    });

    test("uses new hours for a picked date that someone changed", () => {
        const later = ref("2027-01-03", 1, { startMinute: 720 });
        expect(dayToStart(planOf([SATURDAY, later]), "2027-01-03", 0)).toBe(
            later,
        );
    });

    test.each([
        ["2026-12-26T16:59:59Z", false],
        ["2026-12-26T17:00:00Z", true],
        ["2026-12-26T23:59:59Z", true],
        ["2026-12-27T00:00:00Z", false],
        ["2026-12-25T18:00:00Z", false],
    ])("at %s, being inside the hours is %s", (time, inside) => {
        expect(outsideHours(SATURDAY, at(time)) === null).toBe(inside);
    });

    test("counts the last minute before a midnight end, also in summer time", () => {
        const late = ref("2027-03-14", 0, { startMinute: 0, endMinute: 1440 });
        expect(outsideHours(late, at("2027-03-15T05:59:59Z"))).toBeNull();
        expect(outsideHours(late, at("2027-03-15T06:00:00Z"))).toBe(
            "It's Mon, Mar 15, 12:00 AM in Denver, outside this day's hours. You can still start.",
        );
    });

    test("the confirmation says which day, hours, stops and countdown apply", () => {
        const review = startReview({
            day: SUNDAY,
            shown: SATURDAY,
            now: at("2026-12-23T01:10:00Z"),
            hidingMinutes: 45,
            seekers: "Team B",
        });
        expect(review.title).toBe("Start hiding?");
        expect(review.confirm).toBe("Start hiding");
        expect(review.detail).toContain(
            "Sun, Jan 3 · 10 AM – 5 PM Denver time · 1 stop\n",
        );
        expect(review.detail).toContain("45-minute countdown starts now");
        expect(review.detail).toContain(
            "It's Tue, Dec 22, 6:10 PM in Denver, outside this day's hours.",
        );
        expect(review.detail).toContain(
            "Both maps switch from Sat, Dec 26 to this day's stops.",
        );
    });

    test("the confirmation leaves out warnings that don't apply", () => {
        const { detail } = startReview({
            day: SATURDAY,
            shown: SATURDAY,
            now: at("2026-12-26T18:00:00Z"),
            hidingMinutes: 45,
            seekers: "Team B",
        });
        expect(detail).not.toContain("outside");
        expect(detail).not.toContain("switch");
    });
});

describe("editing the play days", () => {
    const draft = { date: "2027-01-09", start: "10:00", end: "17:00" };

    test("offers the day after the last one with its hours", () => {
        expect(nextPlayDay(plan, catalog)).toEqual({
            date: "2027-01-04",
            startMinute: 600,
            endMinute: 1020,
        });
    });

    test("offers a free date when the last one ends the schedule", () => {
        const last = planOf([ref(catalog.validFrom), ref(catalog.validTo)]);
        const { date } = nextPlayDay(last, catalog);
        expect(date).toBe("2026-09-28");
    });

    test.each([
        ["an open date", {}, undefined],
        ["no date", { date: "" }, "Choose a date."],
        [
            "a date after the schedule",
            { date: "2027-03-28" },
            "The RTD schedule here covers Sep 27, 2026 to Mar 27, 2027. Choose a date in that range.",
        ],
        [
            "a date that is planned",
            { date: "2027-01-03" },
            "Sun, Jan 3 is already planned. Change that day instead.",
        ],
        ["no start", { start: "" }, "Choose a start time."],
        ["no end", { end: "" }, "Choose an end time."],
        [
            "an end before the start",
            { end: "09:00" },
            "The end time must be after the start time.",
        ],
    ])("checks %s", (_, change, error) => {
        expect(dayError(plan, null, { ...draft, ...change }, catalog)).toBe(
            error,
        );
    });

    test("a day may keep its own date but not take another day's", () => {
        const own = { ...draft, date: SATURDAY.date };
        const other = { ...draft, date: SUNDAY.date };
        expect(dayError(plan, SATURDAY, own, catalog)).toBeUndefined();
        expect(dayError(plan, SATURDAY, other, catalog)).toContain(
            "already planned",
        );
    });

    test("notices when another phone changed, removed or filled the days", () => {
        const changed = planOf([ref("2026-12-26", 1), SUNDAY]);
        const full = planOf(
            Array.from({ length: MAX_PLAY_DAYS }, (_, i) =>
                ref(`2027-01-${String(i + 1).padStart(2, "0")}`),
            ),
        );
        expect(changedElsewhere(plan, SATURDAY)).toBeNull();
        expect(changedElsewhere(changed, SUNDAY)).toBeNull();
        expect(changedElsewhere(changed, SATURDAY)).toContain("changed");
        expect(changedElsewhere(planOf([SUNDAY]), SATURDAY)).toContain(
            "removed",
        );
        expect(changedElsewhere(plan, null)).toBeNull();
        expect(changedElsewhere(full, null)).toContain("21 days");
        expect(changedElsewhere(full, full.days[0])).toBeNull();
    });
});

describe("confirming an edit", () => {
    const input = { date: "2027-01-09", startMinute: 540, endMinute: 1440 };

    test("adding a day during a round leaves that round alone", () => {
        const review = saveReview(viewOf({ phase: "seeking" }), null, input, 9);
        expect(review.title).toBe("Add Sat, Jan 9?");
        expect(review.confirm).toBe("Add day");
        expect(review.detail).toContain(
            "Sat, Jan 9 · 9 AM – midnight Denver time · 9 stops\n",
        );
        expect(review.detail).toContain(
            "Round 2 keeps its own day, stops and time. This applies from round 3.",
        );
    });

    test("moving a day names the old and new date and hours", () => {
        const review = saveReview(viewOf({}), SUNDAY, input, 9);
        expect(review.title).toBe("Replace Sun, Jan 3 with Sat, Jan 9?");
        expect(review.confirm).toBe("Save change");
        expect(review.detail).toContain("Before: Sun, Jan 3 · 10 AM – 5 PM");
        expect(review.detail).toContain("when they start round 2");
        expect(review.detail).not.toContain("Both maps");
    });

    test("only a lobby whose first day changes gets another map", () => {
        const earlier = { ...input, date: "2026-12-24" };
        const newMap = "Both maps show Thu, Dec 24 until the round starts.";
        expect(saveReview(viewOf({}), null, earlier, 9).detail).toContain(
            newMap,
        );
        expect(
            saveReview(viewOf({ phase: "finished" }), null, earlier, 9).detail,
        ).not.toContain(newMap);
        expect(removeReview(viewOf({}), SATURDAY).detail).toContain(
            "Both maps show Sun, Jan 3 until the round starts.",
        );
        expect(removeReview(viewOf({}), SUNDAY).detail).not.toContain(
            "Both maps",
        );
    });

    test.each([
        ["10 PM the night before", "2027-01-09T05:00:00Z", "starts"],
        ["midnight as the day begins", "2027-01-09T07:00:00Z", "starts"],
        ["the start time", "2027-01-09T16:00:00Z", "starts"],
        ["a minute after the start", "2027-01-09T16:01:00Z", "ends"],
        ["a minute before midnight", "2027-01-10T06:59:59Z", "ends"],
        ["midnight as the day ends", "2027-01-10T07:00:00Z", null],
    ])("a day that lasts to midnight, removed at %s", (_, time, cut) => {
        const view = viewOf({ expiresAt: at(time) });
        const { warning, confirm } = saveReview(view, null, input, 9);
        expect(confirm).toBe("Add day");
        if (cut) expect(warning).toContain(`before play ${cut} on Sat, Jan 9.`);
        else expect(warning).toBeUndefined();
    });

    test("the warning gives the removal time in Denver, also in summer time", () => {
        const day = { date: "2027-03-20", startMinute: 600, endMinute: 1020 };
        const removed = (time: string) =>
            saveReview(viewOf({ expiresAt: at(time) }), null, day, 9).warning;
        expect(removed("2027-03-20T22:59:59Z")).toBe(
            "This game will be removed Sat, Mar 20, 4:59 PM Denver time, before play ends on Sat, Mar 20. To play then, create a game closer to that day.",
        );
        expect(removed("2027-03-20T23:00:00Z")).toBeUndefined();
    });

    test("a game that doesn't say when it's removed gives no warning", () => {
        const review = saveReview(viewOf({}), null, input, 9);
        expect(review.warning).toBeUndefined();
    });

    test("removing the day in play says the round keeps it", () => {
        const review = removeReview(viewOf({ phase: "hiding" }), SATURDAY);
        expect(review.title).toBe("Remove Sat, Dec 26?");
        expect(review.confirm).toBe("Remove day");
        expect(review.detail).toContain("10 AM – 5 PM Denver time · 412 stops");
        expect(review.detail).toContain("Round 2 keeps its own day");
    });
});

describe("notices about the shown day", () => {
    const onSunday = planOf([SUNDAY], SUNDAY, 1);

    test("a lobby says when its map moved to another day", () => {
        expect(noticeBetween(viewOf({}), viewOf({ plan: onSunday }))).toEqual({
            kind: "day",
        });
        expect(
            noticeBetween(
                viewOf({}),
                viewOf({ plan: planOf([SATURDAY], SATURDAY, 1) }),
            ),
        ).toBeNull();
    });

    test("a start on another day is one notice", () => {
        const started = viewOf({ phase: "hiding", plan: onSunday });
        expect(noticeBetween(viewOf({}), started)).toEqual({ kind: "started" });
    });
});
