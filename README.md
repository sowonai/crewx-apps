# CrewX Apps

This repository contains seven CrewX Apps as reference implementations for new Apps.

| | | |
|---|---|---|
| [![Travel Planner with a three-day coast trip: budget bar, daily stop list and booking details](screenshots/travel-map.png)](travel-map/)<br>Travel Map | [![Workout Log during a Push Day session, with exercise pictures and completed sets in kg and reps](screenshots/workout-log.png)](workout-log/)<br>Workout Log | [![Slides editor showing a startup pitch cover slide and the list of nine slides](screenshots/crewx-slide.png)](crewx-slide/)<br>CrewX Slide |
| [![Spreadsheet with an imported garden budget workbook: monthly costs, subtotals and totals](screenshots/spreadsheet.png)](spreadsheet/)<br>Spreadsheet | [![Timetable showing a circular 24-hour daily plan next to its list of activities](screenshots/timetable.png)](timetable/)<br>Timetable | [![Relation Map linking organizations, people, projects and a decision for a community garden](screenshots/relation-map.png)](relation-map/)<br>Relation Map |
| [![HTML Viewer showing a volunteer sign-up mockup with a finished sticky note](screenshots/html-viewer.png)](html-viewer/)<br>HTML Viewer |  |  |

Workout Log exercise pictures: CC BY-SA 4.0, see [PICTURES.md](workout-log/PICTURES.md).

| App | Route | What it does | Good start for |
|---|---|---|---|
| `travel-map` | actions | Plans trips with itineraries, budgets, transit options, and packing lists. | Personal planning with structured files, maps, and several related actions. |
| `workout-log` | actions | Builds workout routines and records exercise sessions. | A small personal tracker with history and host-managed files. |
| `crewx-slide` | actions | Creates and edits slide decks, with PPTX import and export. | A document editor with structured editing tools and rich previews. |
| `spreadsheet` | actions | Imports workbooks, reviews import changes, and reads cell ranges. | A data review App with a complex local rendering library. |
| `timetable` | actions | Edits daily and weekly schedules stored as Markdown. | A focused editor that turns structured files into an interactive screen. |
| `relation-map` | document | Edits a Markdown document containing a Mermaid map of entities and links. | A screen and agent sharing one editable document. |
| `html-viewer` | actions | Shows approved workspace HTML documents with sticky notes that can be sent to the chat. CrewX 0.9.0 is unsupported; needs a CrewX release that supports its declared permissions and keeps screen-only action restrictions. | A larger App with a sandboxed document frame, Host permissions and screen-only actions. |

Route means how the App's data changes: **document** means the screen and an agent edit a file directly; **actions** means named actions do the work; **static** means a screen without a backend.

To start a new App, copy the closest folder into a CrewX workspace's `apps/<name>/`, then follow its `README.md` and included `SKILL.md`, if present, and rename its manifest, package, server identifiers, capabilities, and data paths. Use the sample files as fictional examples only. Do not copy build output or generated `ui/index.html` files.

Apps listed in `market.json` are built and tested by GitHub Actions (`.github/workflows/build-apps.yml`) on pull requests and pushes to `main`. Each App keeps its own `package-lock.json`, and CI installs with `npm ci --include=dev --ignore-scripts`.

This repo is the only reference source the CrewX app-builder skill uses.
