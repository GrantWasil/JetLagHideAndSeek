import type { BoardStop } from "@/live/board";
import type { LandmarkCategory, Question } from "@/live/protocol";

import type { Outcome } from "./judges";

export type Basis = "zone" | "GPS area";

type Matching = Extract<Question, { kind: "matching" }>;
type Measuring = Extract<Question, { kind: "measuring" }>;

const label = (category: LandmarkCategory) => category.replace("_", " ");

function measured({ subject }: Measuring): string {
    switch (subject.type) {
        case "nearest-landmark":
            return label(subject.category);
        case "nearest-rail-station":
            return "rail station";
        case "nearest-eligible-stop":
            return "stop";
        case "county-border":
            return "county line";
        case "municipality-border":
            return "city or town limit";
    }
}

function matching(
    { subject }: Matching,
    outcome: Outcome,
    whole: string,
    stop: BoardStop,
    reference: BoardStop | undefined,
): string {
    const same = outcome === "same";
    switch (subject.type) {
        case "county":
            return `${whole} is ${same ? "in" : "outside"} their county.`;
        case "municipality":
            return `${whole} is ${same ? "in" : "outside"} their city or unincorporated area.`;
        case "nearest-landmark":
            return `${whole} has ${same ? "their" : "a different"} nearest ${label(subject.category)}.`;
        case "nearest-rail-station":
            return `${whole} has ${same ? "their" : "a different"} nearest rail station.`;
        case "route":
            return `Your stop is ${same ? "" : "not "}served by this route.`;
        case "shared-route":
            return `Your stop shares ${same ? "a" : "no"} route with theirs.`;
        case "station-name-length":
            return `Your stop name is ${same ? "the same length" : outcome} (${stop.name.length} vs ${reference?.name.length} characters, counting spaces and punctuation).`;
    }
}

export function because(
    question: Question,
    outcome: Outcome,
    basis: Basis,
    stop: BoardStop,
    reference?: BoardStop,
): string {
    const whole = `Your whole ${basis}`;
    switch (question.kind) {
        case "radius":
            return `${whole} is ${outcome} the circle.`;
        case "tentacles":
            return typeof outcome === "number"
                ? `${whole} is nearest ${question.choices[outcome]?.name}.`
                : `${whole} is outside the circle.`;
        case "thermometer":
            return `${whole} is nearer the ${outcome === "hotter" ? "end" : "start"} point.`;
        case "measuring":
            return `${whole} is ${outcome === "closer" ? "closer to" : "farther from"} a ${measured(question)} than they are.`;
        case "matching":
            return matching(question, outcome, whole, stop, reference);
        case "manual":
            return "Write your answer.";
    }
}

export function unsure(question: Question, basis: Basis): string {
    if (
        question.kind === "matching" &&
        question.subject.type === "nearest-rail-station"
    ) {
        return "More than one station could be nearest for you or the seekers. Check the map and choose an answer.";
    }
    if (
        question.kind === "measuring" &&
        (question.subject.type === "county-border" ||
            question.subject.type === "municipality-border")
    ) {
        return `The map can't tell whether your whole ${basis} is closer to or farther from a ${measured(question)} than they are. Compare the distances and choose an answer.`;
    }
    return question.kind === "matching" || question.kind === "measuring"
        ? `Your ${basis} is near a border or a tie. Choose an answer.`
        : `Your ${basis} crosses the line. Choose an answer.`;
}
