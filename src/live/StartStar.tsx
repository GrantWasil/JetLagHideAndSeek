import "./start.css";

const STAR =
    "M16 4.5L19.5 12.1L27.9 13.1L21.7 18.9L23.3 27.1L16 23L8.7 27.1L10.3 18.9L4.1 13.1L12.5 12.1z";

export function StartStar() {
    return (
        <svg className="start-star" viewBox="0 0 32 32" aria-hidden="true">
            <path className="start-star__edge" d={STAR} />
            <path className="start-star__face" d={STAR} />
        </svg>
    );
}
