import type { TeamView } from "@/live/protocol";

export type NoticeKind = "asked" | "answered" | "seeking" | "found";

export interface Notice {
    key: string;
    kind: NoticeKind;
    seq?: number;
}

export function noticesBetween(before: TeamView, after: TeamView): Notice[] {
    if (before.roundNumber !== after.roundNumber) return [];
    const notices: Notice[] = [];
    if (before.phase !== "seeking" && after.phase === "seeking") {
        notices.push({ key: `${after.roundNumber}-seeking`, kind: "seeking" });
    }
    const earlier = new Map(before.exchanges.map((item) => [item.seq, item]));
    for (const exchange of after.exchanges) {
        const old = earlier.get(exchange.seq);
        if (!old) {
            notices.push({
                key: `${after.roundNumber}-${exchange.seq}-asked`,
                kind: "asked",
                seq: exchange.seq,
            });
        }
        if (exchange.reply && !old?.reply) {
            notices.push({
                key: `${after.roundNumber}-${exchange.seq}-answered`,
                kind: "answered",
                seq: exchange.seq,
            });
        }
    }
    if (before.phase !== "finished" && after.phase === "finished") {
        notices.push({ key: `${after.roundNumber}-found`, kind: "found" });
    }
    return notices;
}
