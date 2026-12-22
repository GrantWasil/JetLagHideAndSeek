import { z } from "zod";

import {
    createRequestSchema,
    deviceIdSchema,
    type Invite,
    inviteSchema,
} from "@/live/api";
import { nicknameSchema, type TeamId } from "@/live/protocol";

import { sameInvite } from "./invite";

const KEY = {
    invite: "denver-live:invite",
    creation: "denver-live:creation",
    prefs: (gameId: string, team: TeamId) =>
        `denver-live:prefs:${gameId}:${team}`,
};

const creationSchema = z
    .object({ request: createRequestSchema, created: z.boolean() })
    .strict();
export type Creation = z.infer<typeof creationSchema>;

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
    saveInvite(invite: Invite): void;
    forgetInvite(invite: Invite): void;
    tabCreation(): Creation | null;
    savedCreation(): Creation | null;
    saveCreation(creation: Creation): void;
    forgetCreation(gameId: string): void;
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

function read<T>(
    storage: Storage | null,
    key: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): T | null {
    const text = attempt(() => storage?.getItem(key));
    if (!text) return null;
    const parsed = attempt(() => schema.safeParse(JSON.parse(text)));
    if (parsed?.success) return parsed.data;
    attempt(() => storage?.removeItem(key));
    return null;
}

export function openStore(
    local: Storage | null,
    session: Storage | null,
): Store {
    let saving = local !== null;
    const write = (storage: Storage | null, key: string, value: unknown) => {
        const done = attempt(() => {
            storage?.setItem(key, JSON.stringify(value));
            return storage !== null;
        });
        if (storage === local && !done) saving = false;
    };
    const remove = (storage: Storage | null, key: string) =>
        attempt(() => storage?.removeItem(key));

    return {
        get saving() {
            return saving;
        },
        tabInvite: () => read(session, KEY.invite, inviteSchema),
        savedInvite: () => read(local, KEY.invite, inviteSchema),
        saveInvite(invite) {
            write(session, KEY.invite, invite);
            write(local, KEY.invite, invite);
        },
        forgetInvite(invite) {
            for (const storage of [session, local]) {
                if (
                    sameInvite(read(storage, KEY.invite, inviteSchema), invite)
                ) {
                    remove(storage, KEY.invite);
                }
            }
        },
        tabCreation: () => read(session, KEY.creation, creationSchema),
        savedCreation: () => read(local, KEY.creation, creationSchema),
        saveCreation(creation) {
            write(session, KEY.creation, creation);
            write(local, KEY.creation, creation);
        },
        forgetCreation(gameId) {
            for (const storage of [session, local]) {
                const creation = read(storage, KEY.creation, creationSchema);
                if (creation?.request.gameId === gameId) {
                    remove(storage, KEY.creation);
                }
            }
        },
        prefs: (gameId, team) =>
            read(local, KEY.prefs(gameId, team), prefsSchema),
        savePrefs: (gameId, team, prefs) =>
            write(local, KEY.prefs(gameId, team), prefs),
        watchPrefs(gameId, team, update) {
            const key = KEY.prefs(gameId, team);
            const changed = (event: StorageEvent) => {
                if (
                    event.storageArea === local &&
                    (event.key === key || event.key === null)
                )
                    update(read(local, key, prefsSchema));
            };
            window.addEventListener("storage", changed);
            return () => window.removeEventListener("storage", changed);
        },
    };
}

export function browserStore(): Store {
    const pick = (name: "localStorage" | "sessionStorage") =>
        attempt(() => {
            const storage = window[name];
            const probe = `denver-live:probe:${name}`;
            storage.setItem(probe, "1");
            storage.removeItem(probe);
            return storage;
        }) ?? null;
    return openStore(pick("localStorage"), pick("sessionStorage"));
}
