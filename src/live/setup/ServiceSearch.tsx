import { Search } from "lucide-react";
import type { Ref } from "react";

/** The service panel leaves Escape to a field that carries this. */
export const OWN_ESCAPE = "data-own-escape";

export function SearchField({
    value,
    onChange,
    onCancel,
    label,
    placeholder,
    ref,
}: {
    value: string;
    onChange: (value: string) => void;
    onCancel?: () => void;
    label: string;
    placeholder: string;
    ref?: Ref<HTMLInputElement>;
}) {
    const onEscape = value ? () => onChange("") : onCancel;
    return (
        <label className="search-field">
            <Search aria-hidden size={18} />
            <input
                ref={ref}
                type="search"
                value={value}
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === "Escape") onEscape?.();
                }}
                {...{ [OWN_ESCAPE]: onEscape ? "" : undefined }}
                placeholder={placeholder}
                aria-label={label}
                autoComplete="off"
                enterKeyHint="search"
            />
        </label>
    );
}
