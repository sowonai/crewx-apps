# CrewX Apps

This repository contains six CrewX Apps as reference implementations for new Apps.

| App | Route | What it does | Good start for |
|---|---|---|---|
| `travel-map` | actions | Plans trips with itineraries, budgets, transit options, and packing lists. | Personal planning with structured files, maps, and several related actions. |
| `workout-log` | actions | Builds workout routines and records exercise sessions. | A small personal tracker with history and host-managed files. |
| `crewx-slide` | actions | Creates and edits slide decks, with PPTX import and export. | A document editor with structured editing tools and rich previews. |
| `spreadsheet` | actions | Imports workbooks, reviews import changes, and reads cell ranges. | A data review App with a complex local rendering library. |
| `timetable` | actions | Edits daily and weekly schedules stored as Markdown. | A focused editor that turns structured files into an interactive screen. |
| `relation-map` | document | Edits a Markdown document containing a Mermaid map of entities and links. | A screen and agent sharing one editable document. |

Route means how the App's data changes: **document** means the screen and an agent edit a file directly; **actions** means named actions do the work; **static** means a screen without a backend.

To start a new App, copy the closest folder into a CrewX workspace's `apps/<name>/`, then follow its `README.md` and included `SKILL.md`, if present, and rename its manifest, package, server identifiers, capabilities, and data paths. Use the sample files as fictional examples only. Do not copy build output or generated `ui/index.html` files.

This repo is the only reference source the CrewX app-builder skill uses.
