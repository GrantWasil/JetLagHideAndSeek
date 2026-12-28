# Create a game with proposed stops

The host checks service under a proposed list before accepting it. A second player should open the same list through the public directory.

## Sub-features

- `host-preview` spreads 100 Small or 500 Medium stops without a starting station.
- `host-service` keeps rail and bus markers visible on Lines, the W Line and Heatmap.
- `host-share` publishes once and verifies the board on a second phone.

## How to get to it (user POV)

1. From the games list, choose **Create game**. On **Game**, choose **Suggest stops** and then **Find stops**.
2. Open **Check service** from the proposed list. Close the check before choosing **Use these stops**.
3. Create the game and show the Team B link. On another phone, choose the named row under **Ongoing games**.

## Driving it with Playwright

Preconditions: The [doctor](../SKILL.md#doctor) passes. Keep the preset border and the full route selection for suggestions.

```sh
.agents/skills/verify-denver/scripts/verify host
```

- **Preview both sizes.** For each new game, enter **Denver Small practice** or **Denver Medium practice** under **Public game name**. Set **Game date** to `2026-12-26`. Select the corresponding size. Check **Spaced Rail + Bus** and the default **Stop limit**. After **Find stops**, wait for **Use these stops**.
- **Compare service.** In the **Check service** dialog, inspect **Lines by frequency**. Select the W row, return with **All lines**, then open **Heatmap**. Compare `01-proposal.png` through `04-heatmap.png`. Check for dark rail squares and blue bus circles above the service colors.
- **Confirm once.** Choose **Close service check**, **Use these stops**, then **Create game**. The summary must show the right count. No POST should have left the page yet. Confirm in the alert dialog and require exactly one `POST /api/games` with status 201.
- **Read back.** On **Which team are you on?**, choose Team B's **Show link**. In a fresh Pixel 7 profile, select the **Waiting** row and fill **Team link**. Choose **Open game**. Compare `05-confirm`, `06-listed` and `07-team-b`. Require **Team B · Seeking**, the game name and zone count. In `board.json`, check the date, size and that `submitted` equals `received`.

## Gotchas

- Open service while the list still says **Preview**. The general **Game** and **Border** checks can open without a proposal.
- The stop layer has several canvas tiles. A visible legend alone cannot prove that the map drew the markers.
- A changed feed can remove W service or reduce the candidate pool. Report that failure with the date, size and screenshot. Keep the count and route checks intact.
