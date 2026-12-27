import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createAnalysis, type Evidence } from "@/live/analysis";
import { createBoard, starterSetup } from "@/live/board";
import { parseAreas, parseLandmarks } from "@/live/geography";
import type { Answer, AnswerCode, Question } from "@/live/protocol";
import { parseCatalog, serviceDay } from "@/live/transit";

const read = (file: string): unknown =>
    JSON.parse(readFileSync(`public-live/live/${file}`, "utf8"));

const catalog = parseCatalog(read("denver-transit.json"));
const areas = parseAreas(read("denver-areas.json"));
const landmarks = parseLandmarks(read("denver-landmarks.json"));

const BUSIEST_DATE = "2027-01-04";
const COLD_BUDGET_MS = 1500;
const WARM_BUDGET_MS = 50;

const code = (value: AnswerCode): Answer => ({ type: "code", code: value });

it("evaluates every question kind on the all-routes, all-stops board", () => {
    const [west, south, east, north] = areas.coverage;
    const result = createBoard(catalog, {
        ...starterSetup(catalog, "medium", BUSIEST_DATE),
        boundary: [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
        ],
        routeIds: catalog.routes.map((route) => route.id),
    });
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    const { board } = result;
    expect(board.stops).toHaveLength(
        serviceDay(catalog, BUSIEST_DATE).stops.length,
    );
    expect(board.stops).toHaveLength(7423);

    let started = performance.now();
    const analysis = createAnalysis(board, { areas, landmarks });
    const createMs = performance.now() - started;

    const union = board.stops.find((stop) => stop.id === "33727");
    if (!union) throw new Error("Union Station is missing");
    const at = { lat: union.lat, lng: union.lng };
    const cases: [string, Question, Answer][] = [
        ["radius", { kind: "radius", center: at, miles: 3 }, code("inside")],
        [
            "thermometer",
            {
                kind: "thermometer",
                from: at,
                to: { lat: 39.7, lng: -104.95 },
            },
            code("hotter"),
        ],
        [
            "tentacles 12 choices, 50 mi",
            {
                kind: "tentacles",
                center: at,
                miles: 50,
                choices: analysis.places("park", at, 50).slice(0, 12),
            },
            { type: "choice", index: 3 },
        ],
        [
            "matching county",
            { kind: "matching", at, subject: { type: "county" } },
            code("same"),
        ],
        [
            "matching municipality",
            { kind: "matching", at, subject: { type: "municipality" } },
            code("different"),
        ],
        [
            "matching nearest park",
            {
                kind: "matching",
                at,
                subject: { type: "nearest-landmark", category: "park" },
            },
            code("same"),
        ],
        [
            "matching nearest rail station",
            { kind: "matching", at, subject: { type: "nearest-rail-station" } },
            code("different"),
        ],
        [
            "matching route",
            { kind: "matching", at, subject: { type: "route", routeId: "0" } },
            code("same"),
        ],
        [
            "matching shared route",
            {
                kind: "matching",
                at,
                subject: { type: "shared-route", referenceStopId: union.id },
            },
            code("same"),
        ],
        [
            "matching name length",
            {
                kind: "matching",
                at,
                subject: {
                    type: "station-name-length",
                    referenceStopId: union.id,
                },
            },
            code("longer"),
        ],
        [
            "measuring nearest park",
            {
                kind: "measuring",
                at,
                subject: { type: "nearest-landmark", category: "park" },
            },
            code("closer"),
        ],
        [
            "measuring nearest peak",
            {
                kind: "measuring",
                at,
                subject: { type: "nearest-landmark", category: "peak" },
            },
            code("farther"),
        ],
        [
            "measuring nearest rail station",
            {
                kind: "measuring",
                at,
                subject: { type: "nearest-rail-station" },
            },
            code("closer"),
        ],
        [
            "measuring nearest stop",
            {
                kind: "measuring",
                at: { lat: 39.7476, lng: -104.9493 },
                subject: { type: "nearest-eligible-stop" },
            },
            code("closer"),
        ],
        [
            "measuring county-border",
            { kind: "measuring", at, subject: { type: "county-border" } },
            code("closer"),
        ],
        [
            "measuring municipality-border",
            { kind: "measuring", at, subject: { type: "municipality-border" } },
            code("farther"),
        ],
    ];

    const rows: string[] = [`createAnalysis ${createMs.toFixed(1)} ms`];
    const evidence: Evidence[] = [];
    for (const [label, question, answer] of cases) {
        started = performance.now();
        const kept = analysis.possibleIds([{ question, answer }]).size;
        const coldMs = performance.now() - started;
        started = performance.now();
        analysis.suggest(question, union.id);
        const suggestMs = performance.now() - started;
        rows.push(
            `${label.padEnd(32)} cold ${coldMs.toFixed(1).padStart(6)} ms  suggest ${suggestMs.toFixed(2).padStart(5)} ms  kept ${kept}`,
        );
        expect(coldMs, label).toBeLessThan(COLD_BUDGET_MS);
        expect(suggestMs, label).toBeLessThan(WARM_BUDGET_MS);
        if (
            question.kind === "measuring" &&
            question.subject.type === "municipality-border"
        ) {
            started = performance.now();
            const closer = analysis.possibleIds([
                { question, answer: code("closer") },
            ]);
            const previewMs = performance.now() - started;
            rows.push(
                `other municipal answer ${previewMs.toFixed(2)} ms, kept ${closer.size}`,
            );
            expect(closer.size + kept).toBeGreaterThan(board.stops.length);
            expect(previewMs, "other municipal answer").toBeLessThan(
                WARM_BUDGET_MS,
            );
        }
        evidence.push({ question, answer });
    }
    started = performance.now();
    const together = analysis.possibleIds(evidence);
    const combinedMs = performance.now() - started;
    started = performance.now();
    analysis.possibleIds([...evidence].reverse());
    const reorderedMs = performance.now() - started;
    rows.push(
        `all ${evidence.length} answers, cached ${combinedMs.toFixed(2)} ms, reordered ${reorderedMs.toFixed(2)} ms, kept ${together.size}`,
    );
    expect(combinedMs).toBeLessThan(WARM_BUDGET_MS);
    expect(reorderedMs).toBeLessThan(WARM_BUDGET_MS);
    console.info(
        `${board.stops.length} stops on ${BUSIEST_DATE}\n${rows.join("\n")}`,
    );
});
