import { describe, expect, it } from "vitest";

import {
    directorySchema,
    listingId,
    listingSchema,
    publicNameSchema,
} from "@/live/directory";

const GAME_ID = "0b6f1c2e-6a59-4c1f-9d7e-3a2b1c0d9e8f";
const TOKEN = "q7Zx0Vb3nR-kT2mY8cLw_5HsJ1dPfGe9uAoXiCrBt4E";

describe("public listing", () => {
    it.each([
        ["Sam & Ana's test game"],
        ["Round 2.0: Mines vs. D.U."],
        ["Denver-Hide-and-Seek-Saturday-2027"],
        ["Supercalifragilisticexpialidocious"],
        ["Búsqueda en Denver 🏔️"],
        ["Familia 👨‍👩‍👧"],
        ["بازی قطار دنور"],
        ["x".repeat(40)],
    ])("accepts the name %j as typed", (name) => {
        expect(publicNameSchema.parse(name)).toBe(name);
    });

    it("trims the name before it checks the length", () => {
        expect(publicNameSchema.parse(`  ${"x".repeat(40)}\n`)).toBe(
            "x".repeat(40),
        );
    });

    it.each([
        ["nothing", ""],
        ["only spaces", " \t\u00a0 "],
        ["only invisible letters", "\u3164\u2800\ufe0f"],
        ["only joiners", "\u200d\u200c"],
        ["41 characters", "x".repeat(41)],
        ["a line break", "Denver\ngame"],
        ["a control character", "Denver\u0007"],
        ["a direction override", "Denver \u202egnp.exe"],
        ["an isolate", "\u2066Denver\u2069"],
        ["a zero-width space", "Den\u200bver"],
        ["half a surrogate pair", "Denver \ud83c"],
        ["a team link", `https://denver.example/#join=${GAME_ID}`],
        ["a link with full-width punctuation", "https：／／denver"],
        ["a bare domain", "Join at evil.com now"],
        ["a domain split by a joiner", "evil.\u200dcom"],
        ["a domain with an ideographic dot", "evil。com"],
        ["a www host", "www.denver"],
        ["a game id", GAME_ID],
        ["a cut-off invite", `#join=${GAME_ID}`.slice(0, 40)],
        ["a cut-off token", TOKEN.slice(0, 40)],
        ["a token inside words", `key ${TOKEN.slice(0, 24)}`],
    ])("refuses a name with %s", (_, name) => {
        expect(publicNameSchema.safeParse(name).success).toBe(false);
    });

    it("identifies a game by the SHA-256 of its id only", async () => {
        expect(await listingId(GAME_ID)).toBe(
            "91af5675a517269b034c9c0b57c1cf10c0ca48d89b221cf3ccf8f66ee3dee304",
        );
    });

    it("carries a name and a coarse status and nothing else", async () => {
        const listing = {
            listingId: await listingId(GAME_ID),
            name: "Saturday test",
            status: "waiting",
        };
        for (const status of ["waiting", "playing", "between"]) {
            const games = [{ ...listing, status }];
            const page = { games, next: null };
            expect(directorySchema.parse(page)).toEqual(page);
        }
        expect(
            directorySchema.safeParse({ games: [], next: listing.listingId })
                .success,
        ).toBe(true);
        for (const leaky of [
            { ...listing, status: "hiding" },
            { ...listing, status: "seeking" },
            { ...listing, listingId: GAME_ID },
            { ...listing, name: "evil.com" },
            { ...listing, gameId: GAME_ID },
            { ...listing, updatedAt: 1 },
            { ...listing, date: "2027-01-02" },
        ]) {
            expect(listingSchema.safeParse(leaky).success).toBe(false);
        }
        for (const page of [
            { games: [] },
            { games: [], next: "" },
            { games: [], next: null, total: 0 },
        ]) {
            expect(directorySchema.safeParse(page).success).toBe(false);
        }
    });
});
