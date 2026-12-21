import * as turf from "@turf/turf";
import { expect, test } from "vitest";

import { geoSpatialVoronoi } from "@/maps/geo-utils";

function globeSamples(count: number) {
    const goldenAngle = 180 * (3 - Math.sqrt(5));
    return turf.points(
        Array.from({ length: count }, (_, i) => [
            ((i * goldenAngle) % 360) - 180,
            ((i + 0.5) * 160) / count - 80,
        ]),
    );
}

test("projected Voronoi cells contain the samples nearest their generators", () => {
    const basePoints = globeSamples(25);
    const voronoi = geoSpatialVoronoi(basePoints);

    expect(voronoi.features).toHaveLength(basePoints.features.length);

    for (const point of globeSamples(2500).features) {
        const voronoiIndex = voronoi.features.findIndex((feature) =>
            turf.booleanPointInPolygon(point, feature),
        );
        const nearestBasePoint = turf.nearestPoint(point, basePoints);
        expect(voronoiIndex, point.geometry.coordinates.join(", ")).toBe(
            nearestBasePoint.properties.featureIndex,
        );
    }
});
