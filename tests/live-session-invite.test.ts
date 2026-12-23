import { describe, expect, test, vi } from "vitest";

import {
    createRequestSchema,
    gameIdSchema,
    type Invite,
    tokenSchema,
} from "@/live/api";
import type { TeamId } from "@/live/protocol";
import {
    inviteFromHash,
    inviteLink,
    newCreateRequest,
    parseInviteText,
    randomId,
    type RandomSource,
    randomToken,
    teamInvites,
} from "@/live/session/invite";
import { rememberTeam } from "@/live/session/operations";
import {
    browserStore,
    type Creation,
    openStore,
    type Store,
} from "@/live/session/store";

import { invites, setup } from "./live-session-fixtures";

const ORIGIN = "https://hide.example";
const { gameId, token } = invites.a;

describe("team links", () => {
    test("a clean invite round-trips through its link", () => {
        const link = inviteLink(ORIGIN, invites.a);
        expect(link).toBe(`${ORIGIN}/#join=${gameId}.${token}`);
        expect(parseInviteText(link, ORIGIN)).toEqual({
            ok: true,
            invite: invites.a,
        });
        expect(parseInviteText(`  #join=${gameId}.${token}\n`, ORIGIN)).toEqual(
            {
                ok: true,
                invite: invites.a,
            },
        );
        expect(parseInviteText(`${gameId}.${token}`, ORIGIN)).toEqual({
            ok: true,
            invite: invites.a,
        });
    });

    test.each([
        ["", "malformed"],
        ["#join=", "malformed"],
        [`#join=${gameId}`, "malformed"],
        [`#join=${gameId}.${token.slice(1)}`, "malformed"],
        [`#join=${gameId.toUpperCase()}.${token}`, "malformed"],
        [`#join=${gameId}.${token.slice(0, -1)}B`, "malformed"],
        [`#join=${gameId}.${token}.extra`, "malformed"],
        [`#join=${gameId}.${token}&team=a`, "malformed"],
    ])("rejects the hash %j", (hash, problem) => {
        expect(inviteFromHash(hash)).toEqual({ ok: false, problem });
    });

    test("pasted links must come from this site's root without a query", () => {
        const hash = `#join=${gameId}.${token}`;
        expect(parseInviteText(`https://evil.example/${hash}`, ORIGIN)).toEqual(
            {
                ok: false,
                problem: "other-site",
            },
        );
        expect(parseInviteText(`${ORIGIN}/play${hash}`, ORIGIN)).toMatchObject({
            ok: false,
        });
        expect(
            parseInviteText(`${ORIGIN}/?token=${token}${hash}`, ORIGIN),
        ).toMatchObject({
            ok: false,
        });
        expect(parseInviteText("javascript:alert(1)", ORIGIN)).toEqual({
            ok: false,
            problem: "other-site",
        });
    });

    test("each team gets its own link from the creation request", () => {
        const request = newCreateRequest(setup, crypto);
        const pair = teamInvites(request);
        expect(pair.a.gameId).toBe(request.gameId);
        expect(pair.a.token).toBe(request.tokens.a);
        expect(pair.b.token).toBe(request.tokens.b);
        expect(pair.a.token).not.toBe(pair.b.token);
    });
});

describe("randomness", () => {
    const fallback: RandomSource = {
        getRandomValues: (array) => crypto.getRandomValues(array),
    };

    test("ids and tokens match the server's formats with or without randomUUID", () => {
        for (let i = 0; i < 200; i++) {
            expect(gameIdSchema.safeParse(randomId(fallback)).success).toBe(
                true,
            );
            expect(gameIdSchema.safeParse(randomId(crypto)).success).toBe(true);
            const value = randomToken(fallback);
            expect(value).toHaveLength(43);
            expect(tokenSchema.safeParse(value).success).toBe(true);
        }
        expect(
            createRequestSchema.safeParse(newCreateRequest(setup, fallback))
                .success,
        ).toBe(true);
    });
});

function memory(): Storage & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
        data,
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

describe("saved links", () => {
    test("a tab keeps its own link while the device remembers the latest", () => {
        const local = memory();
        const first = openStore(local, memory());
        const second = openStore(local, memory());
        first.saveInvite(invites.a);
        second.saveInvite(invites.b);
        expect(first.tabInvite()).toEqual(invites.a);
        expect(second.tabInvite()).toEqual(invites.b);
        expect(openStore(local, memory()).savedInvite()).toEqual(invites.b);
    });

    test("a game being created belongs to the tab that created it", () => {
        const local = memory();
        const creator = openStore(local, memory());
        const player = openStore(local, memory());
        creator.saveInvite(invites.a);
        player.saveInvite(invites.b);
        const creation = {
            request: newCreateRequest(setup, crypto),
            created: true,
        };
        creator.saveCreation(creation);
        expect(creator.tabCreation()).toEqual(creation);
        expect(player.tabCreation()).toBeNull();
        expect(player.tabInvite()).toEqual(invites.b);
        expect(openStore(local, memory()).savedCreation()).toEqual(creation);
        creator.forgetCreation(creation.request.gameId);
        expect(creator.tabCreation()).toBeNull();
        expect(creator.savedCreation()).toBeNull();
    });

    test("joining one game keeps another tab's unshared invitations recoverable", () => {
        const local = memory();
        const creator = openStore(local, memory());
        const another = openStore(local, memory());
        const first = {
            request: newCreateRequest(setup, crypto),
            created: true,
        };
        const second = {
            request: newCreateRequest(setup, crypto),
            created: true,
        };
        creator.saveCreation(first);
        another.saveCreation(second);
        creator.forgetCreation(first.request.gameId);
        expect(creator.tabCreation()).toBeNull();
        expect(another.tabCreation()).toEqual(second);
        expect(openStore(local, null).savedCreation()).toEqual(second);
    });

    test("changing teams retires the old alerts and preserves the new team's settings", () => {
        const store = openStore(memory(), memory());
        const unsubscribe = vi.fn(async () => ({
            ok: true as const,
            value: true as const,
            at: 0,
        }));
        const a = { deviceId: crypto.randomUUID(), name: "A", alerts: true };
        const b = { deviceId: crypto.randomUUID(), name: "B", alerts: true };
        store.saveInvite(invites.a);
        store.savePrefs(gameId, "a", a);
        store.savePrefs(gameId, "b", b);
        rememberTeam(store, { unsubscribe }, invites.a, "a");
        expect(unsubscribe).not.toHaveBeenCalled();
        rememberTeam(store, { unsubscribe }, invites.b, "b");
        expect(unsubscribe).toHaveBeenCalledExactlyOnceWith(
            invites.a,
            a.deviceId,
        );
        expect(store.prefs(gameId, "a")).toEqual({ ...a, alerts: false });
        expect(store.prefs(gameId, "b")).toEqual(b);
        expect(store.savedInvite()).toEqual(invites.b);
    });

    test("an open tab observes alerts turned off on the same phone", () => {
        const local = memory();
        const store = openStore(local, memory());
        const prefs = { deviceId: crypto.randomUUID(), alerts: false };
        const updated = vi.fn();
        const events = new EventTarget();
        vi.stubGlobal("window", events);
        const send = (key: string) =>
            events.dispatchEvent(
                Object.assign(new Event("storage"), {
                    key,
                    storageArea: local,
                }),
            );
        try {
            const stop = store.watchPrefs(gameId, "a", updated);
            store.savePrefs(gameId, "a", prefs);
            send(`denver-live:prefs:${gameId}:b`);
            expect(updated).not.toHaveBeenCalled();
            send(`denver-live:prefs:${gameId}:a`);
            expect(updated).toHaveBeenCalledExactlyOnceWith(prefs);
            stop();
            send(`denver-live:prefs:${gameId}:a`);
            expect(updated).toHaveBeenCalledTimes(1);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    test("leaving forgets only the link that was left", () => {
        const local = memory();
        const tab = memory();
        const first = openStore(local, tab);
        first.saveInvite(invites.a);
        openStore(local, memory()).saveInvite(invites.b);
        first.forgetInvite(invites.a);
        expect(first.tabInvite()).toBeNull();
        expect(first.savedInvite()).toEqual(invites.b);
    });

    test("corrupt or tampered entries are dropped instead of trusted", () => {
        const local = memory();
        local.setItem("denver-live:invite", "{not json");
        local.setItem(
            "denver-live:creation",
            JSON.stringify({ request: { gameId: "x" }, created: true }),
        );
        local.setItem(
            `denver-live:prefs:${gameId}:a`,
            JSON.stringify({ deviceId: "nope", alerts: true }),
        );
        const store = openStore(local, null);
        expect(store.savedInvite()).toBeNull();
        expect(store.savedCreation()).toBeNull();
        expect(store.prefs(gameId, "a")).toBeNull();
        expect(local.data.size).toBe(0);
    });

    test("blocked storage degrades to an in-memory game with a warning flag", () => {
        const throwing = memory();
        throwing.setItem = () => {
            throw new DOMException("blocked", "QuotaExceededError");
        };
        const store = openStore(throwing, null);
        expect(store.saving).toBe(true);
        store.saveInvite(invites.a);
        expect(store.saving).toBe(false);
        expect(store.tabInvite()).toBeNull();
        expect(openStore(null, null).saving).toBe(false);
    });

    test("preferences are scoped to one game and team", () => {
        const store = openStore(memory(), null);
        const prefs = {
            deviceId: "6a1b4c4e-0f43-4c47-9f8d-5d41e2f0c0aa",
            name: "Sam",
            alerts: true,
        };
        store.savePrefs(gameId, "a", prefs);
        expect(store.prefs(gameId, "a")).toEqual(prefs);
        expect(store.prefs(gameId, "b")).toBeNull();
    });
});

const LATEST = "denver-live:invite";
const LATEST_CREATION = "denver-live:creation";
const gameX = invites;
const gameY = teamInvites(newCreateRequest(setup, crypto));
const gameZ = teamInvites(newCreateRequest(setup, crypto));

const newCreation = (created = true) => ({
    request: newCreateRequest(setup, crypto),
    created,
});

function refusing(
    storage: ReturnType<typeof memory>,
    refuse: (key: string) => boolean = () => true,
) {
    const { setItem } = storage;
    storage.setItem = (key, value) => {
        if (refuse(key)) throw new DOMException("Full", "QuotaExceededError");
        setItem(key, value);
    };
    return () => {
        storage.setItem = setItem;
    };
}

const savedInvites = (store: Store) =>
    store.savedGames().map(({ invite }) => invite);

describe("several games on one phone", () => {
    test("tabs in different games each keep their own link and share one list", () => {
        const local = memory();
        const first = openStore(local, memory());
        const second = openStore(local, memory());
        first.saveInvite(gameX.a);
        second.saveInvite(gameY.b);
        first.saveInvite(gameX.a, { team: "a", name: "Saturday" });

        expect(first.tabInvite()).toEqual(gameX.a);
        expect(second.tabInvite()).toEqual(gameY.b);
        const fresh = openStore(local, memory());
        expect(fresh.tabInvite()).toBeNull();
        expect(fresh.savedInvite()).toEqual(gameX.a);
        expect(fresh.savedGames()).toStrictEqual([
            { invite: gameX.a, team: "a", name: "Saturday" },
            { invite: gameY.b },
        ]);
    });

    test("saving a link again keeps the team and game name already known", () => {
        const store = openStore(memory(), memory());
        store.saveInvite(gameX.a, { team: "a", name: "Saturday" });
        store.saveInvite(gameX.a);
        expect(store.savedGames()).toStrictEqual([
            { invite: gameX.a, team: "a", name: "Saturday" },
        ]);
    });

    test("switching teams leaves only the new team's link on the phone", () => {
        const local = memory();
        const store = openStore(local, memory());
        store.saveInvite(gameX.a, { team: "a", name: "Saturday" });
        store.saveInvite(gameY.a);
        store.saveInvite(gameX.b);
        expect(store.savedGames()).toStrictEqual([
            { invite: gameX.b, name: "Saturday" },
            { invite: gameY.a },
        ]);
        expect(JSON.stringify([...local.data])).not.toContain(gameX.a.token);
    });

    test("a storage key never names a team's secret", () => {
        const local = memory();
        const session = memory();
        const store = openStore(local, session);
        const creation = newCreation();
        store.saveInvite(gameX.a);
        store.saveCreation(creation);
        const keys = [...local.data.keys(), ...session.data.keys()].join();
        expect(keys).toContain(gameX.a.gameId);
        for (const secret of [
            gameX.a.token,
            creation.request.tokens.a,
            creation.request.tokens.b,
        ])
            expect(keys).not.toContain(secret);
    });

    test("losing one game leaves the others, and the next most recent opens", () => {
        const local = memory();
        const store = openStore(local, memory());
        store.saveInvite(gameX.a);
        store.saveInvite(gameY.a);
        store.saveInvite(gameZ.a);
        store.forgetInvite(gameZ.a);
        expect(store.tabInvite()).toBeNull();
        expect(store.savedInvite()).toEqual(gameY.a);
        expect(savedInvites(openStore(local, memory()))).toEqual([
            gameY.a,
            gameX.a,
        ]);
    });

    test("a late cleanup cannot remove the team joined since", () => {
        const local = memory();
        const stale = openStore(local, memory());
        stale.saveInvite(gameX.a);
        const current = openStore(local, memory());
        current.saveInvite(gameX.b, { team: "b" });
        current.saveInvite(gameY.a);
        stale.forgetInvite(gameX.a);
        expect(stale.tabInvite()).toBeNull();
        expect(current.savedGames()).toEqual([
            { invite: gameY.a },
            { invite: gameX.b, team: "b" },
        ]);
    });

    test("a tab that reloads does not bring back a game another tab left", () => {
        const local = memory();
        const session = memory();
        const creation = newCreation();
        const left = openStore(local, session);
        left.saveInvite(gameX.a);
        left.saveCreation(creation);
        const other = openStore(local, memory());
        other.forgetInvite(gameX.a);
        other.forgetCreation(creation.request.gameId);
        const reloaded = openStore(local, session);
        expect(reloaded.tabInvite()).toEqual(gameX.a);
        expect(reloaded.savedGames()).toEqual([]);
        expect(reloaded.creations()).toEqual([]);
    });

    test("a damaged entry costs that game only", () => {
        const local = memory();
        const store = openStore(local, memory());
        store.saveInvite(gameX.a);
        store.saveInvite(gameY.a);
        for (const key of local.data.keys())
            if (key.includes(gameX.a.gameId)) local.setItem(key, "{not json");
        expect(savedInvites(store)).toEqual([gameY.a]);
        expect([...local.data.values()]).not.toContain("{not json");
    });

    test("going home clears this tab only", () => {
        const local = memory();
        const store = openStore(local, memory());
        const other = openStore(local, memory());
        const creation = newCreation();
        store.saveInvite(gameX.a);
        store.saveCreation(creation);
        other.saveInvite(gameY.a);
        store.clearTab();
        expect(store.tabInvite()).toBeNull();
        expect(store.tabCreation()).toBeNull();
        expect(savedInvites(store)).toEqual([gameY.a, gameX.a]);
        expect(store.creations()).toEqual([creation]);
        expect(other.tabInvite()).toEqual(gameY.a);
    });
});

describe("unfinished games", () => {
    test("each one stays recoverable until it is resolved", () => {
        const local = memory();
        const store = openStore(local, memory());
        const first = newCreation();
        const second = newCreation(false);
        const third = newCreation();
        for (const creation of [first, second, third])
            store.saveCreation(creation);
        const fresh = openStore(local, memory());
        expect(fresh.creations()).toStrictEqual([third, second, first]);
        fresh.forgetCreation(third.request.gameId);
        expect(fresh.savedCreation()).toEqual(second);
        fresh.saveCreation({ ...second, created: true });
        fresh.forgetCreation(second.request.gameId);
        expect(fresh.savedCreation()).toEqual(first);
        fresh.forgetCreation(first.request.gameId);
        expect(fresh.creations()).toEqual([]);
        expect(fresh.savedCreation()).toBeNull();
    });

    test("a finished creation never goes back to unfinished", () => {
        const local = memory();
        const store = openStore(local, memory());
        const pending = newCreation(false);
        store.saveCreation(pending);
        refusing(local, (key) => key === LATEST_CREATION);
        store.saveCreation({ ...pending, created: true });
        expect(openStore(local, memory()).creations()).toEqual([
            { ...pending, created: true },
        ]);
    });
});

describe("links saved by an earlier version", () => {
    const old = (storage: Storage, invite: Invite) =>
        storage.setItem(LATEST, JSON.stringify(invite));
    const oldCreation = (storage: Storage, creation: Creation) =>
        storage.setItem(LATEST_CREATION, JSON.stringify(creation));

    test("the phone's game and this tab's game both join the list", () => {
        const local = memory();
        const session = memory();
        const inTab = newCreation();
        const onPhone = newCreation(false);
        old(session, gameX.a);
        old(local, gameY.a);
        oldCreation(session, inTab);
        oldCreation(local, onPhone);
        const store = openStore(local, session);
        expect(store.tabInvite()).toEqual(gameX.a);
        expect(store.savedInvite()).toEqual(gameY.a);
        expect(savedInvites(store)).toEqual([gameY.a, gameX.a]);
        expect(store.tabCreation()).toEqual(inTab);
        expect(store.creations()).toEqual([onPhone, inTab]);
    });

    test("opening another game first does not lose them", () => {
        const local = memory();
        const session = memory();
        const inTab = newCreation();
        const onPhone = newCreation();
        const newest = newCreation();
        old(session, gameX.a);
        old(local, gameY.a);
        oldCreation(session, inTab);
        oldCreation(local, onPhone);
        const store = openStore(local, session);
        store.saveInvite(gameZ.a);
        store.saveCreation(newest);
        const fresh = openStore(local, memory());
        expect(savedInvites(fresh)).toEqual([gameZ.a, gameY.a, gameX.a]);
        expect(fresh.creations()).toEqual([newest, onPhone, inTab]);
    });

    test("an old tab cannot replace or outrank what an updated tab saved first", () => {
        const local = memory();
        const updated = openStore(local, memory());
        updated.saveInvite(gameX.b, { team: "b" });
        updated.saveInvite(gameY.a);
        const sameGame = memory();
        old(sameGame, gameX.a);
        const otherGame = memory();
        old(otherGame, gameZ.a);
        expect(openStore(local, sameGame).tabInvite()).toEqual(gameX.a);
        expect(openStore(local, otherGame).tabInvite()).toEqual(gameZ.a);
        expect(updated.savedGames()).toEqual([
            { invite: gameY.a },
            { invite: gameX.b, team: "b" },
            { invite: gameZ.a },
        ]);
    });

    test("an old tab's resolved game does not return both team links", () => {
        const local = memory();
        const session = memory();
        const creation = newCreation();
        const team = teamInvites(creation.request);
        oldCreation(session, creation);
        old(local, team.a);
        const store = openStore(local, session);
        expect(store.tabCreation()).toEqual(creation);
        expect(store.creations()).toEqual([]);
        expect(JSON.stringify([...local.data])).not.toContain(team.b.token);
    });

    test("an old tab still in use updates the list with its newer choice", () => {
        const local = memory();
        const store = openStore(local, memory());
        const creation = newCreation();
        const team = teamInvites(creation.request);
        store.saveCreation({ ...creation, created: false });
        oldCreation(local, creation);
        expect(store.creations()).toEqual([creation]);
        store.saveInvite(gameX.a, { team: "a", name: "Saturday" });
        old(local, gameX.b);
        expect(store.savedGames()).toEqual([
            { invite: gameX.b, name: "Saturday" },
        ]);
        old(local, team.a);
        local.removeItem(LATEST_CREATION);
        expect(store.savedInvite()).toEqual(team.a);
        expect(store.creations()).toEqual([]);
    });

    test("an old tab can still read the latest link and creation", () => {
        const local = memory();
        const store = openStore(local, memory());
        const creation = newCreation();
        store.saveInvite(gameX.a, { team: "a", name: "Saturday" });
        store.saveCreation(creation);
        expect(JSON.parse(local.getItem(LATEST) ?? "")).toStrictEqual(gameX.a);
        expect(JSON.parse(local.getItem(LATEST_CREATION) ?? "")).toStrictEqual(
            creation,
        );
    });
});

describe("storage the browser refuses", () => {
    test("the open page still lists its games, settings and unfinished games", () => {
        const throwing = memory();
        refusing(throwing);
        for (const local of [null, throwing]) {
            const store = openStore(local, null);
            const prefs = { deviceId: crypto.randomUUID(), alerts: true };
            const creation = newCreation();
            store.saveInvite(gameX.a, { team: "a" });
            store.saveInvite(gameY.a);
            store.saveCreation(creation);
            store.savePrefs(gameId, "a", prefs);
            expect(store.saving).toBe(false);
            expect(store.savedGames()).toEqual([
                { invite: gameY.a },
                { invite: gameX.a, team: "a" },
            ]);
            expect(store.creations()).toEqual([creation]);
            expect(store.prefs(gameId, "a")).toEqual(prefs);
            store.forgetInvite(gameY.a);
            store.forgetCreation(creation.request.gameId);
            expect(store.savedInvite()).toEqual(gameX.a);
            expect(store.creations()).toEqual([]);
        }
    });

    test("a full phone never keeps the old team's link after a switch", () => {
        const local = memory();
        const store = openStore(local, memory());
        store.saveInvite(gameX.a);
        refusing(local);
        store.saveInvite(gameX.b);
        expect(store.saving).toBe(false);
        expect(savedInvites(store)).toEqual([gameX.b]);
        expect(openStore(local, memory()).savedGames()).toEqual([]);
    });

    test("a full phone keeps the games it saved earlier", () => {
        const local = memory();
        openStore(local, memory()).saveInvite(gameX.a);
        refusing(local);
        const store = openStore(local, memory());
        store.saveInvite(gameX.a, { team: "a" });
        store.saveInvite(gameY.a);
        expect(savedInvites(store)).toEqual([gameY.a, gameX.a]);
        expect(savedInvites(openStore(local, memory()))).toEqual([gameX.a]);
    });

    test("a phone that is full when the page opens still has its games", () => {
        const localStorage = memory();
        const sessionStorage = memory();
        openStore(localStorage, sessionStorage).saveInvite(gameX.a);
        refusing(localStorage);
        refusing(sessionStorage);
        vi.stubGlobal("window", { localStorage, sessionStorage });
        try {
            const store = browserStore();
            expect(store.tabInvite()).toEqual(gameX.a);
            expect(savedInvites(store)).toEqual([gameX.a]);
            store.saveInvite(gameX.b);
            expect(store.saving).toBe(false);
            expect(JSON.stringify([...localStorage.data])).not.toContain(
                gameX.a.token,
            );
        } finally {
            vi.unstubAllGlobals();
        }
    });

    test("a browser that blocks storage opens an unsaved game", () => {
        const blocked = () => {
            throw new DOMException("Disabled", "SecurityError");
        };
        vi.stubGlobal(
            "window",
            Object.defineProperties(
                {},
                {
                    localStorage: { get: blocked },
                    sessionStorage: { get: blocked },
                },
            ),
        );
        try {
            const store = browserStore();
            expect(store.saving).toBe(false);
            store.saveInvite(gameX.a);
            expect(savedInvites(store)).toEqual([gameX.a]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    test("a link only this tab holds is saved once there is room", () => {
        const local = memory();
        const session = memory();
        session.setItem(LATEST, JSON.stringify(gameX.a));
        const allow = refusing(local);
        expect(savedInvites(openStore(local, session))).toEqual([gameX.a]);
        allow();
        openStore(local, session);
        expect(savedInvites(openStore(local, memory()))).toEqual([gameX.a]);
    });

    test("another tab's later save replaces what this page could not save", () => {
        const local = memory();
        const store = openStore(local, memory());
        const allow = refusing(local);
        store.saveInvite(gameX.a);
        allow();
        openStore(local, memory()).saveInvite(gameX.b);
        expect(savedInvites(store)).toEqual([gameX.b]);
    });
});

describe("confirming a team", () => {
    const setUp = () => {
        const local = memory();
        const store = openStore(local, memory());
        const unsubscribe = vi.fn(async () => ({
            ok: true as const,
            value: true as const,
            at: 0,
        }));
        const join = (invite: Invite, team: TeamId, name?: string) =>
            rememberTeam(store, { unsubscribe }, invite, team, name);
        const alertsOn = (invite: Invite, team: TeamId) => {
            const prefs = {
                deviceId: crypto.randomUUID(),
                name: "Sam",
                alerts: true,
            };
            store.savePrefs(invite.gameId, team, prefs);
            return prefs;
        };
        return { local, store, unsubscribe, join, alertsOn };
    };

    test("the team and public name are listed, and a later visit keeps the name", () => {
        const { store, join } = setUp();
        join(gameX.a, "a", "Saturday");
        join(gameY.b, "b");
        join(gameX.a, "a");
        expect(store.savedGames()).toStrictEqual([
            { invite: gameX.a, team: "a", name: "Saturday" },
            { invite: gameY.b, team: "b" },
        ]);
    });

    test("moving between games leaves every game's alerts and settings alone", () => {
        const { store, unsubscribe, join, alertsOn } = setUp();
        join(gameX.a, "a");
        const x = alertsOn(gameX.a, "a");
        join(gameY.b, "b");
        const y = alertsOn(gameY.b, "b");
        join(gameX.a, "a");
        expect(unsubscribe).not.toHaveBeenCalled();
        expect(store.prefs(gameX.a.gameId, "a")).toEqual(x);
        expect(store.prefs(gameY.b.gameId, "b")).toEqual(y);
    });

    test("switching teams after visiting another game retires only the old team", () => {
        const { store, unsubscribe, join, alertsOn } = setUp();
        join(gameX.a, "a");
        const x = alertsOn(gameX.a, "a");
        join(gameY.b, "b");
        const y = alertsOn(gameY.b, "b");
        join(gameX.b, "b");
        expect(unsubscribe).toHaveBeenCalledExactlyOnceWith(
            gameX.a,
            x.deviceId,
        );
        expect(store.prefs(gameX.a.gameId, "a")).toEqual({
            ...x,
            alerts: false,
        });
        expect(store.prefs(gameY.b.gameId, "b")).toEqual(y);
    });

    test("choosing a team resolves that game and no other unfinished game", () => {
        const { local, store, join } = setUp();
        const waiting = newCreation(false);
        const chosen = newCreation();
        const team = teamInvites(chosen.request);
        store.saveCreation(chosen);
        store.saveCreation(waiting);
        join(team.a, "a");
        expect(store.creations()).toEqual([waiting]);
        expect(store.tabCreation()).toEqual(waiting);
        expect(JSON.stringify([...local.data])).not.toContain(team.b.token);
    });
});
