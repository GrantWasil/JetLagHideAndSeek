import {
    type Answer,
    answerFits,
    answerSchema,
    type Question,
} from "@/live/protocol";

import { answerFor, type Outcome } from "./questions";

export const PHOTO_CAPTION = "Photo attached";

export type Pick =
    | { type: "outcome"; outcome: Outcome }
    | { type: "unable"; photoUnavailable?: true }
    | Extract<Answer, { type: "null" | "veto" | "remove" | "randomize" }>;

export interface ReplyDraft {
    seq: number | null;
    pick: Pick | null;
    note: string;
    text: string;
    touched: boolean;
}

export function emptyReply(seq: number | null): ReplyDraft {
    return { seq, pick: null, note: "", text: "", touched: false };
}

export function pickOf(answer: Answer): Pick | null {
    if (answer.type === "code")
        return { type: "outcome", outcome: answer.code };
    if (answer.type === "choice") {
        return { type: "outcome", outcome: answer.index };
    }
    return answer.type === "unable"
        ? {
              type: "unable",
              ...(answer.photoUnavailable && { photoUnavailable: true }),
          }
        : null;
}

export function suggestedOutcome(
    suggestion: { answer: Answer | null } | null,
): Outcome | null {
    const pick = suggestion?.answer ? pickOf(suggestion.answer) : null;
    return pick?.type === "outcome" ? pick.outcome : null;
}

export function currentPick(
    reply: ReplyDraft,
    suggestion: { answer: Answer | null } | null,
): Pick | null {
    if (reply.pick) return reply.pick;
    const outcome = suggestedOutcome(suggestion);
    return outcome === null ? null : { type: "outcome", outcome };
}

export function samePick(a: Pick | null, b: Pick | null): boolean {
    if (!a || !b) return a === b;
    if (a.type !== "outcome" || b.type !== "outcome") return a.type === b.type;
    return a.outcome === b.outcome;
}

export function buildAnswer(
    question: Question,
    pick: Pick | null,
    note: string,
    text: string,
    hasPhoto: boolean,
): Answer | string {
    const trimmed = note.trim();
    const extra = trimmed ? { note: trimmed } : {};
    let answer: Answer;
    if (pick?.type === "unable") {
        if (pick.photoUnavailable && hasPhoto)
            return "Remove the photo or send it as your answer.";
        answer = { ...pick, ...extra };
    } else if (pick && pick.type !== "outcome") {
        if (hasPhoto) return "Remove the photo before sending this outcome.";
        answer = pick;
    } else if (question.kind === "manual") {
        const body = text.trim() || (hasPhoto ? PHOTO_CAPTION : "");
        if (!body) return "Write an answer or add a photo.";
        answer = { type: "text", text: body };
    } else if (!pick) {
        return "Choose an answer.";
    } else {
        answer = { ...answerFor(pick.outcome), ...extra };
    }
    const parsed = answerSchema.safeParse(answer);
    if (!parsed.success) return "Shorten your answer or note.";
    return answerFits(question, parsed.data)
        ? parsed.data
        : "Choose an answer.";
}
