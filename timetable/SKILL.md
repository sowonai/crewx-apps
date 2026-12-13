---
name: timetable
description: Create and update daily or weekly schedules with the Timetable App.
---

# Timetable agent guide

The screen and actions edit Markdown schedule documents under `docs/timetables/`. `sample/focus-day.md` contains fictional entries.

## Safe workflow

1. Call `load` to inspect available documents and select the intended one.
2. Read the current version before writing. Use `create_timetable` for a new document and `upsert_entry` for a targeted change.
3. Preserve existing entries unless the person asks to replace them. Use the returned document ID, entry IDs, and version.
4. Do not invent class names, locations, or attendance. If a time is unclear, ask or leave it unspecified.
5. Read the schedule again after a write and summarize the result.

Supported actions include `rename_timetable`, `delete_timetable`, `delete_entry`, `replace_markdown`, and `set_theme`. Follow the live CrewX action schema for required fields.
