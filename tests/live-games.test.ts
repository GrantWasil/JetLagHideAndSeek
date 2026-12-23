import { describe, expect, test, vi } from "vitest";

import { createRequestSchema } from "@/live/api";
import { createBoard } from "@/live/board";
import type { DirectoryPage, Listing } from "@/live/directory";
import { listingId } from "@/live/directory";
import { DirectoryFeed, fetchDirectory } from "@/live/games/directory-feed";
import {
    listGames,
    listingIds,
    noticedInvite,
    phoneGames,
} from "@/live/games/phone-games";
import { reviewRequest } from "@/live/games/review";
import type { PlanInput } from "@/live/plan";
import {
    newCreateRequest,
    noticeFromHash,
    teamInvites,
} from "@/live/session/invite";
import { openStore } from "@/live/session/store";

import { catalog, setup } from "./live-session-fixtures";

function memory(): Storage {
    const data = new Map<string, string>();
    return {
        get length() {
            return data.size;
        },
        clear: () => data.clear(),
        getItem: (key) => data.get(key) ?? null,
        key: (i) => [...data.keys()][i] ?? null,
        removeItem: (key) => void data.delete(key),
        setItem: (key, value) => void data.set(key, value),
    };
}

const newGame = () => {
    const request = newCreateRequest(setup, crypto);
    return { request, gameId: request.gameId, ...teamInvites(request) };
};

const listing = (digit: number, name = `Game ${digit}`): Listing => ({
    listingId: String(digit).repeat(64),
    name,
    status: "waiting",
});

describe("games this phone can open", () => {
    test("rows carry no team link, and unfinished games come first", async () => {
        const store = openStore(memory(), memory());
        const [joined, started, created] = [newGame(), newGame(), newGame()];
        store.saveCreation({ request: started.request, created: false });
        store.saveCreation({
            request: { ...created.request, publicName: "Saturday" },
            created: true,
        });
        store.saveInvite(joined.a, { team: "a", name: "Downtown" });
        const games = phoneGames(store);
        expect(games).toEqual([
            { gameId: created.gameId, stage: "created", name: "Saturday" },
            { gameId: started.gameId, stage: "unconfirmed" },
            {
                gameId: joined.gameId,
                stage: "joined",
                name: "Downtown",
                team: "a",
            },
        ]);
        for (const { request } of [joined, started, created])
            for (const token of Object.values(request.tokens))
                expect(JSON.stringify(games)).not.toContain(token);
    });

    test("a joined game never reappears as an unfinished one", () => {
        const store = openStore(memory(), memory());
        const game = newGame();
        store.saveInvite(game.b, { team: "b" });
        store.saveCreation({ request: game.request, created: true });
        expect(phoneGames(store)).toEqual([
            { gameId: game.gameId, stage: "joined", team: "b" },
        ]);
    });

    test("a listed game this phone holds shows once, with its public status", async () => {
        const store = openStore(memory(), memory());
        const [mine, legacy] = [newGame(), newGame()];
        store.saveInvite(legacy.a);
        store.saveInvite(mine.a, { team: "a" });
        const listed: Listing = {
            listingId: await listingId(mine.gameId),
            name: "Downtown",
            status: "playing",
        };
        const games = phoneGames(store);
        const { phone, others } = listGames(games, await listingIds(games), [
            listing(1),
            listed,
        ]);
        expect(phone).toEqual([
            {
                gameId: mine.gameId,
                stage: "joined",
                team: "a",
                name: "Downtown",
                status: "playing",
            },
            { gameId: legacy.gameId, stage: "joined" },
        ]);
        expect(others).toEqual([listing(1)]);
    });
});

describe("opening an alert", () => {
    const setUp = () => {
        const store = openStore(memory(), memory());
        const add = (alerts: boolean, deviceId = crypto.randomUUID()) => {
            const game = newGame();
            store.saveInvite(game.a, { team: "a" });
            store.savePrefs(game.gameId, "a", { deviceId, alerts });
            return { ...game, deviceId };
        };
        return { store, add };
    };

    test("picks the saved game whose alerts use that device ID", () => {
        const { store, add } = setUp();
        const wanted = add(true);
        add(true);
        expect(noticedInvite(store, wanted.deviceId)).toEqual(wanted.a);
    });

    test("opens nothing when alerts are off, unknown, ambiguous or for the other team", () => {
        const { store, add } = setUp();
        expect(noticedInvite(store, add(false).deviceId)).toBeNull();
        expect(noticedInvite(store, crypto.randomUUID())).toBeNull();

        const shared = add(true);
        add(true, shared.deviceId);
        expect(noticedInvite(store, shared.deviceId)).toBeNull();

        const switched = add(true);
        store.saveInvite(switched.b, { team: "b" });
        expect(noticedInvite(store, switched.deviceId)).toBeNull();

        const left = add(true);
        store.forgetInvite(left.a);
        expect(noticedInvite(store, left.deviceId)).toBeNull();
    });

    test("only a whole device ID counts as a notice", () => {
        const id = crypto.randomUUID();
        expect(noticeFromHash(`#notice=${id}`)).toBe(id);
        for (const hash of [
            "#notice=",
            "#notice",
            `#notice=${id}x`,
            `#notice=${id.toUpperCase()}`,
            `#join=${id}`,
        ])
            expect(noticeFromHash(hash)).toBeNull();
    });
});

describe("the public list", () => {
    type Reply = DirectoryPage | "fail";
    const setUp = (replies: Record<string, Reply>) => {
        const timers: { run: () => void; ms: number }[] = [];
        const asked: (string | null)[] = [];
        const state = { visible: true };
        const feed = new DirectoryFeed({
            page: async (after) => {
                asked.push(after);
                const reply = replies[after ?? "first"];
                if (reply === "fail") throw new Error("offline");
                return reply;
            },
            setTimer(run, ms) {
                const timer = { run, ms };
                timers.push(timer);
                return () => void timers.splice(timers.indexOf(timer), 1);
            },
            visible: () => state.visible,
        });
        const settle = () => new Promise((done) => setTimeout(done));
        return { feed, asked, timers, state, settle, replies };
    };

    test("a refresh keeps every page the player opened", async () => {
        const { feed, asked, settle, replies } = setUp({
            first: { games: [listing(1)], next: "one" },
            one: { games: [listing(2)], next: "two" },
            two: { games: [listing(3)], next: null },
        });
        feed.start();
        await settle();
        expect(feed.getState()).toEqual({
            listings: [listing(1)],
            more: true,
            waiting: false,
            failed: false,
        });
        feed.showMore();
        expect(feed.getState().waiting).toBe(true);
        await settle();
        replies.one = { games: [listing(2, "Renamed")], next: "two" };
        asked.length = 0;
        feed.refresh();
        await settle();
        expect(asked).toEqual([null, "one"]);
        expect(feed.getState()).toMatchObject({
            listings: [listing(1), listing(2, "Renamed")],
            more: true,
        });
    });

    test("a failure keeps the last list, retries sooner or later, and recovers", async () => {
        const { feed, timers, settle, replies } = setUp({ first: "fail" });
        feed.start();
        await settle();
        expect(feed.getState()).toMatchObject({ listings: null, failed: true });
        expect(timers).toHaveLength(1);
        const [first] = timers.splice(0);
        first.run();
        await settle();
        expect(timers[0].ms).toBeGreaterThan(first.ms);

        replies.first = { games: [listing(1)], next: null };
        timers.splice(0)[0].run();
        await settle();
        expect(feed.getState()).toMatchObject({
            listings: [listing(1)],
            failed: false,
        });
        replies.first = "fail";
        feed.reload();
        await settle();
        expect(feed.getState()).toMatchObject({
            listings: [listing(1)],
            failed: true,
            waiting: false,
        });
    });

    test("a hidden page stops asking, and one request runs at a time", async () => {
        const { feed, asked, timers, state, settle } = setUp({
            first: { games: [], next: null },
        });
        feed.start();
        feed.refresh();
        feed.reload();
        state.visible = false;
        await settle();
        expect(asked).toEqual([null]);
        expect(timers).toHaveLength(0);
        state.visible = true;
        feed.refresh();
        await settle();
        expect(timers).toHaveLength(1);
        feed.stop();
        expect(timers).toHaveLength(0);
        feed.refresh();
        expect(asked).toHaveLength(2);
    });

    test("the request sends no credentials, and an unexpected answer is refused", async () => {
        const answers: unknown[] = [
            { games: [listing(1)], next: "a".repeat(64) },
            { games: [{ ...listing(1), team: "a" }], next: null },
        ];
        const fetched = vi.fn<typeof fetch>(async () =>
            Response.json(answers.shift()),
        );
        vi.stubGlobal("fetch", fetched);
        try {
            await expect(fetchDirectory(null)).resolves.toMatchObject({
                next: "a".repeat(64),
            });
            await expect(fetchDirectory("b&c")).rejects.toThrow();
        } finally {
            vi.unstubAllGlobals();
        }
        expect(fetched.mock.calls.map(([url]) => url)).toEqual([
            "/api/directory",
            "/api/directory?after=b%26c",
        ]);
        for (const [, init] of fetched.mock.calls) {
            expect(init).toMatchObject({
                credentials: "omit",
                cache: "no-store",
            });
            expect(init?.headers).toBeUndefined();
        }
    });
});

describe("reviewing a planned game", () => {
    const template = { ...setup, date: "2027-01-02", startStopId: "33727" };
    const hours = { startMinute: 540, endMinute: 1020 };
    const manual: PlanInput = {
        days: [
            { date: "2027-01-03", startMinute: 0, endMinute: 1440 },
            { date: "2027-01-02", ...hours },
        ],
    };
    const publicName = "Downtown test";

    test("the options are stored beside the setup in the exact request", () => {
        const request = newCreateRequest(template, crypto, {
            publicName,
            plan: manual,
        });
        expect(createRequestSchema.parse(request)).toEqual(request);
        expect(request).toMatchObject({
            setup: template,
            publicName,
            plan: manual,
        });
        expect(Object.keys(newCreateRequest(setup, crypto))).toEqual([
            "gameId",
            "tokens",
            "setup",
        ]);
    });

    test("it names what is public and lists each day in order with its hours and stops", () => {
        const request = newCreateRequest(template, crypto, {
            publicName,
            plan: manual,
        });
        const { detail } = reviewRequest(request, "resume", catalog);
        expect(detail).toContain(publicName);
        expect(detail).toContain("Anyone can see this name");
        expect(detail).toMatch(
            /Sat, Jan 2 · 9 AM – 5 PM · \d+ stops\nSun, Jan 3 · midnight – midnight · \d+ stops/,
        );
        expect(detail).toContain("Denver time");
        expect(detail).toContain("Start: Union Station");
        expect(detail).toContain("1-minute hiding period");
        expect(detail).toContain("one invite link for each team");
    });

    test("a suggested day counts only the approved stops, even before the schedule loads", () => {
        const everyStop = createBoard(catalog, template);
        if (!everyStop.ok) throw new Error("the sample day must resolve");
        const stopIds = everyStop.board.stops.slice(0, 2).map(({ id }) => id);
        const plan: PlanInput = {
            days: [{ date: "2027-01-02", ...hours, stopIds }],
            suggestion: { limit: 500, chosenRoutesOnly: false, start: "fixed" },
        };
        const request = newCreateRequest(template, crypto, {
            publicName,
            plan,
        });
        for (const source of [catalog, undefined])
            expect(reviewRequest(request, "resume", source).detail).toContain(
                "9 AM – 5 PM · 2 stops",
            );
    });

    test("a manual day without a schedule claims no count", () => {
        const request = newCreateRequest(template, crypto, {
            publicName,
            plan: manual,
        });
        const { detail } = reviewRequest(request, "resume");
        expect(detail).toContain("9 AM – 5 PM · every eligible stop");
        expect(detail).toContain("Both teams will see the start");
    });

    const review = (days: PlanInput["days"], now?: string) =>
        reviewRequest(
            newCreateRequest({ ...template, date: days[0].date }, crypto, {
                publicName,
                plan: { days },
            }),
            now === undefined ? "resume" : { now: Date.parse(now) },
            catalog,
        );
    const LATE_ON_DEC_21 = "2026-12-22T05:30:00Z";

    test("a new game says its name is fixed and when it would be removed", () => {
        const { detail, warning } = review(manual.days, LATE_ON_DEC_21);
        expect(detail).toMatch(
            /Anyone can see this name .* until the game is removed\. You can’t change the name later\. Joining takes a team link\./,
        );
        expect(detail).toContain(
            "The game is removed 21 days after you create it, about Mon, Jan 11, 10:30 PM Denver time. Playing or changing dates doesn’t add time.",
        );
        expect(warning).toBeUndefined();
    });

    test("the estimate counts 21 full days across the change to summer time", () => {
        const { detail } = review(manual.days, "2027-02-28T22:00:00Z");
        expect(detail).toContain("about Sun, Mar 21, 4:00 PM Denver time");
    });

    test("a new game warns about the days and hours it wouldn't last for", () => {
        const { warning } = review(
            [
                { date: "2027-01-10", ...hours },
                { date: "2027-01-11", startMinute: 1200, endMinute: 1440 },
                { date: "2027-01-20", ...hours },
                { date: "2027-01-16", ...hours },
            ],
            LATE_ON_DEC_21,
        );
        expect(warning).toBe(
            "The game will be removed before play ends on Mon, Jan 11 and before play starts on Sat, Jan 16 and 1 later day. To play then, create a game closer to that day.",
        );
    });

    test("finishing an earlier creation gives no new removal date", () => {
        const { detail, warning } = review([{ date: "2027-02-14", ...hours }]);
        expect(detail).toContain(
            "The game is removed 21 days after it’s created.",
        );
        expect(detail).not.toContain("about");
        expect(warning).toBeUndefined();
    });

    test("a single-day game keeps its original review", () => {
        const { detail } = reviewRequest(
            newCreateRequest(setup, crypto),
            "resume",
            catalog,
        );
        expect(detail).toMatch(/^Small · /);
        expect(detail).toMatch(/\d+ lines · \d+ stops · 0\.25 mi zones/);
        expect(detail).not.toContain("Anyone can see");
    });
});
