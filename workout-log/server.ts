import { AppError, CrewXApp, Tool, appFiles, type JsonObject } from '@crewx/sdk/app';
import { EMPTY_STATE, applyStateAction, migrateStateToFiles, normalizeState } from './lib/workout-files.mjs';

const lineSchema = { type: 'string', maxLength: 600 };
const routineSchema = {
  type: 'object', properties: { id: { type: 'string', maxLength: 40 }, title: { type: 'string', maxLength: 80 }, exercises: { type: 'string', maxLength: 4000 } },
  required: ['id', 'title', 'exercises'], additionalProperties: false,
};
const workoutSchema = {
  type: 'object', properties: {
    id: { type: 'string', maxLength: 40 }, routineId: { type: 'string', maxLength: 40 }, title: { type: 'string', maxLength: 80 }, date: { type: 'string', maxLength: 10 },
    startedAt: { type: 'string', maxLength: 32 }, durationMin: { type: 'integer', minimum: 0, maximum: 1440 }, exercises: { type: 'string', maxLength: 4000 },
  }, required: ['id', 'routineId', 'title', 'date', 'startedAt', 'durationMin', 'exercises'], additionalProperties: false,
};
const exerciseSchema = {
  type: 'object', properties: {
    name: { type: 'string', maxLength: 80 }, equipment: { type: 'string', maxLength: 20 }, muscle: { type: 'string', maxLength: 20 },
  }, required: ['name', 'equipment', 'muscle'], additionalProperties: false,
};

const activeFields = {
  activeTitle: { type: 'string', maxLength: 80 }, activeStartedAt: { type: 'string', maxLength: 32 }, activeRoutineId: { type: 'string', maxLength: 40 },
  activeExercises: { type: 'array', maxItems: 30, items: lineSchema },
};
const workoutHistory = { type: 'array', maxItems: 110, items: workoutSchema };
const deletedIds = { type: 'array', maxItems: 110, items: { type: 'string', maxLength: 40 } };
const objectSchema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object', properties, required, additionalProperties: false,
});
const resultProjection = { allow: ['routines', 'history', 'activeTitle', 'activeStartedAt', 'activeRoutineId', 'activeExercises', 'customExercises'] };
const fileResultProjection = { allow: [...resultProjection.allow, 'migrated', 'conflicts'] };
const actionTool = (name: string, description: string, inputSchema: ReturnType<typeof objectSchema>, result = resultProjection, capability = `workout.${name}`) => ({
  name, description, capability, mutation: true, inputSchema, resultProjection: result,
});

export default class WorkoutLogApp extends CrewXApp<JsonObject> {
  static definition = {
    manifestVersion: 2,
    pluginId: 'workout-log',
    definitionId: 'workout-log',
    version: 2,
    name: 'Workout Log',
    description: 'Log gym workouts: build routines, track sets with kg and reps, and keep a history that agents can read.',
    entry: 'ui/index.html',
    surfaces: ['inline', 'panel'],
    size: { height: 720 },
    initialState: { path: 'ui/state.json' },
    stateProjection: { allow: ['routines', 'history', 'activeTitle', 'activeStartedAt', 'activeRoutineId', 'activeExercises', 'customExercises'] },
  } as const;

  emptyState(): JsonObject { return { ...EMPTY_STATE } as JsonObject; }

  errorState(_code: string, _detail: string | null, context: { readonly state: unknown }): JsonObject {
    return (context.state ?? this.emptyState()) as JsonObject;
  }

  @Tool(actionTool('migrate', 'Back up the current state and create any missing Markdown record files. Safe to run more than once.', objectSchema({}), fileResultProjection))
  async migrate(input: JsonObject): Promise<JsonObject | undefined> { return this.runAction('migrate', input); }

  @Tool(actionTool('rebuild_cache', 'Rebuild the cached routines, workout history and custom exercises from Markdown records.', objectSchema({
    routines: { type: 'array', maxItems: 30, items: routineSchema }, history: workoutHistory,
    customExercises: { type: 'array', maxItems: 40, items: exerciseSchema },
  })))
  async rebuild_cache(input: JsonObject): Promise<JsonObject | undefined> { return this.runAction('rebuild_cache', input); }

  @Tool(actionTool('set_routines', "Replace the saved routines. 'exercises' holds one exercise per line as 'Name: 50x10, 60x8' (kg x reps).", objectSchema({
    routines: { type: 'array', maxItems: 30, items: routineSchema }, deletedIds,
    filesAvailable: { type: 'boolean' },
  }, ['routines']), fileResultProjection, 'workout.setRoutines'))
  async set_routines(input: JsonObject): Promise<JsonObject | undefined> { return this.runAction('set_routines', input); }

  @Tool(actionTool('set_active', 'Save the workout currently in progress. A completed set ends with a check mark.', objectSchema(activeFields,
    ['activeTitle', 'activeStartedAt', 'activeRoutineId', 'activeExercises']), resultProjection, 'workout.setActive'))
  async set_active(input: JsonObject): Promise<JsonObject | undefined> { return this.runAction('set_active', input); }

  @Tool(actionTool('finish_workout', 'Add a finished workout to history and clear the workout in progress.', objectSchema({
    history: workoutHistory, workout: workoutSchema, ...activeFields, filesAvailable: { type: 'boolean' },
  }, ['history', 'activeTitle', 'activeStartedAt', 'activeRoutineId', 'activeExercises']), fileResultProjection, 'workout.finish'))
  async finish_workout(input: JsonObject): Promise<JsonObject | undefined> { return this.runAction('finish_workout', input); }

  @Tool(actionTool('set_history', 'Replace the workout history. Use deletedIds when removing workouts so their files become tombstones.', objectSchema({
    history: workoutHistory, deletedIds, filesAvailable: { type: 'boolean' },
  }, ['history']), fileResultProjection, 'workout.setHistory'))
  async set_history(input: JsonObject): Promise<JsonObject | undefined> { return this.runAction('set_history', input); }

  @Tool(actionTool('set_custom_exercises', 'Replace the custom exercise list.', objectSchema({
    customExercises: { type: 'array', maxItems: 40, items: exerciseSchema }, filesAvailable: { type: 'boolean' },
  }, ['customExercises']), fileResultProjection, 'workout.setCustomExercises'))
  async set_custom_exercises(input: JsonObject): Promise<JsonObject | undefined> { return this.runAction('set_custom_exercises', input); }

  private async runAction(actionId: string, input: JsonObject): Promise<JsonObject | undefined> {
    try {
      const files = appFiles(this);
      if (actionId === 'migrate') {
        const result = await migrateStateToFiles(files, this.state, this.context.nowMs, { allowUnknownRecords: true });
        return { migrated: !result.alreadyDone, conflicts: result.conflicts };
      }
      const fileWritesAllowed = this.context.actor !== 'user' || input.filesAvailable !== false;
      const data = { ...input };
      delete data.filesAvailable;
      const result = await applyStateAction(files, normalizeState(this.state), actionId, data, fileWritesAllowed);
      this.setState(result.state as JsonObject);
      return undefined;
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : 'ACTION_FAILED';
      throw new AppError(code, null, { outcome: code === 'INPUT_INVALID' || code === 'ACTION_UNKNOWN' || code === 'DOCUMENT_CHANGED' ? 'rejected' : 'failed' });
    }
  }
}
