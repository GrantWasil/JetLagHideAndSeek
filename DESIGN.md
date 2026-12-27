---
name: Denver Hide & Seek live
description: A shared Denver transit map that two teams use to set up and play hide and seek from their own phones.
colors:
  ink: "#1f2f3f"
  muted: "#566475"
  primary: "#1d5fd6"
  primary-hover: "#174fb5"
  primary-active: "#12408f"
  primary-tint: "#e7effd"
  primary-wash: "#eef4ff"
  paper: "#f4f6f8"
  surface: "#ffffff"
  line: "#d5dbe2"
  line-soft: "#eceff3"
  map-ground: "#e8ebef"
  hover-wash: "#eef2f6"
  press-wash: "#e2e8ee"
  success: "#1c7a4a"
  warning: "#9a5a00"
  warning-wash: "#fff4e0"
  warning-ink: "#6b3f00"
  danger: "#c62828"
  danger-wash: "#fdecec"
  danger-ink: "#8e1b1b"
  late-amber: "#ffd48a"
  icon-sky: "#66cdf7"
  icon-marigold: "#ffcc57"
typography:
  page-heading:
    fontFamily: "Poppins, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.2
  dialog-title:
    fontFamily: "Poppins, system-ui, sans-serif"
    fontSize: "1.1875rem"
    fontWeight: 700
    lineHeight: 1.25
  bar-title:
    fontFamily: "Poppins, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 700
    lineHeight: 1.2
  setup-count:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.15
    fontFeature: "tnum"
  clock:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 700
    lineHeight: 1.1
    fontFeature: "tnum"
  body:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.4
  button:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.2
  button-strong:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 700
    lineHeight: 1.2
  secondary:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.35
  help:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.4
  label:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.4
  caption:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.4
  link-mono:
    fontFamily: "ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  swatch: "3px"
  label: "6px"
  field: "8px"
  control: "10px"
  segmented: "13px"
  dialog: "14px"
  sheet: "16px"
  pill: "999px"
spacing:
  2xs: "4px"
  xs: "6px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface}"
    typography: "{typography.button-strong}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-primary-active:
    backgroundColor: "{colors.primary-active}"
  button-primary-blocked:
    backgroundColor: "{colors.press-wash}"
    textColor: "{colors.muted}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "44px"
  button-secondary-hover:
    backgroundColor: "{colors.hover-wash}"
  button-secondary-active:
    backgroundColor: "{colors.press-wash}"
  icon-button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    size: "44px"
  top-bar:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
    typography: "{typography.bar-title}"
    padding: "6px 10px 6px 14px"
  top-bar-clock:
    textColor: "{colors.icon-sky}"
    typography: "{typography.clock}"
  panel-tab:
    textColor: "{colors.muted}"
    typography: "{typography.button}"
    padding: "0 5px"
    height: "44px"
  panel-tab-selected:
    textColor: "{colors.primary-hover}"
    typography: "{typography.button-strong}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
    height: "44px"
  segment-selected:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface}"
    typography: "{typography.button}"
    rounded: "{rounded.control}"
    height: "40px"
  plan-chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.pill}"
    padding: "0 14px"
    height: "44px"
  plan-chip-selected:
    backgroundColor: "{colors.primary-tint}"
    textColor: "{colors.primary-active}"
  question-type-selected:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface}"
    rounded: "{rounded.control}"
  trial-outcome:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
    height: "52px"
  trial-outcome-selected:
    backgroundColor: "{colors.hover-wash}"
  preview-badge:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  dialog:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.dialog}"
    padding: "20px"
    width: "min(28rem, calc(100vw - 24px))"
  team-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "16px"
  banner-warning:
    backgroundColor: "{colors.warning-wash}"
    textColor: "{colors.warning-ink}"
    typography: "{typography.secondary}"
    padding: "4px 8px 4px 16px"
    height: "52px"
  message-danger:
    backgroundColor: "{colors.danger-wash}"
    textColor: "{colors.danger-ink}"
    typography: "{typography.secondary}"
    rounded: "{rounded.field}"
    padding: "10px 12px"
  play-notice:
    backgroundColor: "{colors.primary-wash}"
    textColor: "{colors.ink}"
    typography: "{typography.secondary}"
    rounded: "{rounded.control}"
    padding: "4px 4px 4px 12px"
---

# Denver Hide & Seek live design guide

## Overview

**A transit map for two teams**

This file covers the live game in `src/live`, served with the files in `public-live`. The standalone map in the rest of `src` keeps its own styles and saved games. Nothing here applies to it.

The live game is the Denver transit map a player checks between stops. Keep the map visible in setup and during play. A compact ink bar above it names the team, the role, and the time left. A white panel sits below the map on phones held upright. It moves to the right of the map on phones held sideways and from 900px. When a player changes the game size, a route filter, a border point, or a trial question, the map redraws and the count at the top of the panel changes on the same screen.

The app opens on a games screen. It lists the games saved on this phone and the public names of other games. Opening a game leads to the map. Each game has its own team links, days, and clock.

The live game keeps the original map’s visual style. It uses ink navy chrome, white panels, one blue for actions, outlined Lucide icons, and Poppins Bold headings. OpenStreetMap streets sit muted under the game border and the stop marks. Rail stops are squares and bus stops are circles. A trial that exists only on one phone has a dashed ink outline and a word such as **Preview** or **with trials**. Anything both teams can see is drawn solid. The live map uses OpenStreetMap tiles with visible attribution.

**Key characteristics**

- The map stays on screen through setup and play.
- An ink top bar holds the team, the role, and a tabular clock.
- The panel footer holds one full-width primary action within thumb reach.
- Dashed ink marks private trials. Solid lines mark shared state.
- Every shared action opens one confirmation dialog first.
- The shape of each stop shows its mode. Rail is an ink square and bus is a blue circle.

### Who can see what

| Audience     | What they see                                                                                          | How the app says so                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Anyone       | A game's public name and its **Waiting**, **Playing**, or **Between rounds** status                    | "Anyone can see these names" sits under **Ongoing games**. The name field and the creation dialog repeat it         |
| Both teams   | The border, stops, start, play days, timer, sent questions, answers, and catches                       | Solid marks on the map. Each shared action goes through a confirmation                                              |
| Hiders       | Their locked stop                                                                                      | The **Your hiding stop** card says the seekers can't see it                                                         |
| Team members | Their team's link                                                                                      | The text beside each link says that anyone who has it can act for that team                                         |
| One phone    | Its saved games, trials, stop suggestions before they are used, line inspection, and **Check service** | Dashed ink, the **Preview** badge, or a line of text such as "Trials stay on this phone. Teammates don't see them." |

## Colors

Ink and pale gray neutrals form the chrome. One blue marks actions and the chosen stop. Green, amber, and red appear as text, outlines, small marks, and pale washes.

### Primary

- **Action Blue** (#1d5fd6). Primary buttons, checked segments, question types and choice pills, the selected tab underline, focus outlines, text links, bus stop fills, and the zone circle around a selected stop. White text on it measures 5.7:1.
- **Action Blue Hover** (#174fb5) and **Action Blue Pressed** (#12408f). The hover and press fills of primary buttons. Hover blue also colors the selected tab, tab counts, and the first number in the panel head. Pressed blue is the text of pressed chips.
- **Selection Tint** (#e7effd). Pressed chips, tab count pills, pressed rows in play stop search lists, and pressed pin tools in Plan.
- **Notice Wash** (#eef4ff). Play notices and tinted buttons, both with a #b9cdf2 border, and the hider's checked answer option.

### Neutral

- **Ink Navy** (#1f2f3f). Text, both top bars, rail stop squares, the game border, trial outlines, map points, and the 45% overlay behind dialogs. It measures 13.7:1 on white.
- **Slate** (#566475). Secondary text, unselected tabs, stop metadata, and the fallback route swatch. It measures 6.0:1 on white.
- **Paper** (#f4f6f8). The page behind panels, panel heads, segmented tracks, and guide rows.
- **White** (#ffffff). Panels, cards, dialogs, inputs, and text on ink or blue.
- **Rule Gray** (#d5dbe2). Every 1px border and divider. **Soft Rule** (#eceff3) separates rows in the setup route and stop lists.
- **Map Ground** (#e8ebef). The map area before street tiles load.
- **Hover Wash** (#eef2f6) and **Press Wash** (#e2e8ee). Hover and press fills of secondary and icon buttons. Hover Wash also fills the neutral banner and a pressed trial outcome. Press Wash fills a blocked primary action.

### Status

- **Signal Green** (#1c7a4a). "Within the Medium guide", stops that count, and status lines such as "Copied." and "Saved on this phone."
- **Caution Amber** (#9a5a00). Guide values outside the suggested range, route warnings, and hints that ask for input. Banners and warning messages use **Amber Wash** (#fff4e0) with **Amber Ink** (#6b3f00) text at 8.3:1.
- **Stop Red** (#c62828). Excluded stops, invalid fields, a zero zone count, destructive secondary buttons, and the unread dot on a tab. Danger messages use **Red Wash** (#fdecec) with **Red Ink** (#8e1b1b) text at 7.9:1.
- **Late Amber** (#ffd48a). The clock label and time on the ink bar after hiding time runs out. It measures 9.8:1 on ink.

### Service

**Check service** uses its own scale for RTD frequency. The panel pairs each color with a number or a label.

- **Lines and stops.** Up to 10 minutes between pickups is dark green (#01503f), up to 15 is green (#007f26), up to 30 is ocher (#c18700), and over 30 is red (#db2615). **Rare** is dark red (#5c0015) and **No trips** is gray (#727d8c).
- **Reach.** A stop is green (#007f26) when every departure gets there, ocher (#c18700) when some do, and red (#db2615) when none do. For one departure, blue (#1d5fd6) marks stops reached only with a final run.

### Icon

`public-live/live/icon.svg` draws a sky route line with two white stations and a marigold location pin on an ink square. The games screen shows it at 48px and runs its route line to both edges of the header. Its two colors are also used in the app.

- **Icon Sky** (#66cdf7). The clock time, the route line in the games header, and button borders on the ink bars. It measures 7.6:1 on ink.
- **Icon Marigold** (#ffcc57). The start star.

### In practice

**Action color.** Reserve solid blue fills for primary actions and selected controls. Status hues stay on text, outlines, and marks. RTD route colors appear as small square swatches beside route codes and on the path of the one line a player is inspecting. **Check service** colors lines by frequency and draws the selected line in ink.

**Street contrast.** Street tiles render at `saturate(0.28) contrast(0.83) brightness(1.1)`. A navy tint at 7% marks the confirmed area. The same color at 33% outside an editable outline and 66% outside a confirmed border keeps surrounding streets in context. During hiding and seeking, ink covers outside streets unless the player opens a whole line. The ink border on its white casing, stop marks, meeting point and clues stay above the shading. White edges keep clue lines and dimmed stops visible.

## Typography

**Heading font.** Poppins Bold (700), served from `src/live/poppins-latin-700.woff2` with `font-display: swap` and a system-ui fallback. Only `h1`, `h2`, and `h3` use it.

**Body font.** The system UI stack, so text matches each phone's own interface.

**Mono font.** `ui-monospace` with SF Mono, Menlo, and Consolas fallbacks. Only the revealed invite link uses it.

Every count, timer, route code, and number input uses tabular numerals through `.num`, `time`, or `font-variant-numeric: tabular-nums`.

### Hierarchy

- **Page heading** (Poppins 700, 1.5rem, 1.2). The games screen, the handoff page, and message pages.
- **Dialog title** (Poppins 700, 1.1875rem, 1.25). Confirmation questions and sheet titles.
- **Bar title** (Poppins 700, 1.0625rem, 1.2). Top bar titles and panel section headings. Bar titles drop to 1rem below 390px.
- **List heading** (Poppins 700, 1.125rem, 1.3). **On this phone**, **Ongoing games**, and the date in a day's review.
- **Setup count** (system 700, 1.5rem, 1.15, tabular). The stop count and area in the setup panel head.
- **Clock** (system 700, 1.375rem, 1.1, tabular). The top bar time, in Icon Sky. The play zone count uses the same size at 1.15.
- **Body** (system 400, 1rem, 1.4). Panel text. Buttons use weight 600, and primary buttons and the selected tab use 700. Inputs never drop below 16px.
- **Secondary** (0.9375rem, 1.35). Banners, muted notes, and compact buttons.
- **Help** (0.875rem). Hints, blocked reasons, and guide notes.
- **Label** (600, 0.8125rem). Field labels such as **Selected** and **If they answer**, stop metadata, and tab counts.
- **Caption** (600, 0.75rem). The map legend and the clock label.

### In practice

**Stable clock width.** Use tabular numerals so the time stays steady as the digits change.

## Layout

Each screen is a fixed full-viewport column. In setup and play, the top bar comes first, then the map, then the panel. Safe-area insets pad every edge.

- **Games screen.** An ink header holds the title, **Create game**, and **Join game**. The lists scroll below it on Paper in one 34rem column.
- **Day review and Check service.** Each opens over setup or play with its own top bar, map, and panel. The panel sizes match setup. Closing one returns to the same place.
- **Phones held upright and tablets below 900px.** The panel sits under the map. The setup panel is 46dvh with a 260px minimum and expands to 76dvh. The play panel is 52dvh with a 300px minimum and expands to 80dvh. The Play, History, and Game tabs shrink the panel to its content, up to 52dvh, so waiting players see more map. Plan keeps the full height. Below 480px wide and up to 520px tall, the play panel takes 60dvh.
- **Phones held sideways.** From 480px wide and up to 520px tall, the panel sits to the right of the map with a left rule. It takes 46vw, from 280px to 360px, plus the right safe area. The expand toggle hides.
- **900px and wider.** The panel moves to the right of the map at 400px in setup and 420px in play, with a left rule. The expand toggle hides.
- **Panel anatomy.** A head holds the count and the tabs. A body scrolls with 16px padding. A footer holds the primary action and stays in view while the body scrolls.
- **Map overlays.** Zoom in, zoom out, and fit stack at top right with 8px gaps. The legend or the **Preview** badge sits at top left. Stop details use the scrollable panel so the whole line stays visible on the map.
- **Border fit.** The map opens with the whole border in view and stays that way when the panel or screen changes size. The fit leaves room for the tools, the legend or badge, and the attribution when the map has space. After a player pans or zooms, the map keeps their view until they tap **Show the whole border** or get a new set of suggested stops. While the border is being edited, the gap around it grows from 8px to 12px, and only a change in map width fits it again.
- **Small maps.** The map is a size container. The legend hides below 273px tall or 280px wide. The tools form a row below 182px tall or 250px wide. Below 72px tall the tools hide.
- **Pages.** The handoff and message pages center one 34rem column with 16px gaps.
- **Narrow phones.** Below 480px, **Games** and **Team** stack their icon over the word, and the game's name and round get their own row in the play bar. Below 430px, **Join game** in setup shortens to **Join**. Below 390px, the role moves under the team name. Below 360px, setup tab counts hide.

Spacing steps are 4, 6, 8, 12, 16, 20, and 24px. Gaps inside controls use 6 to 8px. Panels pad at 16px and dialogs at 20px. Buttons, chips, text inputs, and tabs are at least 44px tall. List rows are 48px.

### In practice

**Persistent map.** Keep the map visible while players edit the border, plan questions and read answers. Dialogs and sheets open over it and close back to it.

## Elevation & Depth

The app is flat with 1px Rule Gray borders. Shadows lift only what floats over the map or over the page.

**Shadow Vocabulary**

- **Float** (`0 1px 2px rgb(31 47 63 / 0.1), 0 4px 14px rgb(31 47 63 / 0.12)`, the `--shadow` property). Map tool buttons, the legend, map point labels, the street retry button, and dialogs.
- **Drawer lift** (`0 -6px 18px rgb(31 47 63 / 0.12)`). The top edge of the panel under the map. It is removed when the panel sits beside the map.
- **Raised selection** (`0 1px 3px rgb(31 47 63 / 0.18)`). Primary buttons, the checked segment, and the selected question type.

Dialogs and sheets sit over an ink overlay at 45%. Focus is a 3px Action Blue outline at a 2px offset. On the ink bar the outline turns white.

## Shapes

- 10px corners (`--radius`) on buttons, inputs, cards, notices, and list frames.
- 8px corners on page inputs and inline messages.
- 14px corners on dialogs. The phone sheet uses 16px on its top corners only.
- Full pills on chips, choice pills, tab counts, and the **Preview** badge.
- 6px corners on map point labels and 3px on route swatches.

**Stop marks.** Rail is an ink square and bus is a blue circle, both with a white stroke. Mark size grows with zoom, from a 4px to a 7.5px radius. A stop excluded in setup has a white fill with a red stroke and slash. A stop outside the game shrinks to a slate dot at 30% opacity with a 1px white rim, and setup hides it below zoom 12. The selected stop gets a white halo with a 3px blue ring.

**Border handles.** Corners are 18px white dots with a 3px ink ring. The first corner is a 22px ink dot. Midpoints are 18px dots with an ink plus. A dragged corner scales to 1.25.

**Start star.** The start is an Icon Marigold star with an ink outline and a white edge. It is 34px on the map and 22px in lists. A short ink post joins it to its stop, so the stop mark stays visible and still takes the tap. The star stands above, right, left, or below the stop, on the side that hides the fewest labels and stops. A white **Start** tag appears where it fits. A start tried in **Suggest stops** or **Check service** shows a smaller star inside a dashed ink circle.

**Lines.** The shared border is a solid 4px ink line on an 8px white casing. During an edit, the new border is a solid 3px ink line that turns red when it isn't valid. The old border stays as a dashed 2px ink line at 50% opacity, and the closing edge of a new drawing is dashed. A question tried on the Plan tab draws its circles and lines in ink with a 6px dash. A sent question draws the same shapes solid on the Play and History tabs. The hider's zone is a solid blue 2px circle with a 10% fill.

### In practice

**Private previews.** A dashed ink outline means a trial that only this phone shows. The **Preview** badge, the **with trials** tag, trial outcome buttons, saved trial cards, a trial start, and trial circles and lines all use it. Border lines are dashed only while the organizer edits. Every other shared state is drawn solid.

**Transit symbols.** Use shape as the first clue to the transit mode. Lists use the same 14px glyphs as the map, so a square is always rail.

**Line inspection.** Show one line in its RTD color with ink and white edges. Fade other stops to 25% opacity. Crosses mark stops left out of the game, red slashes mark manual exclusions in setup and hollow marks show stops ruled out by answers. Space crowded crosses apart and keep the full count and list in the panel. The start star stays visible over a cross. Only this phone shows the line, and a cross never limits where players can ride. The first tap anywhere on the map closes the line, even on another stop, and brings back the earlier stops. The next tap can open another stop.

## Components

### Buttons

Buttons are plain and tall enough for one thumb. Primary and secondary buttons scale to 0.98 while pressed, unless reduced motion is on.

- **Primary.** Action Blue fill, white 700 text, 44px tall, 10px corners, 16px side padding, and the Raised selection shadow. Fill colors change over 120ms ease-out. Disabled buttons drop to 50% opacity.
- **Blocked primary.** The label stays, the fill turns Press Wash, the text turns Slate at 4.9:1, and `aria-disabled` is set. The reason sits above it in slate at 0.875rem, as in "You can send questions once seeking starts."
- **Secondary.** White fill, Rule Gray border, ink text. On the ink bar it turns transparent with an Icon Sky border and white text. A destructive secondary keeps the white fill and uses red text.
- **Tinted secondary.** Notice Wash fill, #b9cdf2 border, and #174fb5 text. It marks a suggested next step, such as **Suggest stops** or **Plan questions**.
- **Icon button.** A 44px square secondary. Over the map it carries the Float shadow. In banners, notices, and cards it drops its border.
- **Working state.** A spinning `LoaderCircle` turns every 900ms, or every 2400ms with reduced motion, beside a verb such as **Sending** or **Swapping…**.

### Games screen

Each list looks like a transit line with one stop per game. The status is always written out.

- **On this phone.** This list comes first and appears only when the phone has a game. Its line is Action Blue. A row shows the name, team, and status, with **Resume**. A new game shows **Send links** until someone picks a team, or **Finish** when its creation wasn't confirmed. A game without a public name reads "Unlisted game".
- **Ongoing games.** Its line is Slate and each row ends in **Join**. Text above the list says that anyone can see the names and that joining takes a team link. A game on this phone appears only in the first list. **Refresh** reloads the list, and **Show more games** extends it.
- **Stops on the line.** A waiting or unlisted game has a hollow stop, a game in play has a filled one, and a game between rounds has a small dot inside.
- **Join dialog.** From a row, the title names the game and the dialog accepts only that game's links. From **Join game**, it accepts any team link.

### Top bar

The ink bar answers "who am I and how long is left" after a phone wakes. **Games** sits at the far left and returns to the list. Next come the team and role in Poppins, as in "Team B · Seeking". A smaller line gives the game's name, "Round 1", and the round's day once it starts. The right side shows the clock label over the tabular time in Icon Sky, then an outlined **Team** button with the `Users` icon. The label reads "Hiding time" before the round, "Hiding ends in" during the countdown, "Hiding time is up" at zero, "Seeking for" while seeking, and "Found after" at the end. Setup shows a back arrow to the games, "Denver Hide & Seek", the first date, how many more days are planned, the hiding time, and **Join game**.

### Panel tabs and count head

The panel head sits on Paper. It states the number that matters in #174fb5, then the tabs.

- Setup shows "132 stops · 672.3 sq mi" with a detail line such as "62 rail · 70 bus · Within the Medium guide".
- Play shows "9 of 31 zones possible". The number turns red at zero. With trials on, a dashed **with trials** tag follows and a second line gives the count from answers alone.
- Tabs share the width equally at 44px in slate 600. The selected tab turns bold #174fb5 with a 3px blue underline. A 13px white dot with a blue ring sits on that line like a station. Counts sit in Selection Tint pills. A 9px red dot marks unread activity.
- Setup tabs are Game, Border, Routes, and Stops. Play tabs are Play, Plan, History, and Game.

### Inputs

Inputs are 44px tall with a white fill, a Rule Gray border, 10px corners, and 8px 12px padding. Unit inputs show the unit, such as `min` or `mi`, in slate at the right edge. Search fields lead with a `Search` icon. An invalid field turns its border red. Fields focus with the 3px blue outline.

### Selection controls

- **Segmented control.** A paper track with a 3px inset holds the game size, how to pick stops, or **Snap to**. **Spaced Rail + Bus** takes a full row above the two trip-based choices. The checked segment is Action Blue with white text, a check mark, and the Raised selection shadow.
- **Route filter chips.** All rail, All bus, and None are 44px pills with a slate count. A pressed chip takes a blue border, a Selection Tint fill, and #12408f text.
- **Plan chips.** Question types and common distances are white 44px chips with ink text. The selected question type fills Action Blue with white text. A selected distance looks like a pressed route filter chip.
- **Choice pills.** Radio choices inside a trial question are 44px outlined pills. A checked pill fills Action Blue with white text.
- **Answer options.** The hider picks an answer from 48px rows with a 20px radio. A checked row takes Notice Wash and a 1px blue ring.
- **Route and stop rows.** Rows are 48px with a 20px checkbox or a stop glyph. Route rows show a tabular route code with its RTD color swatch and a slate stop count.

### Play days

A day is a date with a start and end time in Denver. A game can have up to 21.

- **In setup.** The underlined date and pencil in the top bar open the name and days on **Game** without bringing up the keyboard. While editing the border or choosing suggestions, the date is plain text. Each day has a date, start time and end time. Each later day has **Remove**, and **Add another day** sits below the list. The map and stop count show the first day. A notice appears when a date falls after the game would be removed.
- **Before a round.** Hiders choose from a **Play day** menu that marks today. The hours and stop count sit below it. Outside the hours, an amber note appears and **Start hiding** still works. Seekers see which day is on the map.
- **During the game.** Either team can use **Play days** on the **Game** tab. Each day has a pencil and a trash can, and **Add a day** sits below the list. Once a round starts, a card shows the day it uses, and text says which round a change applies from.

### Plan from start

On **Game**, the host can plan from a meeting stop before choosing a border. The preview separates all stops in reach from the suggested hiding list. Only **Use border and stops** applies the star, departure, border and list. The proposed border has the same handles and controls as a drawing. **Suggest again** works inside the edited border and opens on **Spaced Rail + Bus**.

### Suggest stops

The panel opens on **Spaced Rail + Bus**, even when the game has a meeting star. It shows a stop limit and a route filter. The preview gives the stop count, explains where hiders must finish and offers **Check service** as an optional estimate. **Use as start** moves the star in the preview and keeps the spaced list. **Use these stops** applies both changes. **Cancel** keeps the previous meeting point. **Different starts** and **One start** bring back the trip details. Switching back to **Spaced Rail + Bus** restores the game's meeting point and discards any trial start from the trip planner.

### Day review

Each day's stops get a full-screen review with the **Preview** badge on the map. The top bar gives the day's place in the list, as in "Day 2 of 3". The panel head shows the date, hours, and stop count. The panel holds the start, **Check service**, and a searchable stop list. **Back** and **Use these stops** share the footer. In a game that exists, the primary button reads **Review change**. The confirmation dialog follows the last day.

### Check service

This read-only view opens from setup, from a suggestion preview, or from a day's review. The top bar shows the date, hours, and hiding time. The panel has three tabs. It opens on **Heatmap** from **Border** and on **Lines** elsewhere. Closing the view leaves the setup as it was.

For a proposed or applied list, **Lines** and **Heatmap** show the day's hiding stops above the service data. The map key gives the count and identifies rail squares and bus circles. A selected line's frequency color surrounds each hiding stop it serves. A tap on a hiding stop in **Heatmap** picks that stop even when another stop shares its screen position. The list still includes all service stops inside the border. **Reach** uses its own colors.

- **Lines.** Every RTD line with a pickup inside the border, most frequent first. A row shows the route code in a box outlined in its frequency color, the name, and the typical gap in bold. A color key stays in the panel head.
- **One line.** Tap a row or a line on the map. The line turns ink, the others fade to 25% opacity, and dots color its stops by their less frequent direction. The panel groups the stops with the least frequent first. **All lines** or one tap on the map goes back.
- **Heatmap.** A continuous red-to-green scale shows the best one-way pickup rate near each place, clipped to the border. The key covers one, two, four and six or more pickups an hour. Separate swatches mark a single pickup, no pickups and no nearby stop. Players can search stops by name, select one on the map or browse the groups by frequency.
- **Reach.** This tab counts departures from the start at every whole minute of the hours. The end time is left out, and each departure gets the full hiding time. The map and list show how many departures reach each hiding stop. Picking a minute shows that departure alone. A different start stays inside this view.
- **Add a final run.** This starts on for a fixed-start suggestion and off elsewhere. The checkbox switches the map, chart and list together while keeping the same departure and hiding stops. The text below it says how many destinations the run adds. For one departure, **Only with a run** lists those stops separately and marks them blue on the map.
- **Limits.** **How we count** opens a short list under the results. It says that the numbers come from RTD's schedule and leave out delays and closures.

### Border editor

The top bar offers **Freehand**, **Radius**, **Points** and **Pan**. A drag shows a live area estimate, with a dashed closing edge or radius. On release, a valid outline gets handles and a size comparison. The fit button scales the draft toward the upper guide. **Heatmap** stays available while drawing and editing. It colors the region for the first day's hours, with the key below the map so it stays clear of the handles.

The editor replaces the setup tabs with a title, the live stop count and area, a hint, **Snap to**, and the buttons. The hint names the road under a point and the points that the border follows it to. It turns red to explain a refused change. On phones, the buttons drop their icons and share one row, so they also fit beside the map on a phone held sideways.

### Official questions

On **Plan**, **Official questions** opens a sheet. The six family buttons stay above the scrolling question list. A blue **Map** label marks a question that can narrow the zones. **Manual** and **Photo** labels use slate. **Unavailable** lists excluded questions and gives a reason for each. Choosing a question moves focus to the editable form. Closing the sheet without choosing keeps the draft.

### Trial outcomes and saved trials

Each player can try a question privately before anyone sends it. Under **If they answer**, one dashed button per answer shows the answer and its zone count, as in "Inside" over "9 zones". Pressing one previews that answer on the map and gives the button an ink ring on Hover Wash. A line below states how many zones fit either answer. **Save trial** adds the question to **Saved trials**, a list of dashed ink cards that turn Rule Gray when switched off. The Plan tab states "Trials stay on this phone. Teammates don't see them." The **Show confirmed map** checkbox hides every trial.

### Confirmation dialog

One dialog confirms each game action. Confirm before creating a game, starting the timer, locking a stop, sending a question or answer, marking the hiders found, swapping roles, or adding, changing, or removing a play day.

- The title is a question, as in "Hide at Union Station?".
- The body says what changes for both teams and what stays hidden.
- The confirm button repeats the action, as in **I'm here** or **Swap roles**. **Cancel** sits to its left. When the row wraps, confirm moves on top.
- While sending, **Cancel** and Escape are disabled and confirm shows the spinner.
- When the game changed during review, nothing is sent and a red message says so. An unconfirmed send offers **Try again** and states that it won't repeat.
- Offline, confirm is disabled and an amber note asks the player to reconnect.
- A phone shows one confirmation at a time.

The dialog is 20px padded with 14px gaps and 14px corners. It rises 12px over 220ms and the overlay fades in over 160ms.

### Team sheet and invites

The **Team** button opens a sheet with a sticky header and a close button. From 600px it is a centered dialog. Below 600px it is a bottom sheet with 16px top corners, up to 88dvh.

- **Your name.** Optional. Both teams see it beside actions that phone confirms.
- **Invite.** **Share Team A link** is primary when the browser can share. **Copy link** and **Show link** are secondary. **Show link** reveals a read-only mono field. A status line below reports the result in green, amber, or red.
- **Alerts.** A slate line explains the alert state, with **Turn on alerts** or **Turn off alerts**.
- **Other phones.** Text explains how teammates open the same link.
- **Other games.** **Back to games**, **Join a game**, and a red **Leave on this phone**. Text explains that the phone keeps this game and its alerts when another one opens. Leaving forgets the link and turns off the alerts here.

After the organizer creates a game, a handoff page shows one white card per team, as in "Team A · hides first", each with the invite buttons. Below them, "Which team are you on?" offers **I'm on Team A** and **I'm on Team B**. A tap on one team before the other team's link is shared shows an amber warning and turns the button into a red **Open Team A anyway**. **Back to games** leaves both links on this phone for later. If a creation wasn't confirmed, its row in **On this phone** opens a page with **Finish creating**, which never makes a second game.

### Banners and notices

Banners stack above the map under the status bar in 52px rows. Amber banners report offline, unreachable, and not-saving states with **Retry** and a dismiss button. A Hover Wash banner shows "Checking for updates…". Play notices sit in the panel head as Notice Wash rows with a dismiss button. A tap on a notice opens the tab that holds the news.

### Map marks

Map points are 7px ink dots with a white ring. Each name sits in a white tag (13px, 600, 6px corners, Float shadow). Try above the point, then below, right and left. Leave 4px around tags, points, controls and the edge of the map. If no side fits, keep the dot and hide the tag. Check again after a pan, zoom or resize. The full list of places stays in the question panel.

The setup legend lists Rail, Bus, Excluded, and Not in game with the same glyphs. The street retry button appears at bottom left when no tile loads.

### Round end and role swap

When a team marks the hiders found, Play shows "Team A found after 12:34" with the time in tabular numerals. A line below gives the seeking start, the found time, and the question count. The footer holds **Swap roles**. Its confirmation names the next round, which team hides and which seeks, and states that the last round stays in History.

## Do's and Don'ts

### Do

- **Do** keep the map on screen in setup and play. Use a 46dvh to 80dvh panel on phones held upright, a 280px to 360px side panel on phones held sideways, and a 400px or 420px side panel from 900px.
- **Do** put one full-width primary action in the panel footer. Show the reason above it while it is blocked.
- **Do** draw a trial that only this phone shows with a dashed ink outline and a word that names it.
- **Do** send every shared action through the confirmation dialog. Write the title as a question and repeat the action on the confirm button.
- **Do** say who can see a name, a link, or a change beside the control that shares it.
- **Do** write out the number or word behind each service color and game status.
- **Do** use tabular numerals for counts, clocks, route codes, and number inputs.
- **Do** tell rail from bus by shape, with ink squares and blue circles.
- **Do** keep street tiles at `saturate(0.28) contrast(0.83) brightness(1.1)` under the marks.
- **Do** keep primary buttons, text inputs, and tabs at least 44px tall and input text at least 16px.
- **Do** honor reduced motion. Drop the panel height transition and the dialog rise, slow the spinner to 2400ms, and jump the map instead of flying.

### Don't

- **Don't** dash an outline for state the other team can already see.
- **Don't** fill a button with a status color. Red stays on text, outlines, and marks.
- **Don't** use Icon Sky outside the app icon and the ink bars, or Icon Marigold outside the app icon and the start star.
- **Don't** use the CARTO Voyager basemap. Use OpenStreetMap tiles.
- **Don't** set body text or numbers in Poppins. Only `h1`, `h2`, and `h3` use it.
- **Don't** open a second confirmation while one is open, or let a later action replace an earlier one without a dialog.
- **Don't** apply these tokens to the standalone map outside `src/live`.
