# Ignore an answer and change zones

A seeker can ignore a clue on one phone. A hider can shrink the current zone or move to a new stop. A move retires old evidence without exposing either location.

## Sub-features

- `zones-ignore` remembers a personal evidence choice across a reload.
- `zones-radius` changes the current radius while preserving earlier answers.
- `zones-move` clears obsolete deductions and keeps the new lock private.

## How to get to it (user POV)

- As a seeker, open **History** to turn off **Use on my map**. Reopen the same choice from **Plan**.
- As a hider, open **Cards that change your zone** to use **Change zone** or **Play Move**.

## Driving it with Playwright

Preconditions: The [doctor](../SKILL.md#doctor) passes. The test seeds a Small game for `2026-12-26` through the public game API. Two separate phones open the team links. Allow a real minute each for hiding and moving.

```sh
.agents/skills/verify-denver/scripts/verify zones
```

- **Settle a question.** Confirm **Start hiding**, select Union Station, then confirm **I'm here**. Wait for **Ask a question**. Save inside and outside trials, send the question and confirm the answer. The seeker should see fewer than 31 candidates.
- **Ignore and restore.** In **History**, uncheck **Use on my map**. Expect 31 candidates and **1 ignored**. Reload and open **Plan**. Recheck the box. The previous count returns without a write to the Worker. Compare `history-ignored.png` with `plan-ignored.png`.
- **Change the radius.** Save another trial. Check that **Zone radius** starts at `0.125` and confirm **Change zone**. Both phones show the new radius. The narrowed count stays the same.
- **Move.** Enter `1` in **Move time on your card**, choose **Play Move** and confirm **Start moving**. The seeker sees 31 candidates and no saved trials. Choose Union Station again. The app must reject it. Lock Evans Station with **I'm here**. The early lock must leave the seeker's view unchanged.
- **Check history.** Inspect `history-moved.png` and `trace.zip`. The earlier exchange stays visible without a map toggle. The seeker response must contain a completed move and no `stationId`.

## Gotchas

- The API creates the prerequisite game only. Use [host](host.md) for proof of setup and sharing.
- An early lock leaves the countdown running. Wait for **Ask a question** to return before checking the final history.
- If the feed lacks either required station, record the missing precondition. Never substitute a second lock at the original station.
