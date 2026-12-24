import { type Point, ringProblem } from "@/live/board";
import { type Corners, type Trace, traceBorder } from "@/live/setup/border";
import {
    type Corner,
    JUNCTION_METERS,
    type Magnet,
    sharedRoad,
} from "@/live/setup/corner";
import {
    crossingOf,
    magnetMeters,
    METERS_PER_DEGREE,
    metersBetween,
    metersPerPixel,
    nearestOn,
    project,
    type Road,
    roadPath,
    type RoadSnap,
    roundPoint,
} from "@/live/setup/roads";

const GRAIN_PIXELS = 3;
const SMOOTH_PIXELS = [8, 4, 2];
const KNOT_PIXELS = 40;
const SMALL_PIXELS = 32;
const CLOSE_PIXELS = 32;
const MAX_SAMPLES = 2000;
const MIN_SMOOTH_METERS = 1;
const OVERLAP_SHARE = 0.2;
const MIN_FOLLOW_REACHES = 3.5;
const JUNCTION_REACHES = 2;

export type SketchProblem = NonNullable<Trace["problem"]>;

type Flat = readonly [number, number];

interface Stroke {
    flat: Flat[];
    points: Point[];
    flatten: (at: Point) => Flat;
    pixel: number;
    grain: number;
}

interface Handle {
    corner: Corner;
    sample: number;
}

interface Stop extends Handle {
    snap: RoadSnap;
}

type Hit = ReturnType<typeof nearestOn>;

interface Track {
    road: Road;
    hits: (Hit | null)[];
}

interface Run {
    track: Track;
    start: number;
    count: number;
    score: number;
}

function apart(a: Flat, b: Flat): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

type Box = [west: number, south: number, east: number, north: number];

function boxOf(points: readonly Flat[]): Box {
    const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of points) {
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
    }
    return box;
}

function boxNear(points: readonly Point[], meters: number): Box {
    const [west, south, east, north] = boxOf(points);
    const up = meters / METERS_PER_DEGREE;
    const across = up / Math.cos((south * Math.PI) / 180);
    return [west - across, south - up, east + across, north + up];
}

function overlap(a: Box, b: Box): boolean {
    return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

function offLine(at: Flat, a: Flat, b: Flat): number {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const length = dx * dx + dy * dy;
    const t = length
        ? Math.min(
              1,
              Math.max(0, ((at[0] - a[0]) * dx + (at[1] - a[1]) * dy) / length),
          )
        : 0;
    return Math.hypot(at[0] - a[0] - t * dx, at[1] - a[1] - t * dy);
}

function withoutKnots(line: readonly Flat[], limit: number): Flat[] {
    const path: Flat[] = [];
    for (const next of line) {
        const last = path.length - 1;
        let distance = 0;
        for (let i = last - 2; i >= 0; i--) {
            distance += apart(path[i + 1], path[i + 2]);
            if (distance > limit) break;
            const hit = crossingOf(path[i], path[i + 1], path[last], next);
            if (!hit) continue;
            const length =
                distance +
                apart(path[i + 1], hit.at) +
                apart(path[last], hit.at);
            if (length <= limit) path.splice(i + 1, Infinity, hit.at);
            break;
        }
        path.push(next);
    }
    return path;
}

function closed(line: readonly Flat[], close: number): Flat[] {
    const along = [0];
    for (let i = 1; i < line.length; i++)
        along.push(along[i - 1] + apart(line[i - 1], line[i]));
    const total = along[along.length - 1];
    const spare = OVERLAP_SHARE * total;
    for (let j = 2; j < line.length - 1; j++) {
        const tail = total - along[j];
        if (tail > spare) continue;
        let cut: { at: Flat; share: number; head: number } | null = null;
        for (let i = 0; i + 1 < j && along[i + 1] + tail <= spare; i++) {
            const found = crossingOf(
                line[i],
                line[i + 1],
                line[j],
                line[j + 1],
            );
            if (found && !(cut && cut.share <= found.share))
                cut = { ...found, head: i };
        }
        if (cut) return [cut.at, ...line.slice(cut.head + 1, j + 1)];
    }
    let last = line.length - 1;
    for (let k = last; k > 0 && total - along[k] <= spare; k--)
        if (apart(line[k], line[0]) < apart(line[last], line[0])) last = k;
    if (apart(line[last], line[0]) > close) last = line.length - 1;
    const left = spare - (total - along[last]);
    let first = 0;
    for (let k = 0; k < last && along[k] <= left; k++)
        if (apart(line[k], line[last]) < apart(line[first], line[last]))
            first = k;
    if (apart(line[first], line[last]) > close) first = 0;
    return line.slice(first, last + 1);
}

function strokeOf(raw: readonly Point[], zoom: number): Stroke | null {
    const seen = raw.filter(
        ([lng, lat]) => Math.abs(lng) <= 180 && Math.abs(lat) < 90,
    );
    if (seen.length < 3) return null;
    const [west, south] = seen[0];
    const shrink = Math.cos((south * Math.PI) / 180);
    const east = METERS_PER_DEGREE * shrink;
    const flatten = ([lng, lat]: Point): Flat => [
        (lng - west) * east,
        (lat - south) * METERS_PER_DEGREE,
    ];
    const pixel = metersPerPixel(south, zoom);
    const line = seen.map(flatten);
    const length = line
        .slice(1)
        .reduce((sum, at, i) => sum + apart(line[i], at), 0);
    const grain = Math.max(GRAIN_PIXELS * pixel, length / MAX_SAMPLES);
    const spread: Flat[] = [];
    for (const at of line) {
        if (!spread.length || apart(at, spread[spread.length - 1]) >= grain / 2)
            spread.push(at);
    }
    const steady = withoutKnots(spread, KNOT_PIXELS * pixel);
    const loop =
        apart(steady[0], steady[steady.length - 1]) < grain
            ? steady
            : closed(steady, CLOSE_PIXELS * pixel);
    if (loop.length > 1 && apart(loop[0], loop[loop.length - 1]) < grain / 2)
        loop.pop();
    const [left, low, right, high] = boxOf(loop);
    const size = Math.max(right - left, high - low);
    if (loop.length < 3 || size < SMALL_PIXELS * pixel) return null;
    const flat = loop.flatMap((from, i) => {
        const to = loop[(i + 1) % loop.length];
        const pieces = Math.round(apart(from, to) / grain) || 1;
        return Array.from({ length: pieces }, (_, piece): Flat => {
            const share = piece / pieces;
            return [
                from[0] + share * (to[0] - from[0]),
                from[1] + share * (to[1] - from[1]),
            ];
        });
    });
    const points = flat.map(
        ([x, y]): Point => [west + x / east, south + y / METERS_PER_DEGREE],
    );
    return { flat, points, flatten, pixel, grain };
}

function douglasPeucker(
    path: readonly Flat[],
    from: number,
    to: number,
    slack: number,
    kept: number[],
) {
    let far = -1;
    let most = slack;
    for (let i = from + 1; i < to; i++) {
        const off = offLine(path[i], path[from], path[to]);
        if (off > most) [far, most] = [i, off];
    }
    if (far < 0) return;
    douglasPeucker(path, from, far, slack, kept);
    kept.push(far);
    douglasPeucker(path, far, to, slack, kept);
}

function drawnAt(stroke: Stroke, sample: number): Handle {
    return {
        corner: { at: roundPoint(stroke.points[sample]), roads: [] },
        sample,
    };
}

function keepStraightShortcut(
    kept: number[],
    count: number,
    from: Handle,
    to: Handle,
) {
    if (
        !kept.length &&
        count &&
        sharedRoad(from.corner, to.corner)?.bends.length
    )
        kept.push(Math.ceil(count / 2));
}

function freehand(
    stroke: Stroke,
    from: Handle,
    to: Handle,
    slack: number,
): Handle[] {
    const n = stroke.flat.length;
    const count = (to.sample - from.sample - 1 + n) % n;
    const path = [
        stroke.flatten(from.corner.at),
        ...Array.from(
            { length: count },
            (_, i) => stroke.flat[(from.sample + 1 + i) % n],
        ),
        stroke.flatten(to.corner.at),
    ];
    const kept: number[] = [];
    douglasPeucker(path, 0, path.length - 1, slack, kept);
    keepStraightShortcut(kept, count, from, to);
    return kept.map((i) => drawnAt(stroke, (from.sample + i) % n));
}

function byHand(stroke: Stroke, slack: number): Handle[] {
    const { flat } = stroke;
    const farFrom = (from: number) =>
        flat.reduce(
            (far, at, i) =>
                apart(at, flat[from]) > apart(flat[far], flat[from]) ? i : far,
            from,
        );
    const one = farFrom(0);
    const other = farFrom(one);
    const ends = [Math.min(one, other), Math.max(one, other)].map((sample) =>
        drawnAt(stroke, sample),
    );
    return [
        ends[0],
        ...freehand(stroke, ends[0], ends[1], slack),
        ends[1],
        ...freehand(stroke, ends[1], ends[0], slack),
    ];
}

function tidied(stroke: Stroke, handles: readonly Handle[], slack: number) {
    const n = stroke.flat.length;
    const canSkipWithoutJoiningRoad = (before: Handle, after: Handle) => {
        if (sharedRoad(before.corner, after.corner)) return false;
        const [from, to] = [before, after].map(({ corner }) =>
            stroke.flatten(corner.at),
        );
        const count = (after.sample - before.sample + n) % n;
        for (let i = 1; i < count; i++) {
            const at = stroke.flat[(before.sample + i) % n];
            if (offLine(at, from, to) > slack) return false;
        }
        return true;
    };
    const kept: Handle[] = [];
    handles.forEach((handle, i) => {
        const before = kept[kept.length - 1] ?? handles[handles.length - 1];
        const after = handles[i + 1] ?? kept[0] ?? handles[0];
        if (
            handle.corner.roads.length ||
            !canSkipWithoutJoiningRoad(before, after)
        )
            kept.push(handle);
    });
    return kept;
}

function problemOf(corners: Corners): SketchProblem | null {
    const { ring, problem } = traceBorder(corners);
    return problem ?? (ringProblem(ring) ? "crossing" : null);
}

function wanders(
    stroke: Stroke,
    bends: readonly Point[],
    from: number,
    to: number,
    limit: number,
): boolean {
    const n = stroke.flat.length;
    const count = ((to - from + n) % n) + 1;
    return bends.some((bend) => {
        const at = stroke.flatten(bend);
        for (let i = 0; i < count; i++)
            if (apart(at, stroke.flat[(from + i) % n]) <= limit) return false;
        return true;
    });
}

function beside(
    stroke: Stroke,
    from: RoadSnap,
    to: RoadSnap,
    first: number,
    last: number,
    limit: number,
): boolean {
    const path = roadPath(from, to);
    return path !== null && !wanders(stroke, path.bends, first, last, limit);
}

function tracksNear(
    stroke: Stroke,
    roads: readonly Road[],
    reach: number,
): Track[] {
    const { points } = stroke;
    const drawn = boxOf(points);
    const tracks: Track[] = [];
    for (const road of roads) {
        const box = boxNear(road.points, reach);
        if (!overlap(box, drawn)) continue;
        const hits = points.map((at) => {
            if (!overlap(box, [...at, ...at])) return null;
            const hit = nearestOn(road, at);
            return hit.meters <= reach ? hit : null;
        });
        if (!hits.some(Boolean)) continue;
        hits.forEach((hit, k) => {
            const next = (k + 1) % hits.length;
            const onward = hits[next];
            if (
                hit &&
                onward &&
                !beside(stroke, hit, onward, k, next, JUNCTION_REACHES * reach)
            )
                hits[next] = null;
        });
        tracks.push({ road, hits });
    }
    return tracks;
}

function runsOn(track: Track, taken: readonly boolean[], reach: number): Run[] {
    const { hits } = track;
    const n = hits.length;
    const open = (k: number) => hits[k % n] !== null && !taken[k % n];
    let origin = 0;
    while (origin < n && open(origin)) origin++;
    origin %= n;
    const runs: Run[] = [];
    let start = -1;
    for (let k = origin; k <= origin + n; k++) {
        const on = k < origin + n && open(k);
        if (on && start < 0) start = k;
        if (on || start < 0) continue;
        const count = k - start;
        const within = Array.from(
            { length: count },
            (_, i) => hits[(start + i) % n]!,
        );
        const travelled = within
            .slice(1)
            .reduce(
                (sum, hit, i) => sum + metersBetween(within[i].at, hit.at),
                0,
            );
        const score = within.reduce(
            (sum, hit) => sum + 1 - hit.meters / reach,
            0,
        );
        const overlapAt = (i: number) => (taken[i] && hits[i] ? reach : 0);
        const overlap = overlapAt((start + n - 1) % n) + overlapAt(k % n);
        if (travelled + overlap >= MIN_FOLLOW_REACHES * reach)
            runs.push({ track, start: start % n, count, score });
        start = -1;
    }
    return runs;
}

function junction(
    stroke: Stroke,
    last: Stop,
    first: Stop,
    reach: number,
): Corner | null {
    const [a, b] = [last.snap.road, first.snap.road];
    const [from, to] = [last.sample, first.sample];
    const n = stroke.points.length;
    const count = ((to - from + n) % n) + 1;
    const limit = JUNCTION_REACHES * reach;
    if ((count - 1) * stroke.grain > 2 * limit) return null;
    const near = Array.from(
        { length: count },
        (_, i) => stroke.points[(from + i) % n],
    );
    const off = (at: Point) =>
        Math.min(...near.map((sample) => metersBetween(at, sample)));
    const around = boxNear(near, limit);
    const edges = ({ points }: Road) =>
        points
            .slice(1)
            .map((end, i) => [points[i], end])
            .filter(
                (edge) =>
                    overlap(around, boxOf(edge)) &&
                    near.some(
                        (at) => project(at, edge[0], edge[1]).meters <= limit,
                    ),
            );
    const ends = (road: Road, other: Road) =>
        [road.points[0], road.points[road.points.length - 1]].filter(
            (end) => nearestOn(other, end).meters <= JUNCTION_METERS,
        );
    const others = edges(b);
    const meetings: Point[] = [
        ...edges(a).flatMap(([p, q]) =>
            others.flatMap(([r, s]) => {
                const found = crossingOf(p, q, r, s);
                return found ? [found.at] : [];
            }),
        ),
        ...ends(a, b),
        ...ends(b, a),
    ];
    const [nearest] = meetings
        .filter((at) => off(at) <= limit)
        .sort((p, q) => off(p) - off(q));
    if (!nearest) return null;
    const at = roundPoint(nearest);
    const roads = [nearestOn(a, at), nearestOn(b, at)];
    const reached =
        beside(stroke, last.snap, roads[0], from, to, limit) &&
        beside(stroke, roads[1], first.snap, from, to, limit);
    return reached ? { at, roads } : null;
}

function followed(track: Track, from: Stop, to: Stop): Stop[] {
    const n = track.hits.length;
    const gap = (to.sample - from.sample + n) % n;
    if (gap < 2) return [];
    const roadsShareBothJunctions = from.corner.roads.some(
        ({ road }) =>
            road !== track.road && to.corner.roads.some((s) => s.road === road),
    );
    if (!roadsShareBothJunctions && roadPath(from.snap, to.snap)) return [];
    const sample = (from.sample + (gap >> 1)) % n;
    const snap = track.hits[sample]!;
    const middle = { sample, snap, corner: { at: snap.at, roads: [snap] } };
    return [
        ...followed(track, from, middle),
        middle,
        ...followed(track, middle, to),
    ];
}

function assemble(
    stroke: Stroke,
    runs: readonly Run[],
    slack: number,
    joint: (last: Stop, first: Stop) => Corner | null,
): Handle[] {
    if (!runs.length) return byHand(stroke, slack);
    const n = stroke.flat.length;
    const ordered = [...runs].sort((a, b) => a.start - b.start);
    const ends = ordered.map(({ track, start, count }) =>
        [start, start + count - 1].map((at): Stop => {
            const sample = at % n;
            const snap = track.hits[sample]!;
            return { sample, snap, corner: { at: snap.at, roads: [snap] } };
        }),
    );
    ordered.forEach(({ track }, i) => {
        const j = (i + 1) % ordered.length;
        const next = ordered[j].track;
        if (next === track) return;
        const [last, first] = [ends[i][1], ends[j][0]];
        const corner = joint(last, first);
        if (!corner) return;
        ends[i][1] = { ...last, snap: corner.roads[0], corner };
        ends[j][0] = { ...first, snap: corner.roads[1], corner };
    });
    return ordered.flatMap(({ track }, i) => {
        const [from, to] = ends[i];
        const [next] = ends[(i + 1) % ends.length];
        const road = [from, ...followed(track, from, to)];
        return to.corner === next.corner
            ? road
            : [...road, to, ...freehand(stroke, to, next, slack)];
    });
}

function chosen(tracks: readonly Track[], n: number, reach: number): Run[] {
    const taken = Array.from({ length: n }, () => false);
    const runs: Run[] = [];
    let open = tracks.flatMap((track) => runsOn(track, taken, reach));
    while (open.length) {
        const best = open.reduce((a, b) => {
            if (
                a.score === b.score &&
                b.track.road.kind === "highways" &&
                a.track.road.kind !== "highways"
            )
                return b;
            return b.score > a.score ? b : a;
        });
        runs.push(best);
        for (let i = 0; i < best.count; i++) taken[(best.start + i) % n] = true;
        const cut = new Set(
            open
                .filter(
                    ({ start, count }) =>
                        (start - best.start + n) % n < best.count ||
                        (best.start - start + n) % n < count,
                )
                .map(({ track }) => track),
        );
        open = [
            ...open.filter(({ track }) => !cut.has(track)),
            ...[...cut].flatMap((track) => runsOn(track, taken, reach)),
        ];
    }
    return runs;
}

function onRoads(
    stroke: Stroke,
    { roads, zoom }: Magnet,
    slack: number,
    drawn: Corners,
): Corners {
    const reach = magnetMeters(stroke.points[0][1], zoom);
    const tracks = tracksNear(stroke, roads, reach);
    const runs = chosen(tracks, stroke.points.length, reach);
    if (!runs.length) return drawn;
    const joints = new Map<string, Corner | null>();
    const joint = (last: Stop, first: Stop) => {
        const key = `${last.sample} ${first.sample}`;
        if (!joints.has(key))
            joints.set(key, junction(stroke, last, first, reach));
        return joints.get(key) ?? null;
    };
    const attempt = (kept: readonly Run[]): Corners | null => {
        const corners = tidied(
            stroke,
            assemble(stroke, kept, slack, joint),
            slack,
        ).map(({ corner }) => corner);
        return problemOf(corners) ? null : corners;
    };
    return attempt(runs) ?? keepValidRunsStrongestFirst(runs, drawn, attempt);
}

function keepValidRunsStrongestFirst(
    runs: readonly Run[],
    drawn: Corners,
    attempt: (kept: readonly Run[]) => Corners | null,
): Corners {
    const kept: Run[] = [];
    let border = drawn;
    for (const run of runs) {
        const fitted = attempt([...kept, run]);
        if (!fitted) continue;
        kept.push(run);
        border = fitted;
    }
    return border;
}

export function sketchSnapRoomMeters(latitude: number, zoom: number) {
    return JUNCTION_REACHES * magnetMeters(latitude, zoom);
}

export function sketchBorder(
    points: readonly Point[],
    zoom: number,
    magnet: Magnet | null,
): Corners | SketchProblem {
    const stroke = strokeOf(points, zoom);
    if (!stroke) return "tooFew";
    for (const pixels of SMOOTH_PIXELS) {
        const slack = Math.max(pixels * stroke.pixel, MIN_SMOOTH_METERS);
        const drawn = tidied(stroke, byHand(stroke, slack), slack).map(
            ({ corner }) => corner,
        );
        const problem = problemOf(drawn);
        if (problem === "crossing") continue;
        if (problem) return problem;
        return magnet ? onRoads(stroke, magnet, slack, drawn) : drawn;
    }
    return "crossing";
}
