# Denver live game verification map

Choose a journey by what the player is doing. Each recipe covers the specific paths listed in that file.

| Command     | Player goal                                   | Decisive evidence                                                                              |
| ----------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `host`      | [Create a game with proposed stops](host.md)  | The markers stay visible over service. Team B gets the exact saved stops.                      |
| `directory` | [Join the right public listing](directory.md) | A mismatched invitation fails. Each correct link opens its own date.                           |
| `round`     | [Play a round and swap roles](round.md)       | Four players agree on the answer, catch and next round.                                        |
| `zones`     | [Ignore an answer and change zones](zones.md) | A personal choice survives reload. A move clears obsolete evidence without revealing the stop. |

## Baseline preconditions

Follow [Launch](../SKILL.md#launch) from the repository root. Each command starts with empty storage and checks readiness before play. The fixtures use December 26, 2026 and January 4, 2027 in the bundled RTD schedule. Keep the real clock running.

## Driving conventions

Run the command in the recipe once for all its steps. Labels match the visible controls. The doctor runs automatically on the same Worker. Use a fresh context per player, even when two players join one team.

## Proof and skip reporting

Record the command, feature ID, entry point, result and artifact path. Include the action, the resulting screen and any independent check of saved or private state. Check the files again after [cleanup](../SKILL.md#cleanup). Keep invitation URLs and raw traces private.

If data, a browser capability or a control is missing, report the attempted route and the failed precondition. Record a recurring fixture gap under **Gotchas**. Keep every listed entry point in the check.
