---
name: workout-log
description: Create routines and record workouts with the Workout Log App.
---

# Workout Log agent guide

Use the App actions to manage routines, active workouts, history, and custom exercises. `sample/fictional-routine.md` is made-up demonstration content.

## Safe workflow

1. Read the current routines and history before making a change.
2. Use the action schemas from the running CrewX host. Preserve existing records unless the person asks to replace or remove them.
3. Routine exercise lines use `Exercise Name: sets x reps`, for example `Goblet Squat: 3x8`.
4. Record only the weights, sets, dates, and duration the person provided. Do not infer a completed set from an unfinished workout.
5. After a write, read the saved state again and summarize what changed.

The actions are `migrate`, `rebuild_cache`, `set_routines`, `set_active`, `finish_workout`, `set_history`, and `set_custom_exercises`. Runtime Markdown records live under `docs/apps/workout-log/`.
