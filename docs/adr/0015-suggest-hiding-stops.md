# Choose hiding stops by scheduled travel time

On Saturday, December 26, 2026, the Small border contains 2,157 stops with scheduled drop-offs. The size guide suggests at most 100. Adding entire bus lines spends much of that allowance on nearby stops with overlapping hiding zones.

## What the host chooses

The host sets a limit on hiding destinations. Hiders can ride any RTD line and change vehicles at stops outside the list. Both teams keep the same list when they swap roles. The host can preview and adjust the list before creating the game.

The phone downloads the [timetable](../denver-geography.md#travel-times) on demand. It computes the picks locally and translates them into the existing route choices and stop exclusions. The server still builds the shared board from the dated catalog. A start location, departure time, or draft suggestion stays out of game requests.

## How the planner picks destinations

When starts vary, the [selector](../../src/live/setup/suggest.ts) chooses up to 16 locations across the candidate stops. A place with more connecting lines nearby gets priority. Each additional start must be over 350 meters from the previous starts. The planner tests two departures at each location, one between 9 a.m. and 12:30 p.m. and one between 1:15 and 4:45 p.m. Denver time.

For a known start, a destination must be reachable at the requested departure. When there are more destinations than places on the list, the planner also checks departures 5, 10, and 15 minutes later. It counts the requested time twice. A bus that works only for a later start cannot put a stop on the list.

The selector keeps reachable rail stations first, up to the limit. For a board with different starts, it prioritizes departures that still lack a destination. It then scores each stop by how much new ground it adds across the sampled trips. A bus stop within 350 meters of at least three routes gets 25% more weight when starts vary. This favors places where the next hiders may have more ways to leave after a catch.

The calculation samples each circular zone on a grid with four cells per radius. It clips the grid to the border and counts each cell once per departure. It keeps the stop's own cell even on a narrow border. For equal scores, the selector prefers stops reached on more trips, then shorter total travel time and a stable stop ID.

## Limits

The selection is a greedy estimate. An empty or sparse result can reflect the timetable, a short timer, a narrow border, or a filter. The selector never adds unreachable stops to fill the limit. A stop reached from one starting area might be out of reach from another. A catch far from frequent service can leave the next hiders with few options. Teams can agree to restart at a transfer station.
