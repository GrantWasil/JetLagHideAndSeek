import type { ReactNode } from "react";

export interface PageProps {
    title: string;
    children?: ReactNode;
    actions?: ReactNode;
    busy?: boolean;
}

export function Page({ title, children, actions, busy }: PageProps) {
    return (
        <main className="live-page" aria-busy={busy}>
            <div className="live-page-body">
                <h1>{title}</h1>
                {children}
                {actions && <div className="live-page-actions">{actions}</div>}
            </div>
        </main>
    );
}
