import { type Point, type Ring, ringContains } from "./board";

function crossings(a: Point, b: Point, ring: Ring): number[] {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const [west, east] = dx < 0 ? [b[0], a[0]] : [a[0], b[0]];
    const [south, north] = dy < 0 ? [b[1], a[1]] : [a[1], b[1]];
    const found: number[] = [];
    for (let i = 1; i < ring.length; i++) {
        const [c, d] = [ring[i - 1], ring[i]];
        if (
            (c[0] < west && d[0] < west) ||
            (c[0] > east && d[0] > east) ||
            (c[1] < south && d[1] < south) ||
            (c[1] > north && d[1] > north)
        )
            continue;
        const [ex, ey] = [d[0] - c[0], d[1] - c[1]];
        const turn = dx * ey - dy * ex;
        if (turn === 0) continue;
        const along = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / turn;
        const onEdge = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / turn;
        if (along >= 0 && along <= 1 && onEdge >= 0 && onEdge <= 1)
            found.push(along);
    }
    return found.sort((x, y) => x - y);
}

export function clipPath(path: Point[], boundary: Ring): Point[][] {
    const parts: Point[][] = [];
    let part: Point[] = [];
    const finish = () => {
        if (part.length > 1) parts.push(part);
        part = [];
    };
    let inside = ringContains(boundary, path[0]);
    for (let i = 1; i < path.length; i++) {
        const [from, to] = [path[i - 1], path[i]];
        const cuts = crossings(from, to, boundary);
        if (!cuts.length) {
            if (inside) {
                if (part.length === 0) part.push(from);
                part.push(to);
            }
            continue;
        }
        const at = (along: number): Point => [
            from[0] + (to[0] - from[0]) * along,
            from[1] + (to[1] - from[1]) * along,
        ];
        const ends = [...new Set([0, ...cuts, 1])];
        for (let j = 1; j < ends.length; j++) {
            const mid = (ends[j - 1] + ends[j]) / 2;
            if (!ringContains(boundary, at(mid))) finish();
            else {
                if (part.length === 0) part.push(at(ends[j - 1]));
                part.push(at(ends[j]));
            }
        }
        inside = ringContains(boundary, to);
    }
    finish();
    return parts;
}
