import type { Board } from "./board";
import type { Command, TeamView } from "./protocol";

type Body<T extends Command> = T extends Command
    ? Omit<T, "id" | "expectedRevision" | "by">
    : never;

export type CommandBody = Body<Command>;

export interface Review {
    title: string;
    detail: string;
    warning?: string;
    confirm: string;
}

export interface RoundScreenProps {
    board: Board;
    view: TeamView;
    photoIds: readonly string[];
    now: number;
    connected: boolean;
    busy: boolean;
    onCommand: (
        body: CommandBody,
        review: Review,
        photo?: string,
    ) => Promise<boolean>;
    onTeam: () => void;
    onGames?: () => void;
    loadDayBoard: (key: string, signal: AbortSignal) => Promise<Board>;
    loadPhoto: (id: string) => Promise<Blob>;
    /** Names this team's game in private storage on this phone. */
    storageKey?: string;
}
