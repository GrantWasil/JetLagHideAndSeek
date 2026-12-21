import { Image as ImageIcon, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { photoId } from "@/live/api";

export function ReplyPhoto({
    round,
    seq,
    team,
    photoIds,
    loadPhoto,
}: {
    round: number;
    seq: number;
    team: string;
    photoIds: ReadonlySet<string>;
    loadPhoto: (id: string) => Promise<Blob>;
}) {
    const id = photoId(round, seq);
    if (!photoIds.has(id)) return null;
    return (
        <PhotoView
            key={id}
            id={id}
            label={`Photo from ${team} for question ${seq}`}
            loadPhoto={loadPhoto}
        />
    );
}

type PhotoState =
    | { state: "idle" }
    | { state: "loading" }
    | { state: "shown"; url: string }
    | { state: "failed" };

function PhotoView({
    id,
    label,
    loadPhoto,
}: {
    id: string;
    label: string;
    loadPhoto: (id: string) => Promise<Blob>;
}) {
    const [photo, setPhoto] = useState<PhotoState>({ state: "idle" });
    const url = photo.state === "shown" ? photo.url : null;
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    useEffect(() => {
        if (!url) return;
        return () => URL.revokeObjectURL(url);
    }, [url]);

    const load = () => {
        setPhoto({ state: "loading" });
        loadPhoto(id).then(
            (blob) => {
                if (mounted.current) {
                    setPhoto({
                        state: "shown",
                        url: URL.createObjectURL(blob),
                    });
                }
            },
            () => {
                if (mounted.current) setPhoto({ state: "failed" });
            },
        );
    };

    if (photo.state === "shown") {
        return (
            <figure className="play-photo">
                <img src={photo.url} alt={label} />
                <button
                    type="button"
                    className="secondary compact"
                    onClick={() => setPhoto({ state: "idle" })}
                >
                    Hide photo
                </button>
            </figure>
        );
    }
    return (
        <div className="play-inline">
            <button
                type="button"
                className="secondary compact"
                onClick={() => {
                    if (photo.state !== "loading") load();
                }}
                aria-disabled={photo.state === "loading" ? true : undefined}
            >
                {photo.state === "loading" ? (
                    <LoaderCircle aria-hidden size={16} className="spin" />
                ) : (
                    <ImageIcon aria-hidden size={16} />
                )}
                {photo.state === "loading"
                    ? "Loading photo…"
                    : photo.state === "failed"
                      ? "Try photo again"
                      : "Show photo"}
            </button>
            {photo.state === "failed" ? (
                <span className="play-hint is-error" role="alert">
                    The photo didn’t load.
                </span>
            ) : null}
        </div>
    );
}
