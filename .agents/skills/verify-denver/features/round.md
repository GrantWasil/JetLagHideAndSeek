# Play a round and swap roles

Four players share a real countdown. Each seeker can try a question privately before sending it. Both teams should see the catch and keep the result after changing roles.

## Sub-features

- `round-lock` hides the selected stop from seekers.
- `round-question` keeps trials on one phone and prevents a stale second question.
- `round-answer` shares a note and a photo only after confirmation.
- `round-swap` preserves the catch time when the original players swap roles.

## How to get to it (user POV)

- The host chooses **I'm on Team A** after creating the game. A teammate opens the Team A invitation. Two other players open Team B invitations.
- Hiders use **Play** to start and lock. Seekers use **Plan** to prepare the question and **Play** to confirm the catch.
- A hider chooses **Swap roles**. The new hiders open **History**.

## Driving it with Playwright

Preconditions: The [doctor](../SKILL.md#doctor) passes. The Small preset has 31 stops on `2026-12-26`. The round uses [the phone photo](../../../../tests/live-play-fixtures/iphone-15.jpg) and one real minute of hiding.

```sh
.agents/skills/verify-denver/scripts/verify round
```

- **Start and lock.** Set **Hiding time** to `1` and **Set start** to Denver Airport Station. Cancel **Start hiding** once, then confirm. A teammate searches **Find your hiding stop** for Union Station and confirms **I'm here**. A reloaded seeker sees the countdown without **Your hiding stop**.
- **Try and send.** In **Plan**, enter a **Distance** of `2`, choose **Inside** and **Save trial**. That phone shows 9 candidates. The other seeker still has 31. Wait for **Seeking for**. Open **Send question** on both phones. Confirm on one. The other confirmation should say **nothing was sent**.
- **Answer.** Choose **Outside**, add `On the platform` and attach the photo. Cancel **Send answer** once before confirming. Check the seeker's note, 24 remaining candidates and loaded image under **Show photo**.
- **Catch and swap.** Confirm **Found**, record **Found after**, then confirm **Swap roles**. All phones show **Round 2**. After a reload, Team B can **Start hiding**. Team A seeks. Compare **History** with the recorded time and inspect the action sequence in `trace.zip`.

## Gotchas

- Use distinct browser contexts. Two tabs sharing local storage cannot establish that a saved trial stays on one phone.
- A lock before the timer ends leaves the teams waiting. Do not shorten the wait by changing the browser clock.
- If the photo fixture is missing or the date lacks the named stations, record the failed prerequisite. A text-only reply leaves photo delivery unverified.
