import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
    actionSchema,
    createRequestSchema,
    MAX_PHOTO_BASE64_LENGTH,
    MAX_PHOTO_BYTES,
    photoId,
    photoIdSchema,
    pollSchema,
    snapshotSchema,
    subscribeRequestSchema,
} from "@/live/api";
import { starterSetup } from "@/live/board";
import { createGame, decide, type GameState, projectView } from "@/live/round";
import { parseCatalog } from "@/live/transit";

import {
    GPS_EXIF,
    jpegBytes,
    JPEGS,
    toBase64,
    withSegment,
} from "./live-api-fixtures";
import { decodeBase64, photoProblem } from "./photo";

const catalog = parseCatalog(
    JSON.parse(
        readFileSync(
            new URL("../public-live/live/denver-transit.json", import.meta.url),
            "utf8",
        ),
    ),
);
const setup = starterSetup(catalog, "small", catalog.validFrom);
const GAME_ID = "0b6f2c1e-7d4a-4c3b-9a8e-5f1d2c3b4a59";
const TOKEN_A = "A".repeat(42) + "Q";
const TOKEN_B = "b".repeat(42) + "w";
const COMMAND_ID = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";

function createRequest(overrides: Record<string, unknown> = {}) {
    return {
        gameId: GAME_ID,
        tokens: { a: TOKEN_A, b: TOKEN_B },
        setup,
        ...overrides,
    };
}

function answer(photo?: string) {
    return {
        command: {
            id: COMMAND_ID,
            expectedRevision: 4,
            type: "answer",
            questionSeq: 1,
            answer: { type: "code", code: "inside" },
        },
        ...(photo === undefined ? {} : { photo }),
    };
}

function lockedGame(): GameState {
    const rules = { hidingMinutes: 1, eligibleStopIds: new Set(["s1"]) };
    const commands = [
        { id: COMMAND_ID, expectedRevision: 0, type: "start" },
        {
            id: "7f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f",
            expectedRevision: 1,
            type: "lock",
            stationId: "s1",
        },
    ] as const;
    let state = createGame();
    for (const command of commands) {
        const decision = decide({ rules, state, team: "a", command, now: 1 });
        if (!decision.ok) throw new Error(decision.reason);
        state = decision.state;
    }
    return state;
}

describe("create request", () => {
    test("accepts a fresh game with two distinct team tokens", () => {
        expect(createRequestSchema.safeParse(createRequest()).success).toBe(
            true,
        );
    });

    test.each([
        ["same token for both teams", { tokens: { a: TOKEN_A, b: TOKEN_A } }],
        ["44-character token", { tokens: { a: TOKEN_A + "A", b: TOKEN_B } }],
        [
            "token that is not 32 canonical bytes",
            { tokens: { a: "A".repeat(42) + "B", b: TOKEN_B } },
        ],
        ["uppercase game id", { gameId: GAME_ID.toUpperCase() }],
        ["extra field", { team: "a" }],
    ])("rejects %s", (_, overrides) => {
        expect(
            createRequestSchema.safeParse(createRequest(overrides)).success,
        ).toBe(false);
    });
});

describe("action", () => {
    test("accepts an answer with a padded base64 JPEG", () => {
        expect(actionSchema.safeParse(answer(JPEGS.baseline)).success).toBe(
            true,
        );
    });

    test.each([
        ["data URL prefix", `data:image/jpeg;base64,${JPEGS.baseline}`],
        ["missing padding", JPEGS.baseline.replace(/=+$/, "")],
        ["base64url alphabet", JPEGS.baseline.replace(/\//g, "_")],
    ])("rejects a photo with %s", (_, photo) => {
        expect(actionSchema.safeParse(answer(photo)).success).toBe(false);
    });

    test("allows a photo only on answers", () => {
        const ask = {
            command: {
                id: COMMAND_ID,
                expectedRevision: 3,
                type: "ask",
                question: { kind: "manual", text: "Show the platform" },
            },
            photo: JPEGS.baseline,
        };
        const result = actionSchema.safeParse(ask);
        expect(result.success).toBe(false);
        expect(result.error?.issues[0]?.path).toEqual(["photo"]);
    });

    test("bounds the photo at MAX_PHOTO_BYTES of decoded data", () => {
        const largest = "A".repeat(MAX_PHOTO_BASE64_LENGTH);
        expect(decodeBase64(largest).length).toBe(MAX_PHOTO_BYTES);
        expect(actionSchema.safeParse(answer(largest)).success).toBe(true);
        const result = actionSchema.safeParse(answer(`${largest}AAAA`));
        expect(result.error?.issues).toEqual([
            expect.objectContaining({ code: "too_big", path: ["photo"] }),
        ]);
    });
});

describe("snapshot and poll", () => {
    test("accept the domain's projected views for both teams", () => {
        const state = lockedGame();
        const photoIds = [photoId(1, 1)];
        const hider = { view: projectView(state, "a", 2), photoIds };
        const seeker = { view: projectView(state, "b", 2), photoIds };
        for (const snapshot of [hider, seeker]) {
            const parsed = snapshotSchema.parse({
                ...snapshot,
                applicationServerKey: null,
            });
            expect(pollSchema.parse(parsed)).toEqual(parsed);
        }
        expect(hider.view).toHaveProperty("lock.stationId", "s1");
        expect(seeker.view).not.toHaveProperty("lock");
    });

    test("rejects a seeker view that carries the hider's lock", () => {
        const state = lockedGame();
        const leaked = {
            view: { ...projectView(state, "a", 2), role: "seeker" },
            photoIds: [],
            applicationServerKey: null,
        };
        expect(snapshotSchema.safeParse(leaked).success).toBe(false);
    });

    test("parses an unchanged poll", () => {
        expect(pollSchema.parse({ unchanged: true, serverNow: 5 })).toEqual({
            unchanged: true,
            serverNow: 5,
        });
    });
});

describe("photo ids", () => {
    test("name a round and question sequence", () => {
        expect(photoId(3, 12)).toBe("3-12");
        expect(photoIdSchema.safeParse(photoId(3, 12)).success).toBe(true);
        expect(photoIdSchema.safeParse("0-1").success).toBe(false);
        expect(photoIdSchema.safeParse("../1-1").success).toBe(false);
    });
});

describe("subscription request", () => {
    test("accepts a browser PushSubscriptionJSON", () => {
        const request = {
            deviceId: COMMAND_ID,
            subscription: {
                endpoint: "https://fcm.googleapis.com/fcm/send/x",
                expirationTime: null,
                keys: { p256dh: "key", auth: "auth" },
            },
        };
        expect(subscribeRequestSchema.safeParse(request).success).toBe(true);
        expect(
            subscribeRequestSchema.safeParse({ ...request, team: "a" }).success,
        ).toBe(false);
    });
});

describe("photoProblem", () => {
    test.each(["baseline", "progressive", "restart"] as const)(
        "accepts a %s JPEG",
        (name) => {
            expect(photoProblem(jpegBytes(name))).toBeNull();
        },
    );

    test("rejects EXIF with a GPS pointer", () => {
        const tagged = withSegment(jpegBytes("baseline"), 0xe1, GPS_EXIF);
        expect(photoProblem(tagged)).toBe("metadata");
    });

    test("rejects comments and unknown application segments", () => {
        const text = new TextEncoder().encode("39.7392,-104.9903");
        const jpeg = jpegBytes("baseline");
        expect(photoProblem(withSegment(jpeg, 0xfe, text))).toBe("metadata");
        expect(photoProblem(withSegment(jpeg, 0xed, text))).toBe("metadata");
        expect(photoProblem(withSegment(jpeg, 0xe2, text))).toBe("metadata");
    });

    test("rejects bytes after the end of image", () => {
        const jpeg = jpegBytes("baseline");
        expect(photoProblem(Uint8Array.from([...jpeg, 0x00]))).toBe("not-jpeg");
    });

    test("rejects truncated and non-JPEG data", () => {
        const jpeg = jpegBytes("progressive");
        expect(photoProblem(jpeg.subarray(0, jpeg.length - 2))).toBe(
            "not-jpeg",
        );
        expect(photoProblem(jpeg.subarray(0, 40))).toBe("not-jpeg");
        const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
        expect(photoProblem(png)).toBe("not-jpeg");
        expect(photoProblem(new Uint8Array())).toBe("not-jpeg");
    });

    test("rejects a frame wider than the downsampled limit", () => {
        const jpeg = jpegBytes("baseline");
        const sof = jpeg.findIndex(
            (byte, i) => byte === 0xff && jpeg[i + 1] === 0xc0,
        );
        const wide = Uint8Array.from(jpeg);
        wide[sof + 7] = 0x05;
        wide[sof + 8] = 0x01;
        expect(photoProblem(wide)).toBe("too-wide");
    });

    test("rejects more than MAX_PHOTO_BYTES", () => {
        const jpeg = jpegBytes("baseline");
        const padded = new Uint8Array(MAX_PHOTO_BYTES + 1);
        padded.set(jpeg);
        expect(photoProblem(padded)).toBe("too-large");
    });

    test("round-trips through the base64 the client sends", () => {
        const jpeg = jpegBytes("restart");
        expect(decodeBase64(toBase64(jpeg))).toEqual(jpeg);
    });
});
