# Workout Log

![Workout Log during a Push Day session, with exercise pictures and completed sets in kg and reps](../screenshots/workout-log.png)

Exercise pictures: CC BY-SA 4.0, see [PICTURES.md](PICTURES.md).

Builds workout routines, records sets, and keeps a history that an agent can read.

Example requests:

- Create a fictional three-day strength routine with bodyweight and dumbbell exercises.
- Record today's sample workout with three sets of eight goblet squats.
- Show the last four weeks of sessions and summarize the exercises that appear most often.

The screen source is `ui/index.html`; `ui/workout-files-entry.mjs` is included so `node build-ui.mjs` can rebuild its shared file helpers. Run `npm install`, `npm run build`, and `npm test` from this folder. The build uses the CrewX CLI to package the App.

Runtime records are stored by the host under `docs/apps/workout-log/`. `sample/fictional-routine.md` is invented demonstration data.

The embedded exercise illustrations are licensed under CC BY-SA 4.0 and are not covered by the repository's MIT license. Their source and attribution are in `PICTURES.md`.

## Known host limits

The CrewX host provides the App file APIs and CLI packaging command. Workout routines, history, and custom exercises are stored in the host workspace under `docs/apps/workout-log/`.
