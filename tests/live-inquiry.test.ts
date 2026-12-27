import { describe, expect, it } from "vitest";

import { canAsk, questionCost, replacements, rewardText } from "@/live/inquiry";
import { confirmedEvidence } from "@/live/play/questions";
import { type Answer, answerFits, type ExchangeRecord } from "@/live/protocol";

function exchange(
    seq: number,
    catalogId: string,
    answer?: Answer,
): ExchangeRecord {
    return {
        seq,
        question: { kind: "manual", text: "Closest?", catalogId },
        askedAt: 10 * seq,
        ...(answer && { reply: { answer, answeredAt: 10 * seq + 5 } }),
    };
}

describe("physical card costs", () => {
    it.each([
        ["match-landmass", 3, 1],
        ["measure-admin-2", 3, 1],
        ["radar-0.25", 2, 1],
        ["thermometer-3", 2, 1],
        ["tentacles-cinema", 4, 2],
        ["photo-you", 1, 1],
    ] as const)("shows the draw and keep amounts for %s", (id, draw, keep) => {
        expect(questionCost(id, [])).toEqual({ draw, keep, times: 1 });
    });

    it("counts vetoes and nulls individually and keeps history stable through later repeats", () => {
        const id = "measure-admin-1";
        const exchanges = [
            exchange(1, id, { type: "veto" }),
            exchange(2, id, { type: "null" }),
            exchange(3, "measure-admin-2", { type: "text", text: "Closer" }),
            exchange(4, id, { type: "randomize" }),
            exchange(5, id, { type: "text", text: "Farther" }),
        ];
        expect(exchanges.map((x) => rewardText(x, exchanges))).toEqual([
            "No draw.",
            "Draw 3, keep 1 · 2 separate draws",
            "Draw 3, keep 1",
            "No draw.",
            "Draw 3, keep 1 · 3 separate draws",
        ]);
        const late = {
            ...exchanges[4],
            reply: {
                answer: { type: "text" as const, text: "Farther" },
                answeredAt: 300051,
            },
        };
        expect(rewardText(late, exchanges)).toMatch(/no draw/);
        expect(
            rewardText(late, exchanges, [{ startedAt: 100, endedAt: 160 }]),
        ).toMatch(/3 separate draws/);
        expect(confirmedEvidence(exchanges)).toEqual([]);
    });
    it("keeps a legitimate inability to take a photo distinct from a veto", () => {
        const unknown = exchange(1, "photo-tree", { type: "unable" });
        expect(rewardText(unknown, [unknown])).toBe(
            "Check the sheet before drawing.",
        );
        const answer = { type: "unable", photoUnavailable: true } as const;
        const x = exchange(1, "photo-tree", answer);
        x.question = {
            kind: "manual",
            text: "Tree?",
            requestPhoto: true,
            catalogId: "photo-tree",
        };
        expect(answerFits(x.question, answer)).toBe(true);
        expect(answerFits({ ...x.question, requestPhoto: false }, answer)).toBe(
            false,
        );
        expect(
            answerFits({ ...x.question, catalogId: "measure-admin-1" }, answer),
        ).toBe(false);
        expect(rewardText(x, [x])).toBe("Draw 1, keep 1");
        const late = {
            ...x,
            reply: { answer, answeredAt: x.askedAt + 600_001 },
        };
        expect(rewardText(late, [late])).toMatch(/no draw/);
    });
    it("retains null-capable questions and excludes prior uses, removed entries and undefined divisions from replacements", () => {
        const prior = [
            exchange(1, "match-name-length", { type: "remove" }),
            exchange(2, "match-admin-1", { type: "veto" }),
            exchange(3, "match-admin-2"),
        ];
        const choices = replacements(prior, "small").map((e) => e.id);
        expect(choices).toContain("match-airport");
        expect(choices).not.toContain("match-name-length");
        expect(choices.some((id) => id.startsWith("match-admin-"))).toBe(false);
        expect(choices.every((id) => id.startsWith("match-"))).toBe(true);
        expect(canAsk(prior[0].question, prior, "small")).toBe(false);
        expect(canAsk(prior[0].question, [], "small")).toBe(true);
    });
});
