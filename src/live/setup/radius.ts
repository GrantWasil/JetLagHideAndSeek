import { circle } from "@turf/turf";

import { type Point, ringAreaSqMi } from "@/live/board";
import { closeRing } from "@/live/setup/border";
import { roundPoint } from "@/live/setup/roads";

const CORNERS = 16;
const GUIDE_SHARE = 0.999;

export function radiusPoints(center: Point, miles: number): Point[] {
    const { geometry } = circle(center, miles, {
        steps: CORNERS,
        units: "miles",
    });
    return geometry.coordinates[0]
        .slice(0, -1)
        .map(([lng, lat]) => roundPoint([lng, lat]));
}

export function guideCircle(center: Point, sqMi: number): Point[] {
    const miles = Math.sqrt(sqMi / Math.PI);
    const area = ringAreaSqMi(closeRing(radiusPoints(center, miles)));
    return radiusPoints(center, miles * Math.sqrt((sqMi * GUIDE_SHARE) / area));
}
