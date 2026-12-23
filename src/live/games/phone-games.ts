import type { Invite } from "@/live/api";
import { type Listing, listingId } from "@/live/directory";
import type { TeamId } from "@/live/protocol";
import type { Store } from "@/live/session/store";

/** A game this phone can open. It never holds a team link. */
export interface PhoneGame {
    gameId: string;
    stage: "unconfirmed" | "created" | "joined";
    name?: string;
    team?: TeamId;
}

export function phoneGames(
    store: Pick<Store, "savedGames" | "creations">,
): PhoneGame[] {
    const joined = store.savedGames().map(
        ({ invite: { gameId }, team, name }): PhoneGame => ({
            gameId,
            stage: "joined",
            name,
            team,
        }),
    );
    const joinedIds = new Set(joined.map(({ gameId }) => gameId));
    const unfinished = store
        .creations()
        .filter(({ request }) => !joinedIds.has(request.gameId))
        .map(
            ({ request: { gameId, publicName }, created }): PhoneGame => ({
                gameId,
                stage: created ? "created" : "unconfirmed",
                name: publicName,
            }),
        );
    return [...unfinished, ...joined];
}

/** Game IDs to public listing IDs. Empty where the browser can't hash. */
export async function listingIds(
    games: readonly PhoneGame[],
): Promise<ReadonlyMap<string, string>> {
    try {
        return new Map(
            await Promise.all(
                games.map(
                    async ({ gameId }) =>
                        [gameId, await listingId(gameId)] as const,
                ),
            ),
        );
    } catch {
        return new Map();
    }
}

export type PhoneRow = PhoneGame & { status?: Listing["status"] };

/** Splits the public list so a game on this phone shows only once. */
export function listGames(
    games: readonly PhoneGame[],
    ids: ReadonlyMap<string, string>,
    listings: readonly Listing[],
): { phone: PhoneRow[]; others: Listing[] } {
    const others = new Map(listings.map((item) => [item.listingId, item]));
    const phone = games.map((game) => {
        const id = ids.get(game.gameId) ?? "";
        const listing = others.get(id);
        others.delete(id);
        return {
            ...game,
            name: game.name ?? listing?.name,
            status: listing?.status,
        };
    });
    return { phone, others: [...others.values()] };
}

/** The one saved game whose current team gets alerts under this device ID. */
export function noticedInvite(
    store: Pick<Store, "savedGames" | "prefs">,
    deviceId: string,
): Invite | null {
    const matches = store.savedGames().filter(({ invite, team }) => {
        const prefs = team && store.prefs(invite.gameId, team);
        return prefs?.alerts === true && prefs.deviceId === deviceId;
    });
    return matches.length === 1 ? matches[0].invite : null;
}
