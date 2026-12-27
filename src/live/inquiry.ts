import { distanceMiles } from "./analysis/sphere";
import type { Size } from "./board";
import {
    type ExchangeRecord,
    MAX_QUESTIONS_PER_ROUND,
    type Question,
} from "./protocol";
import {
    CATALOG,
    type CatalogEntry,
    eligible,
    entries,
    type Family,
} from "./questionBook";
import { isLate, type Pause } from "./scoring";

const cost: Record<Family, { draw: number; keep: number }> = {
    matching: { draw: 3, keep: 1 },
    measuring: { draw: 3, keep: 1 },
    radar: { draw: 2, keep: 1 },
    thermometer: { draw: 2, keep: 1 },
    tentacles: { draw: 4, keep: 2 },
    photos: { draw: 1, keep: 1 },
};

function matchesEntry(question: Question, entry: CatalogEntry) {
    if (entry.from === "large" || entry.action.type === "none") return false;
    const { action } = entry;
    if (question.kind === "manual") {
        if (action.type === "manual")
            return !!question.requestPhoto === !!action.photo;
        return (
            !question.requestPhoto &&
            ["matching", "measuring", "tentacles"].includes(action.fill.kind)
        );
    }
    if (action.type !== "map") return false;
    const { fill } = action;
    switch (question.kind) {
        case "radius":
            return (
                fill.kind === "radius" &&
                (!fill.miles || Number(fill.miles) === question.miles)
            );
        case "thermometer":
            return (
                fill.kind === "thermometer" &&
                distanceMiles(question.from, question.to) >= fill.minMiles
            );
        case "matching":
            return (
                fill.kind === "matching" &&
                fill.match === question.subject.type &&
                (question.subject.type !== "nearest-landmark" ||
                    ("category" in fill &&
                        question.subject.category === fill.category))
            );
        case "measuring":
            return (
                fill.kind === "measuring" &&
                fill.measure === question.subject.type &&
                (question.subject.type !== "nearest-landmark" ||
                    ("category" in fill &&
                        question.subject.category === fill.category))
            );
        case "tentacles":
            return (
                fill.kind === "tentacles" &&
                Number(fill.miles) === question.miles
            );
    }
}

export function requiredReplacement(exchanges: readonly ExchangeRecord[]) {
    const id = exchanges.at(-1)?.reply?.replacementId;
    return id ? entries.get(id) : undefined;
}

export function removed(exchanges: readonly ExchangeRecord[], id: string) {
    return exchanges.some(
        (x) => x.question.catalogId === id && x.reply?.answer.type === "remove",
    );
}

export function canAsk(
    question: Question,
    exchanges: readonly ExchangeRecord[],
    size: Size,
) {
    const id = question.catalogId;
    const required = requiredReplacement(exchanges);
    if (required && required.id !== id) return false;
    if (!id) return true;
    const entry = entries.get(id);
    return (
        !!entry &&
        eligible(entry, size) &&
        matchesEntry(question, entry) &&
        !removed(exchanges, id)
    );
}

export function replacements(exchanges: readonly ExchangeRecord[], size: Size) {
    const pending = exchanges.at(-1);
    if (
        !pending?.question.catalogId ||
        pending.reply ||
        exchanges.length >= MAX_QUESTIONS_PER_ROUND
    )
        return [];
    const origin = entries.get(pending.question.catalogId);
    const group = CATALOG.find((item) => item.id === origin?.family);
    const used = new Set(
        exchanges
            .filter((x) => x.reply?.answer.type !== "randomize")
            .map((x) => x.question.catalogId),
    );
    return (
        group?.entries.filter(
            (entry) => eligible(entry, size) && !used.has(entry.id),
        ) ?? []
    );
}

export function questionCost(
    id: string,
    exchanges: readonly ExchangeRecord[],
    seq = Infinity,
) {
    const entry = entries.get(id);
    if (!entry) return undefined;
    const times =
        1 +
        exchanges.filter(
            (x) =>
                x.seq < seq &&
                x.question.catalogId === id &&
                x.reply?.answer.type !== "randomize",
        ).length;
    return { ...cost[entry.family], times };
}

export function drawText(
    id: string,
    exchanges: readonly ExchangeRecord[],
    seq?: number,
) {
    const terms = questionCost(id, exchanges, seq);
    if (!terms) return "Agree on a custom cost.";
    const { draw, keep, times } = terms;
    const instructions = `Draw ${draw}, keep ${keep}`;
    return times === 1
        ? instructions
        : `${instructions} · ${times} separate draws`;
}

export function rewardText(
    x: ExchangeRecord,
    exchanges: readonly ExchangeRecord[],
    pauses: readonly Pause[] = [],
) {
    const id = x.question.catalogId;
    if (!x.reply) return undefined;
    const { answer } = x.reply;
    if (x.reply.replacementId)
        return `No draw. Next question is ${entries.get(x.reply.replacementId)?.label}.`;
    if (
        answer?.type === "randomize" ||
        answer?.type === "veto" ||
        answer?.type === "remove"
    )
        return "No draw.";
    if (isLate(x, x.reply.answeredAt, pauses)) return "Late reply · no draw";
    if (!id) return undefined;
    const entry = entries.get(id);
    if (answer?.type === "unable" && entry?.family !== "photos")
        return "Check the sheet before drawing.";
    return drawText(id, exchanges, x.seq);
}
