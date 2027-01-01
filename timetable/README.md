# Timetable

![Timetable showing a circular 24-hour daily plan next to its list of activities](../screenshots/timetable.png)

Edits daily and weekly schedules stored as Markdown. The screen gives people a visual timetable while agent actions manage the same documents.

Example requests:

- Create a fictional daily plan with focused work blocks and breaks.
- Add a sample weekly language class on Tuesday and Thursday mornings.
- Move the afternoon reading block to 15:00 and keep the rest of the schedule unchanged.

Run `npm install`, `npm run build`, and `npm test` from this folder. Tests and `sample/focus-day.md` use invented schedule entries.

Runtime documents are stored under `docs/timetables/` in the CrewX workspace.

## Known host limits

The App uses CrewX file APIs and its shared server builder. A compatible CrewX CLI and SDK must be available in the host workspace. `tsconfig.json` contains its own compiler options and does not extend the workspace root config.
