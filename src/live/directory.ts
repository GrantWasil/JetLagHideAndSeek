import { z } from "zod";

export const MAX_PUBLIC_NAME_LENGTH = 40;

const JOINERS = /[\u200c\u200d]/g;
const HIDDEN_CHARACTER =
    /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;
const VISIBLE_CHARACTER = /[^\p{Default_Ignorable_Code_Point}\p{Z}\u2800]/u;
const LINK = /:\/\/|[\p{L}\p{N}][.\u3002]\p{L}{2}/u;
const MIN_KEY_LENGTH = 20;

function hasLink(name: string): boolean {
    return LINK.test(name.normalize("NFKC").replace(JOINERS, ""));
}

function hasKey(name: string): boolean {
    return name
        .split(/[^\w-]+/)
        .some(
            (run) =>
                run.length >= MIN_KEY_LENGTH && /\d[a-z]|[a-z]\d/i.test(run),
        );
}

export const publicNameSchema = z
    .string()
    .trim()
    .min(1)
    .max(MAX_PUBLIC_NAME_LENGTH)
    .refine((name) => VISIBLE_CHARACTER.test(name), {
        message: "Enter a name people can see",
    })
    .refine((name) => !HIDDEN_CHARACTER.test(name), {
        message: "Hidden and control characters are not allowed",
    })
    .refine((name) => !hasLink(name) && !hasKey(name), {
        message: "Leave links and invite codes out of the name",
    });

export const listingIdSchema = z
    .string()
    .regex(/^[0-9a-f]{64}$/, "Invalid listing id");

export const listingSchema = z
    .object({
        listingId: listingIdSchema,
        name: publicNameSchema,
        status: z.enum(["waiting", "playing", "between"]),
    })
    .strict();
export type Listing = z.infer<typeof listingSchema>;

export const directorySchema = z
    .object({
        games: z.array(listingSchema),
        next: z.string().min(1).nullable(),
    })
    .strict();
export type DirectoryPage = z.infer<typeof directorySchema>;

export async function listingId(gameId: string): Promise<string> {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(gameId),
    );
    return Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
    ).join("");
}
