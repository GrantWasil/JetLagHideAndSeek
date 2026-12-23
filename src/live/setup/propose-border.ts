import {
    type Point,
    ringAreaSqMi,
    ringContains,
    ringProblem,
    type Size,
    SIZE_GUIDANCE,
} from "@/live/board";
import {
    borderFromRing,
    closeRing,
    type Corners,
    type EditableBorder,
    traceBorder,
} from "@/live/setup/border";
import { fitToGuide } from "@/live/setup/border-size";
import { METERS_PER_DEGREE, type Road, roundPoint } from "@/live/setup/roads";
import { sketchBorder, sketchSnapRoomMeters } from "@/live/setup/sketch";
import type { Mode } from "@/live/transit";

const METERS_PER_MILE = 1609.344;
const SNAP_ZOOM = 11;
const ROUND_SIDES = 16;
const MIN_SIDE_SHARE = 0.04;
const PARALLEL = 1e-9;
const TOUCH_METERS = 1;
const MAX_MARGIN_SHARE = 0.25;

interface Place {
    lat: number;
    lng: number;
}

export interface BorderInput {
    size: Size;
    start: Place;
    stops: readonly (Place & { mode: Mode })[];
    radiusMiles: number;
    roads: readonly Road[];
}

type OffsetMeters = readonly [east: number, north: number];

interface HalfPlane {
    facing: OffsetMeters;
    reach: number;
}

const COMPASS = Array.from({ length: ROUND_SIDES }, (_, i): OffsetMeters => {
    const angle = (2 * Math.PI * i) / ROUND_SIDES;
    return [Math.cos(angle), Math.sin(angle)];
});

const usable = ({ lat, lng }: Place) =>
    Math.abs(lat) < 85 && Math.abs(lng) <= 180;

const dot = (a: OffsetMeters, b: OffsetMeters) => a[0] * b[0] + a[1] * b[1];
const cross = (a: OffsetMeters, b: OffsetMeters) => a[0] * b[1] - a[1] * b[0];
const between = (a: OffsetMeters, b: OffsetMeters): OffsetMeters => [
    b[0] - a[0],
    b[1] - a[1],
];
const apart = (a: OffsetMeters, b: OffsetMeters) =>
    Math.hypot(a[0] - b[0], a[1] - b[1]);

function median(values: readonly number[]): number {
    return [...values].sort((a, b) => a - b)[values.length >> 1];
}

function hullOf(places: readonly OffsetMeters[]): OffsetMeters[] {
    const sorted = [...places]
        .sort((a, b) => a[0] - b[0] || a[1] - b[1])
        .filter((place, i, all) => !i || apart(place, all[i - 1]) > 0);
    if (sorted.length < 3) return sorted;
    const chain = (line: readonly OffsetMeters[]) => {
        const kept: OffsetMeters[] = [];
        for (const place of line) {
            while (kept.length > 1) {
                const [before, last] = kept.slice(-2);
                if (cross(between(before, last), between(before, place)) > 0)
                    break;
                kept.pop();
            }
            kept.push(place);
        }
        return kept.slice(0, -1);
    };
    return [...chain(sorted), ...chain(sorted.reverse())];
}

function sidesOf(hull: readonly OffsetMeters[], room: number): HalfPlane[] {
    const facings = [...COMPASS];
    if (hull.length > 1)
        hull.forEach((at, i) => {
            const [east, north] = between(at, hull[(i + 1) % hull.length]);
            const length = Math.hypot(east, north);
            facings.push([north / length, -east / length]);
        });
    const around = facings
        .map((facing) => ({ facing, angle: Math.atan2(facing[1], facing[0]) }))
        .sort((a, b) => a.angle - b.angle)
        .map(({ facing }) => facing);
    return around
        .filter(
            (facing, i) =>
                cross(facing, around[(i + 1) % around.length]) > PARALLEL,
        )
        .map((facing) => ({
            facing,
            reach: room + Math.max(...hull.map((place) => dot(place, facing))),
        }));
}

function cornersOf(sides: readonly HalfPlane[]): OffsetMeters[] {
    return sides.map((a, i) => {
        const b = sides[(i + 1) % sides.length];
        const spread = cross(a.facing, b.facing);
        return [
            (a.reach * b.facing[1] - b.reach * a.facing[1]) / spread,
            (b.reach * a.facing[0] - a.reach * b.facing[0]) / spread,
        ];
    });
}

function withoutShortSides(sides: readonly HalfPlane[]): readonly HalfPlane[] {
    const n = sides.length;
    const corners = cornersOf(sides);
    const lengths = corners.map((corner, i) =>
        apart(corner, corners[(i + n - 1) % n]),
    );
    const least = MIN_SIDE_SHARE * lengths.reduce((sum, at) => sum + at, 0);
    let shortest = -1;
    lengths.forEach((length, i) => {
        const before = sides[(i + n - 1) % n].facing;
        const after = sides[(i + 1) % n].facing;
        if (
            length < least &&
            dot(before, after) > -PARALLEL &&
            (shortest < 0 || length < lengths[shortest])
        )
            shortest = i;
    });
    return shortest < 0
        ? sides
        : withoutShortSides(sides.filter((_, i) => i !== shortest));
}

function entersCore(
    from: OffsetMeters,
    to: OffsetMeters,
    core: readonly HalfPlane[],
): boolean {
    let [enter, leave] = [0, 1];
    for (const { facing, reach } of core) {
        const gap = reach - dot(from, facing);
        const step = dot(between(from, to), facing);
        if (step > 0) leave = Math.min(leave, gap / step);
        else if (step < 0) enter = Math.max(enter, gap / step);
        else if (gap <= 0) return false;
    }
    return enter < leave;
}

export function proposeBorder({
    size,
    start,
    stops,
    radiusMiles,
    roads,
}: BorderInput): EditableBorder | null {
    const options = stops.filter(usable);
    if (!usable(start) || !options.length) return null;

    const eastMeters =
        METERS_PER_DEGREE * Math.cos((start.lat * Math.PI) / 180);
    const flatten = ({ lat, lng }: Place): OffsetMeters => [
        (lng - start.lng) * eastMeters,
        (lat - start.lat) * METERS_PER_DEGREE,
    ];
    const unflatten = ([east, north]: OffsetMeters): Point =>
        roundPoint([
            start.lng + east / eastMeters,
            start.lat + north / METERS_PER_DEGREE,
        ]);

    const {
        areaSqMi: [, ceiling],
        stops: [minimum],
    } = SIZE_GUIDANCE[size];
    const guideRadius = METERS_PER_MILE * Math.sqrt(ceiling / Math.PI);
    const magnet = { roads, zoom: SNAP_ZOOM };
    const snapRoom = sketchSnapRoomMeters(start.lat, SNAP_ZOOM);
    const room = Math.min(
        radiusMiles * METERS_PER_MILE + snapRoom,
        MAX_MARGIN_SHARE * guideRadius,
    );
    const outlineOf = (hull: readonly OffsetMeters[]) =>
        cornersOf(withoutShortSides(sidesOf(hull, room))).map(unflatten);
    const areaOf = (corners: Corners) =>
        ringAreaSqMi(traceBorder(corners).ring);

    const origin: OffsetMeters = [0, 0];
    const all = options.map(flatten);
    const connected = all.filter(
        (p) =>
            apart(p, origin) <= guideRadius ||
            all.some((other) => p !== other && apart(p, other) <= guideRadius),
    );
    const places = connected.length >= minimum ? connected : all;
    let hull = hullOf([origin, ...places]);
    let outline = outlineOf(hull);
    if (ringAreaSqMi(closeRing(outline)) > ceiling) {
        const middle: OffsetMeters = [
            median(places.map(([east]) => east)),
            median(places.map(([, north]) => north)),
        ];
        places.sort(
            (a, b) =>
                apart(a, middle) - apart(b, middle) ||
                a[0] - b[0] ||
                a[1] - b[1],
        );
        hull = [origin];
        outline = outlineOf(hull);
        for (const place of places) {
            const wider = hullOf([...hull, place]);
            if (!wider.includes(place)) continue;
            const around = outlineOf(wider);
            if (ringAreaSqMi(closeRing(around)) > ceiling) continue;
            [hull, outline] = [wider, around];
        }
    }
    const drawn = borderFromRing(closeRing(outline));
    if (!roads.length) return drawn;

    const sketched = sketchBorder(drawn.ring, SNAP_ZOOM, magnet);
    if (typeof sketched === "string") return drawn;
    const corners =
        areaOf(sketched) > ceiling
            ? fitToGuide(sketched, ceiling, magnet)
            : sketched;
    if (!corners) return drawn;
    const { ring, problem } = traceBorder(corners);
    const core = sidesOf(hull, room - snapRoom - TOUCH_METERS);
    const line = ring.map(([lng, lat]) => flatten({ lat, lng }));
    const clear =
        !problem &&
        !ringProblem(ring) &&
        ringContains(ring, [start.lng, start.lat]) &&
        line.every((at, i) => !i || !entersCore(line[i - 1], at, core));
    return clear ? { ring, corners } : drawn;
}
