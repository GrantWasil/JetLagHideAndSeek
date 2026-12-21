import { MAX_PHOTO_BYTES, MAX_PHOTO_SIDE } from "@/live/api";

export type PhotoProblem = "too-large" | "not-jpeg" | "metadata" | "too-wide";

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const FRAMES = new Set([0xc0, 0xc1, 0xc2]);
const TABLES = new Set([0xc4, 0xdb, 0xdd]);
const ALLOWED_APP: ReadonlyMap<number, string> = new Map([
    [0xe0, "JFIF\0"],
    [0xe2, "ICC_PROFILE\0"],
    [0xee, "Adobe"],
]);

function startsWith(
    bytes: Uint8Array,
    at: number,
    end: number,
    text: string,
): boolean {
    if (end - at < text.length) return false;
    for (let i = 0; i < text.length; i++) {
        if (bytes[at + i] !== text.charCodeAt(i)) return false;
    }
    return true;
}

function scanEnd(bytes: Uint8Array, from: number): number {
    let i = from;
    while (i + 1 < bytes.length) {
        if (bytes[i] !== 0xff) {
            i++;
            continue;
        }
        const next = bytes[i + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) i += 2;
        else if (next === 0xff) i++;
        else return i;
    }
    return bytes.length;
}

export function photoProblem(bytes: Uint8Array): PhotoProblem | null {
    if (bytes.length > MAX_PHOTO_BYTES) return "too-large";
    if (bytes[0] !== 0xff || bytes[1] !== SOI) return "not-jpeg";
    let frame = false;
    let scan = false;
    let i = 2;
    while (i + 1 < bytes.length) {
        if (bytes[i] !== 0xff) return "not-jpeg";
        const marker = bytes[i + 1];
        if (marker === 0xff) {
            i++;
            continue;
        }
        if (marker === EOI) {
            return frame && scan && i + 2 === bytes.length ? null : "not-jpeg";
        }
        if (i + 3 >= bytes.length) return "not-jpeg";
        const length = (bytes[i + 2] << 8) | bytes[i + 3];
        const body = i + 4;
        const end = i + 2 + length;
        if (length < 2 || end > bytes.length) return "not-jpeg";
        if (marker >= 0xe0 && marker <= 0xef) {
            const signature = ALLOWED_APP.get(marker);
            if (!signature || !startsWith(bytes, body, end, signature)) {
                return "metadata";
            }
        } else if (FRAMES.has(marker)) {
            if (frame || length < 8) return "not-jpeg";
            frame = true;
            const height = (bytes[body + 1] << 8) | bytes[body + 2];
            const width = (bytes[body + 3] << 8) | bytes[body + 4];
            if (height === 0 || width === 0) return "not-jpeg";
            if (Math.max(height, width) > MAX_PHOTO_SIDE) return "too-wide";
        } else if (marker === SOS) {
            if (!frame) return "not-jpeg";
            scan = true;
            i = scanEnd(bytes, end);
            continue;
        } else if (!TABLES.has(marker)) {
            return marker === 0xfe ? "metadata" : "not-jpeg";
        }
        i = end;
    }
    return "not-jpeg";
}

export function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}
