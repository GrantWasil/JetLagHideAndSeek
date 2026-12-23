import { z } from "zod";

import {
    createRequestSchema,
    deviceIdSchema,
    type Invite,
    inviteSchema,
} from "@/live/api";
import { nicknameSchema, type TeamId, teamIdSchema } from "@/live/protocol";

import { sameInvite } from "./invite";

// Earlier versions read and write only `invite` and `creation`, so those two
// keys keep their names and their exact contents in both storages.
const KEY = {
    invite: "denver-live:invite",
    creation: "denver-live:creation",
    adopted: "denver-live:adopted",
    prefs: (gameId: string, team: TeamId) =>
        `denver-live:prefs:${gameId}:${team}`,
};

const creationSchema = z
    .object({ request: createRequestSchema, created: z.boolean() })
    .strict();
export type Creation = z.infer<typeof creationSchema>;

export interface SavedGame {
    invite: Invite;
    team?: TeamId;
    name?: string;
}
const savedGameSchema: z.ZodType<SavedGame> = z.object({
    invite: inviteSchema,
    team: teamIdSchema.optional(),
    name: z.string().optional(),
});

const gameSlotSchema = z.object({ order: z.number(), value: savedGameSchema });
const creationSlotSchema = z.object({
    order: z.number(),
    value: creationSchema,
});

const prefsSchema = z
    .object({
        deviceId: deviceIdSchema,
        name: nicknameSchema.optional(),
        alerts: z.boolean(),
    })
    .strict();
export type Prefs = z.infer<typeof prefsSchema>;

export interface Store {
    readonly saving: boolean;
    tabInvite(): Invite | null;
    savedInvite(): Invite | null;
    /** Every game verified on this phone, the most recent first. */
    savedGames(): SavedGame[];
    saveInvite(invite: Invite, about?: Pick<SavedGame, "team" | "name">): void;
    forgetInvite(invite: Invite): void;
    tabCreation(): Creation | null;
    savedCreation(): Creation | null;
    /** Every game whose team links aren't resolved, the most recent first. */
    creations(): Creation[];
    saveCreation(creation: Creation): void;
    forgetCreation(gameId: string): void;
    /** Forgets what this tab had open. The phone's lists stay. */
    clearTab(): void;
    prefs(gameId: string, team: TeamId): Prefs | null;
    savePrefs(gameId: string, team: TeamId, prefs: Prefs): void;
    watchPrefs(
        gameId: string,
        team: TeamId,
        update: (prefs: Prefs | null) => void,
    ): () => void;
}

function attempt<T>(run: () => T): T | undefined {
    try {
        return run();
    } catch {
        return undefined;
    }
}

type Slots = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function read<T>(
    slots: Slots | null,
    key: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): T | null {
    const text = attempt(() => slots?.getItem(key));
    if (!text) return null;
    const parsed = attempt(() => schema.safeParse(JSON.parse(text)));
    if (parsed?.success) return parsed.data;
    attempt(() => slots?.removeItem(key));
    return null;
}

type Phone = Slots & { keys(): string[] };

/**
 * The phone's storage. A change the browser refuses still holds on this page,
 * until another tab changes the same key.
 */
function openPhone(local: Storage | null, refused: () => void): Phone {
    const unsaved = new Map<
        string,
        { text: string | null; over: string | null }
    >();
    const stored = (key: string) => attempt(() => local?.getItem(key)) ?? null;
    const change = (
        key: string,
        text: string | null,
        apply: (storage: Storage) => void,
    ) => {
        const done = attempt(() => {
            if (local) apply(local);
            return local !== null;
        });
        if (done) {
            unsaved.delete(key);
        } else {
            unsaved.set(key, { text, over: stored(key) });
            refused();
        }
    };
    return {
        getItem(key) {
            const text = stored(key);
            const mine = unsaved.get(key);
            return mine?.over === text ? mine.text : text;
        },
        setItem: (key, text) =>
            change(key, text, (storage) => storage.setItem(key, text)),
        removeItem: (key) =>
            change(key, null, (storage) => storage.removeItem(key)),
        keys: () => [
            ...new Set([
                ...Array.from(
                    { length: attempt(() => local?.length) ?? 0 },
                    (_, index) => attempt(() => local?.key(index)) ?? "",
                ),
                ...unsaved.keys(),
            ]),
        ],
    };
}

const OLDEST = 0;

/** One slot per game, so tabs in different games never write the same key. */
function openShelf<T>(
    phone: Phone,
    prefix: string,
    schema: z.ZodType<{ order: number; value: T }, z.ZodTypeDef, unknown>,
) {
    const slotKey = (gameId: string) => `${prefix}:${gameId}`;
    const slots = () =>
        phone
            .keys()
            .filter((key) => key.startsWith(slotKey("")))
            .flatMap((key) => read(phone, key, schema) ?? [])
            .sort((a, b) => b.order - a.order);
    return {
        list: () => slots().map(({ value }) => value),
        get: (gameId: string) =>
            read(phone, slotKey(gameId), schema)?.value ?? null,
        put(
            gameId: string,
            value: T,
            order = (slots()[0]?.order ?? OLDEST) + 1,
        ) {
            phone.setItem(slotKey(gameId), JSON.stringify({ order, value }));
        },
        remove: (gameId: string) => phone.removeItem(slotKey(gameId)),
    };
}

export function openStore(
    local: Storage | null,
    session: Storage | null,
): Store {
    let saving = local !== null;
    const phone = openPhone(local, () => {
        saving = false;
    });
    const games = openShelf(phone, KEY.invite, gameSlotSchema);
    const unfinished = openShelf(phone, KEY.creation, creationSlotSchema);

    const writeTab = (key: string, value: unknown) =>
        attempt(() => session?.setItem(key, JSON.stringify(value)));
    const clearTab = (key: string) => attempt(() => session?.removeItem(key));
    const tabInvite = () => read(session, KEY.invite, inviteSchema);
    const tabCreation = () => read(session, KEY.creation, creationSchema);

    const drop = (invite: Invite) => {
        if (sameInvite(read(phone, KEY.invite, inviteSchema), invite))
            phone.removeItem(KEY.invite);
        if (sameInvite(games.get(invite.gameId)?.invite ?? null, invite))
            games.remove(invite.gameId);
    };
    const keep = (invite: Invite, about: Pick<SavedGame, "team" | "name">) => {
        const known = games.get(invite.gameId);
        const sameTeam = sameInvite(known?.invite ?? null, invite);
        // Drop the old team first, in case the browser refuses the new one.
        if (known && !sameTeam) drop(known.invite);
        games.put(invite.gameId, {
            invite,
            team: about.team ?? (sameTeam ? known?.team : undefined),
            name: about.name ?? known?.name,
        });
    };

    // This version writes a game's slot before the shared key. If the two
    // differ, a tab on an earlier version wrote the shared key more recently.
    const adoptLatest = () => {
        const invite = read(phone, KEY.invite, inviteSchema);
        if (
            invite &&
            !sameInvite(games.get(invite.gameId)?.invite ?? null, invite)
        ) {
            keep(invite, {});
            unfinished.remove(invite.gameId);
        }
        const creation = read(phone, KEY.creation, creationSchema);
        if (creation) {
            const { gameId } = creation.request;
            const known = unfinished.get(gameId);
            if (!known || (creation.created && !known.created))
                unfinished.put(gameId, creation);
        }
    };
    // Only a tab last used by an earlier version can hold a game that the
    // phone never listed. Later, a missing game means another tab forgot it.
    const adoptTab = () => {
        const invite = tabInvite();
        if (invite && !games.get(invite.gameId))
            games.put(invite.gameId, { invite }, OLDEST);
        adoptLatest();
        const creation = tabCreation();
        if (creation) {
            const { gameId } = creation.request;
            if (!games.get(gameId) && !unfinished.get(gameId))
                unfinished.put(gameId, creation, OLDEST);
        }
    };
    if (!read(session, KEY.adopted, z.literal(true))) {
        adoptTab();
        if (saving) writeTab(KEY.adopted, true);
    }

    const savedGames = () => {
        adoptLatest();
        return games.list();
    };
    const creations = () => {
        adoptLatest();
        return unfinished.list();
    };

    return {
        get saving() {
            return saving;
        },
        tabInvite,
        savedInvite: () => savedGames()[0]?.invite ?? null,
        savedGames,
        saveInvite(invite, about = {}) {
            adoptLatest();
            writeTab(KEY.invite, invite);
            keep(invite, about);
            phone.setItem(KEY.invite, JSON.stringify(invite));
        },
        forgetInvite(invite) {
            adoptLatest();
            if (sameInvite(tabInvite(), invite)) clearTab(KEY.invite);
            drop(invite);
        },
        tabCreation,
        savedCreation: () => creations()[0] ?? null,
        creations,
        saveCreation(creation) {
            adoptLatest();
            writeTab(KEY.creation, creation);
            unfinished.put(creation.request.gameId, creation);
            phone.setItem(KEY.creation, JSON.stringify(creation));
        },
        forgetCreation(gameId) {
            adoptLatest();
            if (tabCreation()?.request.gameId === gameId)
                clearTab(KEY.creation);
            const latest = read(phone, KEY.creation, creationSchema);
            if (latest?.request.gameId === gameId)
                phone.removeItem(KEY.creation);
            unfinished.remove(gameId);
        },
        clearTab() {
            clearTab(KEY.invite);
            clearTab(KEY.creation);
        },
        prefs: (gameId, team) =>
            read(phone, KEY.prefs(gameId, team), prefsSchema),
        savePrefs: (gameId, team, prefs) =>
            phone.setItem(KEY.prefs(gameId, team), JSON.stringify(prefs)),
        watchPrefs(gameId, team, update) {
            const key = KEY.prefs(gameId, team);
            const changed = (event: StorageEvent) => {
                if (
                    event.storageArea === local &&
                    (event.key === key || event.key === null)
                )
                    update(read(phone, key, prefsSchema));
            };
            window.addEventListener("storage", changed);
            return () => window.removeEventListener("storage", changed);
        },
    };
}

export function browserStore(): Store {
    const pick = (name: "localStorage" | "sessionStorage") =>
        attempt(() => window[name]) ?? null;
    return openStore(pick("localStorage"), pick("sessionStorage"));
}
