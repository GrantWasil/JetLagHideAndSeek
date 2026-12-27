import type { ReactNode } from "react";

import {
    type Board,
    computeFit,
    DEFAULT_HIDING_MINUTES,
    DEFAULT_RADIUS_MILES,
} from "@/live/board";
import { borderStops } from "@/live/geography";
import { formatArea, SIZE_LABEL } from "@/live/setup/draft";

import { formatCount, formatMiles } from "./stops";
import { Out } from "./ui";

const SOURCES = {
    base: "https://www.scribd.com/document/1096368575/HIDE-SEEK-OFFICIAL-RULEBOOK-pdf",
    summary: "https://jetlag.denull.ru/en/rules/",
    volOne: "https://rules.jetlagthegame.com/expansion/",
    publisher:
        "https://store.nebula.tv/products/jet-lag-the-game-hide-and-seek-transit-game",
    census: "https://tigerweb.geo.census.gov/",
    rtd: "https://www.rtd-denver.com/open-records/open-spatial-information/gtfs",
};

const SECTIONS = [
    { id: "rules-agree", tab: "Agree", title: "Agree before you start" },
    { id: "rules-official", tab: "Official", title: "Official rules" },
    { id: "rules-denver", tab: "Denver", title: "Denver changes" },
    { id: "rules-house", tab: "House", title: "House rules" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

function jumpTo(id: SectionId) {
    const heading = document.getElementById(id);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
}

function Section({ id, children }: { id: SectionId; children: ReactNode }) {
    return (
        <section className="rules-section" aria-labelledby={id}>
            <h3 id={id} tabIndex={-1}>
                {SECTIONS.find((section) => section.id === id)?.title}
            </h3>
            {children}
        </section>
    );
}

function Topic({ title, children }: { title: string; children: ReactNode }) {
    return (
        <>
            <h4>{title}</h4>
            <ul className="play-rules">{children}</ul>
        </>
    );
}

interface Setting {
    label: string;
    value: string;
    book: string;
    notice: string | null;
}

function boardSettings({ setup, stops }: Board): Setting[] {
    const { size, hidingMinutes, radiusMiles, boundary } = setup;
    const fit = computeFit(size, boundary, stops);
    const range = ([low, high]: [number, number]) =>
        `${formatCount(low)} to ${formatCount(high)}`;
    return [
        {
            label: "Hiding time",
            value: `${hidingMinutes} min`,
            book: `Book default ${DEFAULT_HIDING_MINUTES[size]} min`,
            notice:
                hidingMinutes !== DEFAULT_HIDING_MINUTES[size]
                    ? "House setting."
                    : null,
        },
        {
            label: "Zone radius",
            value: formatMiles(radiusMiles),
            book: `Book default ${formatMiles(DEFAULT_RADIUS_MILES)}`,
            notice:
                radiusMiles !== DEFAULT_RADIUS_MILES ? "House setting." : null,
        },
        {
            label: "Map area",
            value: `${formatArea(fit.areaSqMi)} sq mi`,
            book: `Book suggests ${range(fit.guidance.areaSqMi)} sq mi`,
            notice:
                fit.area !== "within" ? "Outside the suggested range." : null,
        },
        {
            label: "Hiding stops",
            value: formatCount(stops.length),
            book: `Book suggests ${range(fit.guidance.stops)}`,
            notice:
                fit.stops !== "within" ? "Outside the suggested range." : null,
        },
    ];
}

function BoardSettings({ board }: { board: Board }) {
    const { setup, startStop } = board;
    const crossing = borderStops(
        board.stops,
        setup.boundary,
        setup.radiusMiles,
    ).length;
    return (
        <>
            <h4>This {SIZE_LABEL[setup.size]} game’s settings</h4>
            <dl className="rules-settings">
                {boardSettings(board).map((setting) => (
                    <div key={setting.label}>
                        <dt>{setting.label}</dt>
                        <dd>
                            <strong className="num">{setting.value}</strong>
                            <span
                                className="num"
                                data-changed={setting.notice ? true : undefined}
                            >
                                {setting.notice && setting.notice + " "}
                                {setting.book}
                            </span>
                        </dd>
                    </div>
                ))}
            </dl>
            {crossing > 0 ? (
                <p>
                    {crossing === 1
                        ? "1 hiding zone crosses"
                        : `${formatCount(crossing)} hiding zones cross`}{" "}
                    the game border. The app keeps the full circle. Agree
                    whether hiders must stay on the map side.
                </p>
            ) : null}
            {startStop ? (
                <p>
                    The meeting point is <strong>{startStop.name}</strong>. It
                    stays there when you swap roles.
                </p>
            ) : null}
        </>
    );
}

export function RulesPage({ board }: { board: Board }) {
    return (
        <>
            <nav className="rules-nav" aria-label="Rules sections">
                {SECTIONS.map(({ id, tab }) => (
                    <button
                        key={id}
                        type="button"
                        className="play-chip"
                        onClick={() => jumpTo(id)}
                    >
                        {tab}
                    </button>
                ))}
            </nav>
            <div className="rules-body">
                <Section id="rules-agree">
                    <p>
                        Before the first round, make sure both teams agree on
                        these choices.
                    </p>
                    <ul className="play-rules">
                        <li>
                            <strong>One map for places.</strong> Everyone looks
                            up places, icons and names in the same map app. Use{" "}
                            <Out href={SOURCES.census}>Census lines</Out> for
                            counties and cities, and{" "}
                            <Out href={SOURCES.rtd}>RTD</Out> for stops.
                        </li>
                        <li>
                            <strong>The deck.</strong> Decide whether to add
                            Vol. 1 to the base deck and which cards to leave
                            out.
                        </li>
                        <li>
                            <strong>Travel and finishes.</strong> Decide whether
                            to use the Denver agreement under House rules. It
                            keeps travel open and limits where hiders finish.
                        </li>
                        <li>
                            <strong>House rules.</strong> Say which of the
                            optional rules below are on.
                        </li>
                        <li>
                            <strong>Turns and time.</strong> Give each team the
                            same number of turns hiding. Set rest breaks and a
                            hard stop if you need one. Team A hides first in
                            this app.
                        </li>
                        <li>
                            <strong>Seeker tracking.</strong> Seekers share
                            their live location with the hiders in another app.
                            Swap who shares when you swap roles.
                        </li>
                    </ul>
                </Section>

                <Section id="rules-official">
                    <p>
                        A short summary of the base game and Vol. 1, in miles.
                        Your printed rules and cards win if they differ.
                    </p>
                    <Topic title="Start">
                        <li>
                            Hiders get 30 minutes in a Small game and 60 in a
                            Medium game.
                        </li>
                        <li>
                            They must be at a hiding stop when time runs out.
                            Their zone is the quarter mile around it.
                        </li>
                        <li>
                            The next round starts where the last hiders were
                            caught, after up to 10 minutes to hand over.
                        </li>
                    </Topic>
                    <Topic title="Questions">
                        <li>
                            Seekers ask one question at a time and wait for the
                            answer.
                        </li>
                        <li>
                            Hiders answer truthfully unless a card says
                            otherwise. They have 5 minutes, or 10 for a photo.
                        </li>
                        <li>
                            An on-time “unable” reply earns the photo draw if
                            the subject is missing from the zone or endgame
                            rules keep the hiders from reaching the required
                            spot.
                        </li>
                        <li>
                            If an answer is late, hiding time pauses until it
                            arrives and the hiders draw no cards for it.
                        </li>
                        <li>
                            After an answer, hiders draw and keep the number of
                            cards printed for that question type. If seekers
                            repeat a question in the same round, hiders do the
                            whole draw twice the second time and three times the
                            third.
                        </li>
                        <li>
                            Matching and Measuring use each team’s own nearest
                            place. Radar and Thermometer use where people are,
                            in a straight line.
                        </li>
                        <li>
                            Ask the transit line question while you’re riding.
                            The answer is yes only if that service stops at the
                            hiders’ station.
                        </li>
                        <li>
                            A question can have nothing on the map to match or
                            measure. It’s still allowed. It rules nothing out,
                            and the hiders still draw if they answer on time.
                        </li>
                        <li>
                            A veto earns no draw. Asking the same question again
                            counts as a repeat. Vol. 1’s Gilded Inquiry removes
                            the question for the round.
                        </li>
                        <li>
                            Randomize replaces the question with another unused
                            one from the same family. The original stays unused.
                        </li>
                        <li>Nobody uses Google Street View.</li>
                    </Topic>
                    <Topic title="Endgame and catch">
                        <li>
                            The endgame starts when the seekers are in the zone
                            and off transit. The hiders then stay in one spot.
                        </li>
                        <li>
                            The spot must be open to the public and within 10
                            feet of a path or road on the map.
                        </li>
                        <li>
                            If staying put makes a question impossible, the
                            hiders say so within the time limit and still draw.
                        </li>
                        <li>
                            It’s a catch when the seekers spot the hiders and
                            get within 5 feet. Reaching the zone isn’t enough.
                        </li>
                    </Topic>
                    <Topic title="Cards and scoring">
                        <li>
                            Hiders hold up to six cards unless a card changes
                            that. Follow each card’s cost and timing.
                        </li>
                        <li>
                            Hiding time runs from the end of the hiding period
                            to the catch, minus pauses. Add the time bonuses
                            still in hand.
                        </li>
                        <li>
                            Compare each team’s longest single round. Don’t add
                            rounds together.
                        </li>
                        <li>
                            <strong>Vol. 1 percentages.</strong> Work out each
                            one from hiding time without any other bonus, then
                            add them.
                        </li>
                        <li>
                            <strong>Vol. 1 time traps.</strong> Set them only at
                            hiding stops in this game. Riding through counts
                            even if the train doesn’t stop. A bus must pass on
                            the stop’s side of the street. Add earned time right
                            away.
                        </li>
                    </Topic>
                </Section>

                <Section id="rules-denver">
                    <p>
                        How this game reads the official questions on a Denver
                        map.
                    </p>
                    <Topic title="Counties and cities">
                        <li>
                            The U.S. rules go from state to county to
                            municipality. Denver skips the state. The{" "}
                            <strong>1st division is the county</strong> and the{" "}
                            <strong>2nd is the city or town</strong>. The 3rd
                            and 4th aren’t used.
                        </li>
                        <li>
                            For Matching, a city that crosses counties is one
                            city. Land outside every city and town is grouped by
                            county.
                        </li>
                        <li>
                            Matching uses the whole county or city you’re in.
                            The game border doesn’t split it.
                        </li>
                    </Topic>
                    <Topic title="At the game border">
                        <li>
                            A place counts for Matching or Measuring only if its
                            pin is on or inside the game border. A closer one
                            outside doesn’t count.
                        </li>
                        <li>
                            To measure to a{" "}
                            <strong>county line or city limit</strong>, use only
                            the real parts of it on or inside the game border.
                            Each team measures to its own nearest part, from
                            either side.
                        </li>
                        <li>
                            City limits are the edges of incorporated cities and
                            towns. A county line through land outside every city
                            isn’t one.
                        </li>
                        <li>
                            The game border doesn’t create a county line or city
                            limit where it cuts one off.
                        </li>
                        <li>
                            Tentacles also list only places on the map. Small
                            games have no official Tentacles.
                        </li>
                    </Topic>
                    <Topic title="When the map isn’t sure">
                        <li>
                            <strong>Manual</strong> questions need a person to
                            check. Use the map you agreed on. The answer doesn’t
                            change the stops on your map.
                        </li>
                        <li>
                            A place missing from this app may still exist. Check
                            the agreed map before you say there isn’t one.
                        </li>
                        <li>
                            The app measures rail distance only to rail stations
                            on this game’s stop list. Agree whether other
                            stations on the map count.
                        </li>
                        <li>
                            For airports, agree whether Centennial counts if
                            it’s inside your border.
                        </li>
                        <li>
                            If you can’t agree on an answer, don’t rule out any
                            stops with it.
                        </li>
                    </Topic>
                    <Topic title="In this app">
                        <li>
                            Hiders tap <strong>I’m here</strong> at their stop.
                            Locking early doesn’t shorten the hiding time. If
                            they lock late, seeking starts at the lock.
                        </li>
                        <li>
                            A late tap isn’t the same as a late arrival. If the
                            hiders reach their stop late, decide together what
                            happens.
                        </li>
                        <li>
                            For Thermometer, text the hiders your start point
                            before you travel. The app sends both points
                            together at the end.
                        </li>
                        <li>
                            Tap <strong>Found</strong> after a real catch.
                            Either team can do it.
                        </li>
                        <li>
                            Use <strong>Official questions</strong> in Plan to
                            track repeat costs. Draw and discard from your
                            physical deck. Use History to review the draws.
                        </li>
                        <li>
                            For a null, Veto, Gilded Inquiry or Randomize, open{" "}
                            <strong>Other outcomes and cards</strong>. Card
                            options close at the reply deadline. For Randomize,
                            load the chosen replacement in Plan before you ask
                            again. Answer that replacement before playing Move.
                        </li>
                        <li>
                            Suspect a misleading answer? Clear{" "}
                            <strong>Use on my map</strong> in Plan or History.
                            Only this phone changes. Check it again to restore
                            the answer.
                        </li>
                        <li>
                            Hiders can open{" "}
                            <strong>Cards that change your zone</strong> on
                            Play. For Move, enter the minutes on the card,
                            discard your hand and tell seekers your old stop.
                            Lock a different stop when you arrive. Seeking and
                            scoring resume at the later of the countdown ending
                            and your lock. Earlier answers stay in History and
                            stop narrowing the map. Denver starts the new zone
                            at full size.
                        </li>
                        <li>
                            For Tiny Home, you must already be within half the
                            radius of the stop. Enter the new radius in miles.
                            Earlier answers keep their original radius.
                        </li>
                        <li>
                            Either team can pause for a rest during seeking.
                            Resume from the same positions. Overdue time and
                            rests come out of the score once.
                        </li>
                        <li>
                            Record earned time and penalties under the round
                            score. Add bonuses in hand after the catch. Undo a
                            mistake and enter its correction. History shows each
                            team’s best single run.
                        </li>
                        <li>
                            Use your team chat for casting costs, proof and any
                            instructions on the card.
                        </li>
                    </Topic>
                </Section>

                <Section id="rules-house">
                    <BoardSettings board={board} />
                    <h4>Optional rules</h4>
                    <p>
                        Use these only if both teams agree. The app doesn’t
                        enforce them.
                    </p>
                    <ul className="play-rules">
                        <li>
                            <strong>Travel anywhere.</strong> Take any RTD
                            route, walk or run. Board, change and get off
                            outside the border or at stops that aren’t in the
                            game. The app’s half-mile run is only an estimate,
                            and hiding zones don’t limit travel.
                        </li>
                        <li>
                            <strong>Finish at a hiding stop.</strong> Hiders
                            must physically reach a stop in the game before the
                            hiding time ends. Only those stops count.
                        </li>
                        <li>
                            <strong>Same start each round.</strong> Go back to
                            one meeting point before the next round.
                        </li>
                        <li>
                            <strong>Stay on the map.</strong> Hiders avoid any
                            part of their zone outside the border.
                        </li>
                        <li>
                            <strong>Custom questions.</strong> Agree on what
                            counts and how many cards it earns before you ask.
                            Tentacles in a Small game are custom.
                        </li>
                    </ul>
                </Section>

                <section
                    className="rules-section"
                    aria-labelledby="rules-sources"
                >
                    <h3 id="rules-sources">Sources</h3>
                    <ul className="play-links">
                        <li>
                            <Out href={SOURCES.base}>Base rulebook copy</Out>.
                            We couldn’t confirm which printing it is.
                        </li>
                        <li>
                            <Out href={SOURCES.summary}>
                                Community rules summary
                            </Out>
                        </li>
                        <li>
                            <Out href={SOURCES.volOne}>
                                Official Vol. 1 rules
                            </Out>
                        </li>
                        <li>
                            <Out href={SOURCES.publisher}>
                                The game from its publisher
                            </Out>
                        </li>
                    </ul>
                    <p className="play-muted small">
                        This page is our own summary. This app isn’t made by the
                        game’s publisher.
                    </p>
                </section>
            </div>
        </>
    );
}
