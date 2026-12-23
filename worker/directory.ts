import { DurableObject } from "cloudflare:workers";

import type { DirectoryPage, Listing } from "@/live/directory";

import type { ListingUpdate } from "./listing";

export const DIRECTORY_NAME = "games";

const PAGE_SIZE = 50;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS listings (
    listing_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
) WITHOUT ROWID;
`;

export class GameDirectory extends DurableObject<unknown> {
    readonly #sql: SqlStorage;

    constructor(ctx: DurableObjectState, env: unknown) {
        super(ctx, env);
        this.#sql = ctx.storage.sql;
        this.#sql.exec(SCHEMA);
    }

    list(after = ""): DirectoryPage {
        const games = this.#sql
            .exec<Listing>(
                `SELECT listing_id AS listingId, name, status FROM listings
                 WHERE listing_id > ? AND expires_at > ?
                 ORDER BY listing_id LIMIT ?`,
                after,
                Date.now(),
                PAGE_SIZE + 1,
            )
            .toArray();
        if (games.length <= PAGE_SIZE) return { games, next: null };
        games.pop();
        return { games, next: games[PAGE_SIZE - 1].listingId };
    }

    async publish(update: ListingUpdate): Promise<void> {
        const { listingId, name, status, sequence, expiresAt } = update;
        if (expiresAt <= Date.now()) return;
        this.#sql.exec(
            `INSERT INTO listings (listing_id, name, status, sequence, expires_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (listing_id) DO UPDATE
             SET status = excluded.status, sequence = excluded.sequence
             WHERE excluded.sequence > listings.sequence`,
            listingId,
            name,
            status,
            sequence,
            expiresAt,
        );
        const alarm = await this.ctx.storage.getAlarm();
        if (alarm === null || expiresAt < alarm) {
            await this.ctx.storage.setAlarm(expiresAt);
        }
    }

    async alarm(): Promise<void> {
        this.#sql.exec(
            "DELETE FROM listings WHERE expires_at <= ?",
            Date.now(),
        );
        const { next } = this.#sql
            .exec<{
                next: number | null;
            }>("SELECT MIN(expires_at) AS next FROM listings")
            .one();
        if (next !== null) await this.ctx.storage.setAlarm(next);
    }
}
