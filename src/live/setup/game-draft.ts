import type { Setup } from "@/live/board";
import { MAX_PUBLIC_NAME_LENGTH, publicNameSchema } from "@/live/directory";
import {
    type DayInput,
    MAX_PLAY_DAYS,
    type PlayDay,
    type SuggestionMethod,
    type SuggestionSettings,
} from "@/live/plan";
import { type DayDraft, validDay } from "@/live/setup/DayFields";
import {
    type Basis,
    denverToday,
    fieldErrors,
    formatDate,
    initialSetup,
    previewSetup,
    reduceSetup,
    type SetupAction,
    type SetupState,
    type SuggestAction,
    suggestionChanges,
} from "@/live/setup/draft";
import {
    parseTime,
    reopenForm,
    type SuggestForm,
    suggestForm,
    type SuggestMode,
} from "@/live/setup/suggest-request";
import { type Catalog, dateProblem } from "@/live/transit";

type Hours = Pick<DayDraft, "start" | "end">;

interface LaterDay {
    key: number;
    day: DayDraft;
}

interface UsedSuggestion {
    settings: SuggestionSettings;
    madeFor: Hours;
    startBefore: string;
    plannedFromStart: boolean;
}

export interface Approval {
    template: Setup;
    days: DayInput[];
}

export interface GameDraft {
    name: string;
    setup: SetupState;
    hours: Hours;
    laterDays: readonly LaterDay[];
    used: UsedSuggestion | null;
    approval: Approval | null;
}

export type GameAction =
    | Exclude<SetupAction, SuggestAction | { type: "date" }>
    | { type: "name"; name: string }
    | { type: "firstDay"; day: DayDraft }
    | { type: "laterDay"; key: number; day: DayDraft }
    | { type: "addDay" }
    | { type: "removeDay"; key: number }
    | { type: "sortDays" }
    | {
          type: "useSuggestion";
          suggest: SuggestAction;
          settings: SuggestionSettings;
          start: string;
      }
    | { type: "approve"; approval: Approval };

export interface FieldProblem {
    fieldId: string;
    text: string;
    day?: number;
}

export const NAME_FIELD = "setup-name";

const DEFAULT_HOURS: Hours = { start: "10:00", end: "17:00" };
const GAME_NAMES = [
    "Mile High Dash",
    "Front Range Chase",
    "Bluebird Day Hunt",
    "Columbine Caper",
    "Magpie Getaway",
    "Bighorn Breakaway",
    "Aspen Escape",
    "Sunshine Scramble",
];

export function startGame(catalog: Catalog, random = Math.random): GameDraft {
    return {
        name: GAME_NAMES[Math.floor(random() * GAME_NAMES.length)],
        setup: initialSetup(catalog, denverToday(catalog.timezone)),
        hours: DEFAULT_HOURS,
        laterDays: [],
        used: null,
        approval: null,
    };
}

export function gameDays({ setup, hours, laterDays }: GameDraft): DayDraft[] {
    return [
        { date: setup.draft.date, ...hours },
        ...laterDays.map(({ day }) => day),
    ];
}

export function usedSuggestion({
    setup,
    used,
}: GameDraft): UsedSuggestion | null {
    return setup.draft.suggested && used;
}

export function addDays(date: string, count: number): string {
    const day = new Date(`${date}T12:00:00Z`);
    day.setUTCDate(day.getUTCDate() + count);
    return day.toISOString().slice(0, 10);
}

function nextDate(catalog: Catalog, game: GameDraft): string {
    const latest = gameDays(game)
        .map(({ date }) => date)
        .filter((date) => !dateProblem(catalog, date))
        .reduce((a, b) => (a > b ? a : b), game.setup.lastValidDate);
    const next = addDays(latest, 1);
    return dateProblem(catalog, next) ? "" : next;
}

function editGame(
    catalog: Catalog,
    game: GameDraft,
    action: Exclude<GameAction, { type: "name" | "approve" }>,
): GameDraft {
    const { setup, hours, laterDays, used } = game;
    switch (action.type) {
        case "firstDay": {
            const { date, start, end } = action.day;
            return {
                ...game,
                setup:
                    date === setup.draft.date
                        ? setup
                        : reduceSetup(catalog, setup, { type: "date", date }),
                hours: { start, end },
                used:
                    used && start !== hours.start
                        ? { ...used, startBefore: start }
                        : used,
            };
        }
        case "laterDay":
            return {
                ...game,
                laterDays: laterDays.map((later) =>
                    later.key === action.key
                        ? { ...later, day: action.day }
                        : later,
                ),
            };
        case "addDay":
            if (laterDays.length >= MAX_PLAY_DAYS - 1) return game;
            return {
                ...game,
                laterDays: [
                    ...laterDays,
                    {
                        key:
                            Math.max(0, ...laterDays.map(({ key }) => key)) + 1,
                        day: {
                            date: nextDate(catalog, game),
                            ...DEFAULT_HOURS,
                        },
                    },
                ],
            };
        case "removeDay":
            return {
                ...game,
                laterDays: laterDays.filter(({ key }) => key !== action.key),
            };
        case "sortDays":
            return {
                ...game,
                laterDays: [...laterDays].sort((a, b) =>
                    a.day.date < b.day.date ? -1 : 1,
                ),
            };
        case "useSuggestion": {
            const next = { ...hours, start: action.start };
            return {
                ...game,
                setup: reduceSetup(catalog, setup, action.suggest),
                hours: next,
                used: {
                    settings: action.settings,
                    madeFor: next,
                    startBefore:
                        usedSuggestion(game)?.startBefore ?? hours.start,
                    plannedFromStart: action.suggest.border !== undefined,
                },
            };
        }
        case "undoSuggestion": {
            const current = usedSuggestion(game);
            if (!current) return game;
            return {
                ...game,
                setup: reduceSetup(catalog, setup, action),
                hours: { ...hours, start: current.startBefore },
                used: null,
            };
        }
        default:
            return { ...game, setup: reduceSetup(catalog, setup, action) };
    }
}

export function reduceGame(
    catalog: Catalog,
    game: GameDraft,
    action: GameAction,
): GameDraft {
    if (action.type === "name") return { ...game, name: action.name };
    if (action.type === "approve")
        return { ...game, approval: action.approval };
    return { ...editGame(catalog, game, action), approval: null };
}

function nameProblem(name: string): string | null {
    const parsed = publicNameSchema.safeParse(name);
    if (parsed.success) return null;
    const { length } = name.trim();
    if (length === 0) return "Enter a name for this game.";
    if (length > MAX_PUBLIC_NAME_LENGTH)
        return `Use ${MAX_PUBLIC_NAME_LENGTH} characters or fewer in the name.`;
    return `${parsed.error.issues[0].message}.`;
}

function dayProblem(
    catalog: Catalog,
    game: GameDraft,
    index: number,
): FieldProblem | null {
    const days = gameDays(game);
    const { date, start, end } = days[index];
    const { draft, lastValidDate } = game.setup;
    const id = index === 0 ? "setup-date" : `setup-day-${index + 1}`;
    const problem = (text: string, field = "") => ({
        fieldId: id + field,
        text,
        day: index + 1,
    });
    const dateText = fieldErrors(catalog, { ...draft, date }).date;
    if (dateText) return problem(dateText);
    if (parseTime(start) === null)
        return problem("Enter a start time.", "-start");
    if (parseTime(end) === null) return problem("Enter an end time.", "-end");
    if (!validDay(days[index]))
        return problem("Choose an end time after the start time.", "-end");
    if (index === 0) return null;
    if (date < lastValidDate)
        return problem(
            `Choose a date after ${formatDate(lastValidDate)}, your first day.`,
        );
    const earlier = [lastValidDate, ...days.slice(1, index).map((d) => d.date)];
    return earlier.includes(date)
        ? problem(`${formatDate(date)} is already a day in this game.`)
        : null;
}

/** Every field to fix, from the top of the Game tab down. */
export function gameProblems(
    catalog: Catalog,
    game: GameDraft,
): FieldProblem[] {
    const { hidingMinutes, radiusMiles } = fieldErrors(
        catalog,
        game.setup.draft,
    );
    const name = nameProblem(game.name);
    return [
        name && { fieldId: NAME_FIELD, text: name },
        ...gameDays(game).map((_, index) => dayProblem(catalog, game, index)),
        hidingMinutes && {
            fieldId: "setup-hidingMinutes",
            text: hidingMinutes,
        },
        radiusMiles && { fieldId: "setup-radiusMiles", text: radiusMiles },
    ].filter((problem) => !!problem);
}

type Change = Basis | "hours";

const IGNORED: Record<SuggestionMethod, readonly Change[]> = {
    spaced: ["start", "hiding time", "hours"],
    varied: ["start"],
    fixed: [],
};

export function staleReasons(game: GameDraft): Change[] {
    const used = usedSuggestion(game);
    if (!used) return [];
    const { settings, madeFor } = used;
    const changes: Change[] = suggestionChanges(game.setup);
    const { start, end } = game.hours;
    if (start !== madeFor.start || end !== madeFor.end) changes.push("hours");
    const ignored = IGNORED[settings.start];
    return changes.filter((change) => !ignored.includes(change));
}

/** The rules every day shares: all chosen lines and only hand exclusions. */
export function sharedTemplate(catalog: Catalog, { setup }: GameDraft): Setup {
    return previewSetup(catalog, {
        ...setup,
        draft: { ...setup.draft, suggested: null },
    });
}

export function openForm(
    game: GameDraft,
    mode: SuggestMode = "inside",
): SuggestForm {
    const { size, startStopId } = game.setup.draft;
    const form = suggestForm(size, mode);
    if (mode === "fromStart")
        return {
            ...form,
            startId: startStopId ?? null,
            time: game.hours.start,
        };
    const used = usedSuggestion(game);
    if (used) {
        form.chosenRoutesOnly = used.settings.chosenRoutesOnly;
        if (!used.plannedFromStart) {
            form.start = used.settings.start;
            form.limit = String(used.settings.limit);
        }
    }
    return { ...reopenForm(form, game.setup), time: game.hours.start };
}

export function trialDay(day: PlayDay, form: SuggestForm): PlayDay | null {
    if (form.start !== "fixed") return day;
    const startMinute = parseTime(form.time);
    return startMinute === null ? null : { ...day, startMinute };
}
