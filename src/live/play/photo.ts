import { MAX_PHOTO_BYTES, MAX_PHOTO_SIDE } from "@/live/api";

export const PHOTO_ACCEPT =
    "image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,image/gif,.jpg,.jpeg,.png,.webp,.heic,.heif,.avif,.gif";

const MAX_INPUT_BYTES = 40 * 1024 * 1024;
const MAX_DECODED_SIDE = 16_384;
const MAX_DECODED_PIXELS = 100_000_000;
const QUALITIES = [0.82, 0.72, 0.62, 0.52];
const SHRINK = 0.75;
const EXTENSIONS = /\.(jpe?g|png|webp|hei[cf]|avif|gif)$/i;

export type PhotoProblem =
    | "unsupported"
    | "too-large"
    | "undecodable"
    | "too-many-pixels"
    | "encode-failed";

export const PHOTO_PROBLEM_TEXT: Record<PhotoProblem, string> = {
    unsupported:
        "That file isn't a photo this phone can read. Choose a JPEG, PNG, WebP or HEIC photo.",
    "too-large": "That file is over 40 MB. Choose a smaller photo.",
    undecodable:
        "This browser can't open that photo. Take a new one with the camera or choose a JPEG.",
    "too-many-pixels":
        "That image is too large to process. Choose a smaller photo.",
    "encode-failed": "This phone couldn't prepare the photo. Try another one.",
};

export class PhotoError extends Error {
    constructor(readonly problem: PhotoProblem) {
        super(PHOTO_PROBLEM_TEXT[problem]);
    }
}

export function inputProblem(file: {
    type: string;
    name: string;
    size: number;
}): PhotoProblem | null {
    const type = file.type.toLowerCase();
    if (type.startsWith("image/svg") || /\.svgz?$/i.test(file.name)) {
        return "unsupported";
    }
    if (type ? !type.startsWith("image/") : !EXTENSIONS.test(file.name)) {
        return "unsupported";
    }
    if (file.size === 0) return "undecodable";
    return file.size > MAX_INPUT_BYTES ? "too-large" : null;
}

export function fitWithin(
    width: number,
    height: number,
    max: number,
): { width: number; height: number } {
    const scale = Math.min(1, max / width, max / height);
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}

const SOS = 0xda;
const COM = 0xfe;
const APP0 = 0xe0;
const APP15 = 0xef;
const JFIF = [0x4a, 0x46, 0x49, 0x46, 0x00];

function isJfif(bytes: Uint8Array, body: number, end: number): boolean {
    return (
        end - body >= JFIF.length && JFIF.every((b, i) => bytes[body + i] === b)
    );
}

export function stripJpeg(bytes: Uint8Array): Uint8Array | null {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    const kept: Uint8Array[] = [bytes.subarray(0, 2)];
    let i = 2;
    while (i + 3 < bytes.length) {
        if (bytes[i] !== 0xff) return null;
        const marker = bytes[i + 1];
        if (marker === 0xff) {
            i++;
            continue;
        }
        if (marker === SOS) {
            kept.push(bytes.subarray(i));
            const out = new Uint8Array(
                kept.reduce((n, part) => n + part.length, 0),
            );
            let at = 0;
            for (const part of kept) {
                out.set(part, at);
                at += part.length;
            }
            return out;
        }
        const end = i + 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
        if (end <= i + 3 || end > bytes.length) return null;
        const metadata =
            marker === COM ||
            (marker >= APP0 &&
                marker <= APP15 &&
                !(marker === APP0 && isJfif(bytes, i + 4, end)));
        if (!metadata) kept.push(bytes.subarray(i, end));
        i = end;
    }
    return null;
}

export function jpegSize(
    bytes: Uint8Array,
): { width: number; height: number } | null {
    let i = 2;
    while (i + 8 < bytes.length && bytes[i] === 0xff) {
        const marker = bytes[i + 1];
        if (marker === SOS) return null;
        if (marker >= 0xc0 && marker <= 0xc2) {
            return {
                height: (bytes[i + 5] << 8) | bytes[i + 6],
                width: (bytes[i + 7] << 8) | bytes[i + 8],
            };
        }
        i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
    }
    return null;
}

export function toBase64(bytes: Uint8Array): string {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

export interface PreparedPhoto {
    base64: string;
    bytes: number;
    width: number;
    height: number;
    url: string;
}

async function decode(file: File): Promise<HTMLImageElement> {
    const url = URL.createObjectURL(file);
    try {
        const image = new Image();
        image.decoding = "async";
        image.src = url;
        await image.decode();
        return image;
    } catch {
        throw new PhotoError("undecodable");
    } finally {
        URL.revokeObjectURL(url);
    }
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
    return new Promise((resolve, reject) =>
        canvas.toBlob(
            (blob) =>
                blob ? resolve(blob) : reject(new PhotoError("encode-failed")),
            "image/jpeg",
            quality,
        ),
    );
}

export async function preparePhoto(file: File): Promise<PreparedPhoto> {
    const problem = inputProblem(file);
    if (problem) throw new PhotoError(problem);
    const image = await decode(file);
    const { naturalWidth: w, naturalHeight: h } = image;
    if (w === 0 || h === 0) throw new PhotoError("undecodable");
    if (Math.max(w, h) > MAX_DECODED_SIDE || w * h > MAX_DECODED_PIXELS) {
        throw new PhotoError("too-many-pixels");
    }
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new PhotoError("encode-failed");
    let side = MAX_PHOTO_SIDE;
    for (let attempt = 0; attempt < 4; attempt++) {
        const size = fitWithin(w, h, side);
        canvas.width = size.width;
        canvas.height = size.height;
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, size.width, size.height);
        context.drawImage(image, 0, 0, size.width, size.height);
        for (const quality of QUALITIES) {
            const blob = await encode(canvas, quality);
            const clean = stripJpeg(new Uint8Array(await blob.arrayBuffer()));
            if (!clean) throw new PhotoError("encode-failed");
            if (clean.length > MAX_PHOTO_BYTES) continue;
            const dims = jpegSize(clean);
            if (!dims || Math.max(dims.width, dims.height) > MAX_PHOTO_SIDE) {
                throw new PhotoError("encode-failed");
            }
            return {
                base64: toBase64(clean),
                bytes: clean.length,
                ...dims,
                url: URL.createObjectURL(
                    new Blob([clean], { type: "image/jpeg" }),
                ),
            };
        }
        side = Math.round(side * SHRINK);
    }
    throw new PhotoError("encode-failed");
}
