# Add a separate live app for the Denver game

The original GitHub Pages map remains a single-player tool. It keeps the saved files, URL format, custom shapes and offline cache used by the previous Denver group. Its page, data and deployment stay separate from the live game.

The new game has five kinds of state with different audiences.

| State                                                                                       | Owner                                         | Who sees it                                                                  |
| ------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------- |
| Public name and status                                                                      | The game, with a copy in the public directory | Anyone                                                                       |
| Border, enabled routes, excluded stops, timer, radius, meeting stop and suggestion settings | Frozen by the server at creation              | Both teams                                                                   |
| Planned dates, their hours and their stops                                                  | One Durable Object per game                   | Both teams. Either team can edit them                                        |
| Round, questions, replies, catch time and swaps                                             | One Durable Object per game                   | Both teams see confirmed events. Only current hiders receive the locked stop |
| Trial questions, assumed answers, ignored answers and a position used to suggest a reply    | Each phone                                    | Nobody else unless a player sends a question or reply                        |

Team A hides first. Each team has a separate invite. Switching roles changes the round, so the same invites keep working. Anyone holding a team link can act for that team, and a link cannot be replaced or revoked. Display names help teammates recognize each other. They cannot verify who received the invitation.

The server uses its own clock. Seeking can begin when the hiding period ends and the hiders have locked a stop. An early lock advances the hiders' revision while the seekers' revision stays unchanged. A phone checks the phase as well as the revision because reaching the deadline can change the phase without another command. If a lock comes after the deadline, seeking starts at the lock instead. A catch closes the round, including any unanswered question.

Phones derive every score from server timestamps with the functions in `src/live/scoring.ts`. The server stores the original events so teams can check the total.

- **Raw time** runs from the start of seeking to the catch.
- **Active time** leaves out rests, moves and the overdue part of each answer. Where they overlap, the time comes out once. An answer is due in five minutes, or ten if the question asks for a photo. A rest also holds the reply window open.
- **Final time** adds minutes and percentages to active time, and never goes below zero. Each percentage applies to active time alone, so percentages don't compound.

Either team can start or end a rest while seeking. During a rest nobody can ask or answer, but a catch still ends the round and the rest. Either team can add a bonus or penalty, and undo one. An undone entry stays on the record with the team and time. Score edits for all rounds wait during hiding and Move. A shared change at either point could show the seekers a gap in the revision left by an early lock.

The `pauses` and `adjustments` fields are absent until someone uses them, so games without them keep their earlier format. A phone running an older version can't read a game that has them until it reloads.

Every confirmed action carries a unique ID and the revision the player reviewed. If two teammates confirm at once, one change succeeds and the other sees the updated game. An explicit retry after a lost response uses the same ID and payload. It returns the current view for that team, including after a role swap. A client sends settings and reviewed stop IDs, and the server builds the board from its own copy of the schedule. No client can pick its own role or answer on behalf of the other team.

## Questions and draws

An official question keeps its catalog ID alongside the submitted pins, choices or text. The server checks the board size, question type and eligible targets in the catalog. Players verify the wording of manual questions. Custom questions and entries saved before IDs were added stay outside the official repeat count.

Each phone calculates the draw sequence from the earlier uses of the same ID in that round. A veto uses the question. A Randomize reply saves the selected replacement ID, so a retry returns the original choice. Only that replacement can be asked next. The unused original stays available. The [base power-ups](https://jqchong.github.io/jet-lag/docs/hiding/the_hider_deck/powerups) and [Vol. 1 Gilded Inquiry](https://rules.jetlagthegame.com/expansion/) have distinct effects on availability.

The server checks response cards against the reply deadline, including time added for rests. Replaying an accepted command returns the same result even after the deadline. A late regular reply still closes the question. For an impossible catalog photo, hiders can confirm that the subject is absent or endgame travel rules block the photo. The reply stores that the exception applies without distinguishing the two reasons. Other inability replies leave the draw to the printed sheet.

## Moves, zone size and doubted answers

A Move starts only after any outstanding question or Randomize replacement has been answered. The hiders enter the printed minutes and tell the seekers the old stop themselves. The server removes the lock. Only the hiders see the stop they left, and only until they lock a different one. Each public entry in `moves` has a start time, deadline, last question number and eventually an end time.

An early lock stays private. Seeking resumes at the later of the deadline and the new lock. Phones request an update at the deadline. The first authenticated check or scheduled alarm to reach it records the end of the move and alerts the seekers if the hiders locked early. If the hiders still need to lock, only they get a reminder. The Worker saves that reminder privately so a later alarm or a restart won't repeat it. A late lock alerts the seekers when it arrives.

The phase stays `seeking` and `seekingStartedAt` keeps its first value. The score subtracts the entire move once. Questions, new rests, score edits, catches and zone changes wait until the move ends.

Tiny Home shrinks the zone. Both teams see `zoneSizes`, which gives each radius and the last question asked before it. A phone tests every answer against the radius from when its question was asked. Using the smaller radius for an earlier answer could rule out the real stop. Entering a larger radius takes back the smaller ones, up to the game's own radius. A move also returns the zone to that radius. That is the safe choice if the teams disagree about whether the card carries over.

Seekers can leave an answer off their own map, because some cards let hiders mislead them. That choice stays in the phone's storage for the round. The server and teammates never receive it. A missing dataset leaves affected answers in History. The count, map and switches pick them up together when the data loads.

## Planned dates

A game can have up to 21 planned dates. Each has its own hours and a saved board. A game created without planned dates keeps one board for its single date.

- **Manual games** use every eligible stop on each date. **Suggested games** use the stops that someone reviewed for that date. The choice is made at creation and applies to every date.
- Either team can add, change or remove a date, even during a round. A change to a suggested date must include its reviewed stops. At least one date must remain.
- The server works out each date from the routes and exclusions chosen at creation. A route with no Sunday service returns on Monday.
- Before each new round, the Worker checks the chosen date against the current RTD catalog. For a manual game it rebuilds the eligible list. For a suggested game it checks every approved stop. If the schedule version or the board changed, one player must review and save the day for both teams.

Starting a round pins the board of the chosen date. Later edits leave that round alone, even if someone removes its date. The board is released when the teams swap roles, and the next round can use any planned date.

Every edit raises the calendar version. It does not change the round's revision, so an edit during hiding tells the seekers nothing about a lock. A start or an edit carries the calendar version the player reviewed. A start also names the exact saved date. If the calendar has changed since then, the server refuses the action and the phone loads the latest dates.

## Public directory

A separate `GameDirectory` object holds the public list. Reading it never opens a game. Each entry has a listing ID, a name and one of three statuses.

- **Waiting** means the first round has not started.
- **Playing** covers hiding and seeking. The list does not show which one, or whether the hiders have locked a stop.
- **Between rounds** runs from a catch until the next start.

A game is listed only if it was created with a public name. The name is fixed at creation. Names are not unique, and nobody verifies them. Games created without a name stay unlisted, including every game older than the directory. Listed and unlisted games open only with a team link.

A game saves a status change before it tells the directory. If the directory cannot be reached, play continues and the game tries again later, so the list can be out of date.

## Hosting and retention

The live app uses Cloudflare Workers Static Assets, one SQLite-backed Durable Object per game and one for the directory. Games run independently, each with its own links, clock and expiry. This accommodates a small group without a separate server or database account. The app fetches the board on entry and when the round's date changes. It fetches photos on demand. While visible it checks for changes about every five seconds. Six phones open continuously for eight hours would make about 34,560 scheduled checks, before joins, manual actions, reconnects or other games. The [Workers](https://developers.cloudflare.com/workers/platform/pricing/) and [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) free request allowances are shared with other apps in the account. Push is optional.

The Worker stores photos separately from round state. Only team members can fetch them. Invitations use URL fragments to avoid exposing the secret in the request path. The server stores digests of the two tokens. Games expire 21 days after creation. A Durable Object alarm clears the game, including board, photos and notification subscriptions, and retains an expiry marker to prevent a lost setup request from recreating the game. The directory drops its entry at the same time. Playing or editing dates does not extend a game.

## Transit and map data

The [RTD schedule](https://www.rtd-denver.com/open-records/open-spatial-information/gtfs) resolves service dates, calendar exceptions and scheduled passenger drop-offs. A station groups rail platforms. Bus stops and gates keep their IDs and direction. The organizer can [suggest hiding stops](0015-suggest-hiding-stops.md) that are spread across the border, or ask for stops in reach of a trip. [Reach](../denver-geography.md#reach) shows which stops hiders can get to at each departure minute of a date's hours. Trip searches and Reach are estimates from the schedule. The group should check [service alerts](https://www.rtd-denver.com/service-alerts).

The app uses [local area and landmark files](../denver-geography.md) for map calculations. A zone can give either answer near a border. Filtering preserves any station that might still fit a reply. A series of replies can retain false positives because each reply is tested against the full zone. A player can override a suggestion or mark a question unanswerable.

This extends decisions [0001](0001-denver-only-tuning.md), [0004](0004-model-rtd-bus-lines.md), [0006](0006-hide-large-game-options.md) and [0007](0007-host-on-github-pages.md) for live games only.
