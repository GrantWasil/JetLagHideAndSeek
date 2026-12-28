# Join the right public listing

A player can see two waiting games on the same phone. A team link for one game must never open the other listing.

## Sub-features

- `directory-list` shows both games to a new player.
- `directory-match` rejects the other game's link, then accepts the matching one.
- `directory-return` moves a joined game to **On this phone**.

## How to get to it (user POV)

- On a new phone, open **Ongoing games** and choose the Saturday listing.
- From the open game, choose **Team**, then **Back to games**. Choose the Monday listing.

## Driving it with Playwright

Preconditions: The [doctor](../SKILL.md#doctor) passes. Both service dates must exist. This command creates the two games through setup before the joining player opens the list.

```sh
.agents/skills/verify-denver/scripts/verify directory
```

- **Find the games.** Create Small games dated `2026-12-26` and `2027-01-04`. Wait until `GET /api/directory` lists both names as `waiting`. A fresh phone shows both under **Ongoing games**.
- **Try the wrong link.** In the named **Join** dialog, fill **Team link** with the other game's Team B invitation. Choose **Open game**. The alert says **different game** and the dialog stays open.
- **Correct the link.** Paste the selected game's invitation and choose **Open game**. The heading names Team B. The board and **Play day** show the selected game's date.
- **Return.** Choose **Back to games** from **Team**. The joined game appears under **On this phone** as Team B and leaves **Ongoing games** on that phone. Repeat the mismatch and successful join for the other listing. Inspect both attempts in `trace.zip`.

## Gotchas

- Choose the named row. The header's **Join game** accepts a link for any game, so it cannot exercise the mismatch check.
- Names include a random suffix. Use the names created during this run. A fresh profile has no saved games.
