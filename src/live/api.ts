import { z } from "zod";

import { setupSchema } from "./board";
import { publicNameSchema } from "./directory";
import { planInputSchema } from "./plan";
import { commandSchema, teamViewSchema, timestampSchema } from "./protocol";

export const MAX_PHOTO_BYTES = 480 * 1024;
export const MAX_PHOTO_SIDE = 1280;
export const MAX_PHOTO_BASE64_LENGTH = Math.ceil(MAX_PHOTO_BYTES / 3) * 4;

const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const gameIdSchema = z.string().regex(UUID_V4, "Invalid game id");
export const deviceIdSchema = z.string().regex(UUID_V4, "Invalid device id");
export const tokenSchema = z
    .string()
    .regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/, "Invalid token");

export const inviteSchema = z
    .object({ gameId: gameIdSchema, token: tokenSchema })
    .strict();
export type Invite = z.infer<typeof inviteSchema>;

export const createRequestSchema = z
    .object({
        gameId: gameIdSchema,
        tokens: z
            .object({ a: tokenSchema, b: tokenSchema })
            .strict()
            .refine((tokens) => tokens.a !== tokens.b, {
                message: "Each team needs its own token",
            }),
        setup: setupSchema,
        publicName: publicNameSchema.optional(),
        plan: planInputSchema.optional(),
    })
    .strict();
export type CreateRequest = z.infer<typeof createRequestSchema>;

export const createdSchema = z.object({ gameId: gameIdSchema }).strict();

export const photoIdSchema = z
    .string()
    .regex(/^[1-9][0-9]{0,15}-[1-9][0-9]{0,15}$/, "Invalid photo id");

export function photoId(roundNumber: number, questionSeq: number): string {
    return `${roundNumber}-${questionSeq}`;
}

export const snapshotSchema = z
    .object({
        view: teamViewSchema,
        photoIds: z.array(photoIdSchema),
        applicationServerKey: z.string().min(1).max(128).nullable(),
    })
    .strict();
export type Snapshot = z.infer<typeof snapshotSchema>;

export const unchangedSchema = z
    .object({ unchanged: z.literal(true), serverNow: timestampSchema })
    .strict();

export const pollSchema = z.union([unchangedSchema, snapshotSchema]);
export type PollResult = z.infer<typeof pollSchema>;

const photoSchema = z
    .string()
    .max(MAX_PHOTO_BASE64_LENGTH)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/, "Photo must be plain base64")
    .refine((value) => value.length % 4 === 0, {
        message: "Photo must be padded base64",
    });

export const actionSchema = z
    .object({ command: commandSchema, photo: photoSchema.optional() })
    .strict()
    .refine(
        (action) =>
            action.photo === undefined ||
            (action.command.type === "answer" &&
                !(
                    action.command.answer.type === "unable" &&
                    action.command.answer.photoUnavailable
                ) &&
                ["text", "choice", "code", "unable"].includes(
                    action.command.answer.type,
                )),
        { message: "Only answers can include a photo", path: ["photo"] },
    );
export type Action = z.infer<typeof actionSchema>;

export const subscriptionSchema = z.object({
    endpoint: z.string().max(1024),
    expirationTime: z.number().nullable().optional(),
    keys: z.object({
        p256dh: z.string().max(128),
        auth: z.string().max(128),
    }),
});

export const subscribeRequestSchema = z
    .object({ deviceId: deviceIdSchema, subscription: subscriptionSchema })
    .strict();
export type SubscribeRequest = z.infer<typeof subscribeRequestSchema>;

export const unsubscribeRequestSchema = z
    .object({ deviceId: deviceIdSchema })
    .strict();
export type UnsubscribeRequest = z.infer<typeof unsubscribeRequestSchema>;

export const okSchema = z.object({ ok: z.literal(true) }).strict();

export const apiErrorSchema = z.object({ error: z.string() }).strict();
export type ApiError = z.infer<typeof apiErrorSchema>;
