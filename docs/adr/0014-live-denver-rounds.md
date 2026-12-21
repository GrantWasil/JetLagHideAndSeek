# Add a separate live app for the Denver game

The original GitHub Pages map remains a single-player tool. It keeps the saved files, URL format, custom shapes and offline cache used by the previous Denver group. Its page, data and deployment stay separate from the live game.

The new game has three kinds of state with different audiences.

| State                                                                         | Owner                            | What another player sees                                           |
| ----------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------ |
| Date, border, enabled routes, excluded stops, timer and radius                | Frozen by the server at creation | The same resolved board for both teams                             |
| Round, questions, replies, catch time and swaps                               | One Durable Object per game      | Confirmed events only. Only current hiders receive the locked stop |
| Trial questions, assumed answers and a local position used to suggest a reply | Each phone                       | Nothing unless a player sends a question or reply                  |

Team A hides first. Each team has a separate invite. Switching roles changes the round, so the same invites keep working. Anyone holding a team link can act for that team. Display names help teammates recognize each other. They cannot verify who received the invitation.

The server uses its own clock. Seeking can begin when the hiding period ends and the hiders have locked a stop. An early lock advances the hiders' revision while the seekers' revision stays unchanged. A phone checks the phase as well as the revision because reaching the deadline can change the phase without another command. If a lock comes after the deadline, seeking starts at the lock instead. The timer measures unadjusted seeking time. A catch closes the round, including any unanswered question.

Every confirmed action carries a unique ID and the revision the player reviewed. If two teammates confirm at once, one change succeeds and the other sees the updated game. An explicit retry after a lost response uses the same ID and payload. It returns the current view for that team, including after a role swap. No client can upload a board, pick its own role, or answer on behalf of the other team.

The live app uses Cloudflare Workers Static Assets and one SQLite-backed Durable Object per game. This accommodates a small group without a separate server or database account. The app fetches the board on entry and photos on demand. While visible it checks for changes about every five seconds. Six phones open continuously for eight hours would make about 34,560 scheduled checks, before joins, manual actions, reconnects or other games. The [Workers](https://developers.cloudflare.com/workers/platform/pricing/) and [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) free request allowances are shared with other apps in the account. Push is optional.

The Worker stores photos separately from round state. Only team members can fetch them. Invitations use URL fragments to avoid exposing the secret in the request path. The server stores digests of the two tokens. Games expire 21 days after creation. A Durable Object alarm clears the game, including board, photos and notification subscriptions, and retains an expiry marker to prevent a lost setup request from recreating the game.

The [RTD schedule](https://www.rtd-denver.com/open-records/open-spatial-information/gtfs) resolves service dates, calendar exceptions and scheduled passenger drop-offs. A station groups rail platforms. Bus stops and gates keep their IDs and direction. Scheduled service during the day does not guarantee that a stop is reachable during the hiding period. The group chooses its own starting point and should check [service alerts](https://www.rtd-denver.com/service-alerts).

The app uses [local area and landmark files](../denver-geography.md) for map calculations. A zone can give either answer near a border. Filtering preserves any station that might still fit a reply. A series of replies can retain false positives because each reply is tested against the full zone. A player can override a suggestion or mark a question unanswerable.

This extends decisions [0001](0001-denver-only-tuning.md), [0004](0004-model-rtd-bus-lines.md), [0006](0006-hide-large-game-options.md) and [0007](0007-host-on-github-pages.md) for live games only.
