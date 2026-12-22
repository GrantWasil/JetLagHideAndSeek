import type { Landmark, NamedPlace } from "@/live/geography";

import type { Places } from "./judges";
import { type Coordinate, distanceMiles, METERS_PER_MILE } from "./sphere";

const MAX_NAME = 80;
const SAME_PLACE_MILES = 1000 / METERS_PER_MILE;

const nameKey = (name: string) =>
    name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

function uniqueName(name: string, taken: Set<string>): string {
    let unique = name;
    for (let n = 2; taken.has(unique); n++) {
        const suffix = ` (${n})`;
        unique = `${name.slice(0, MAX_NAME - suffix.length).trimEnd()}${suffix}`;
    }
    taken.add(unique);
    return unique;
}

export function nearbyPlaces(
    places: Places | undefined,
    center: Coordinate,
    miles: number,
): NamedPlace[] {
    if (!places) return [];
    const sorted = places.index
        .within(center, miles)
        .map((landmark) => ({
            landmark,
            miles: distanceMiles(center, landmark),
        }))
        .sort(
            (a, b) =>
                a.miles - b.miles ||
                a.landmark.name.localeCompare(b.landmark.name),
        );
    const kept: Landmark[] = [];
    const taken = new Set<string>();
    const named: NamedPlace[] = [];
    for (const { landmark } of sorted) {
        const repeat = kept.some(
            (place) =>
                nameKey(place.name) === nameKey(landmark.name) &&
                distanceMiles(place, landmark) <= SAME_PLACE_MILES,
        );
        if (repeat) continue;
        kept.push(landmark);
        named.push({
            name: uniqueName(landmark.name, taken),
            lat: landmark.lat,
            lng: landmark.lng,
        });
    }
    return named;
}
