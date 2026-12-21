import { describe, expect, test, vi } from "vitest";

import { createRequestSchema, gameIdSchema, tokenSchema } from "@/live/api";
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
import { openStore } from "@/live/session/store";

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
