import { AppError, CrewXApp, Tool, appFiles, type JsonObject } from '@crewx/sdk/app';
import { EMPTY_STATE, handleAction } from './lib/engine.mjs';
import { createKitStore } from './lib/kit-store.mjs';
import { createPhotoReader } from './lib/photos.mjs';

export default class TravelMapApp extends CrewXApp<JsonObject> {
  static definition = {
    manifestVersion: 2,
    pluginId: 'crewx-app-travel-map',
    definitionId: 'crewx-app-travel-map',
    version: 4,
    name: 'Travel Planner',
    description: 'Trip planner for a person and their agent: review highlights, the schedule, the map and the packing list, then ask the agent to research, record and edit the trip file.',
    entry: 'ui/index.html',
    usage: 'window',
    surfaces: ['inline', 'panel'],
    size: { height: 720 },
    initialState: { path: 'ui/state.json' },
    dataPaths: ['trip.days', 'trip.extras', 'trip.focus', 'trip.notes', 'trip.checklist'],
    stateProjection: { allow: ['trips', 'selectedId', 'trip', 'readOnly', 'errorCode', 'readError'] },
    csp: { connectDomains: ['https://tile.openstreetmap.org'] },
  } as const;

  emptyState(): JsonObject {
    return EMPTY_STATE as JsonObject;
  }

  errorState(_code: string, _detail: string | null, context: { readonly state: unknown }): JsonObject {
    return context.state as JsonObject;
  }

  private async run(actionId: string, input: JsonObject): Promise<JsonObject | undefined> {
    // Trip documents go through the App file kit (D6); the photo bytes are read here, on the desktop only.
    const store = createKitStore(appFiles(this), { photo: createPhotoReader(this.workspaceRoot) });
    const response = await handleAction(actionId, input, this.state, store);
    if ('outcome' in response) throw new AppError(response.errorCode, response.detail, { outcome: 'rejected' });
    // A read that returns no state leaves the window's state untouched.
    if ('state' in response) this.setState(response.state as JsonObject);
    return 'result' in response ? response.result as JsonObject : undefined;
  }

  @Tool({
    name: 'load',
    description: 'Load/select a trip. Then call read_plan to read actual stop keys, booking keys, costs and version before edits.',
    capability: 'travel-map.load',
    inputSchema: {
      type: 'object',
      properties: {
        tripId: { type: 'string', maxLength: 60 },
        focus: { type: 'string', maxLength: 60 },
      },
      required: [],
      additionalProperties: false,
    },
  })
  load(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('load', input);
  }

  @Tool({
    name: 'select_trip',
    description: 'Remember the trip the window shows, so a reopened window shows it again. The window calls it when a person opens another trip. It writes no trip document; agents do not need it.',
    capability: 'travel-map.load',
    inputSchema: {
      type: 'object',
      properties: { tripId: { type: 'string', maxLength: 60 } },
      required: ['tripId'],
      additionalProperties: false,
    },
  })
  selectTrip(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('select_trip', input);
  }

  @Tool({
    name: 'read_plan', description: 'Read the actual plan, including booking and stop keys, costs, version, notes and checklist. Follow nextRead until null; arrays are paginated. Never guess a key from a time or index.',
    capability: 'travel-map.load', mutation: false,
    inputSchema: { type: 'object', properties: { tripId: { type: 'string', maxLength: 60 }, date: { type: 'string', maxLength: 10 }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 50 } }, required: [], additionalProperties: false },
    resultProjection: { allow: ['plan'] },
  })
  readPlan(input: JsonObject): Promise<JsonObject | undefined> { return this.run('read_plan', input); }

  @Tool({
    name: 'create_trip',
    description: 'Create a trip with title and place only. Omit both dates for an undated draft; partySize records the number of people without invented names or ages. Budget defaults to unknown. Companion age is optional; one of: unknown, under10, teens, twenties, thirties, forties, fifties, sixties, seventiesPlus.',
    capability: 'travel-map.create',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', maxLength: 80 },
        place: { type: 'string', maxLength: 30 },
        start: { type: 'string', maxLength: 10 },
        end: { type: 'string', maxLength: 10 },
        from: { type: 'string', maxLength: 40 },
        with: { type: 'string', maxLength: 40 },
        style: { type: 'string', maxLength: 40 },
        stay: { type: 'string', maxLength: 40 },
        partySize: { type: 'integer', minimum: 1, maximum: 100 },
        companions: {
          type: 'array',
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', maxLength: 40 },
              age: { type: 'string', maxLength: 13 },
              note: { type: 'string', maxLength: 200 },
            },
            required: ['name'],
            additionalProperties: false,
          },
        },
        budget: { type: 'integer', minimum: 0, maximum: 100000000 },
        budgetBasis: { type: 'string', maxLength: 2, enum: ['전체', '1인'] },
        budgetFlight: { type: 'string', maxLength: 2, enum: ['포함', '제외'] },
        goDep: { type: 'string', maxLength: 5 },
        goArr: { type: 'string', maxLength: 5 },
        backDep: { type: 'string', maxLength: 5 },
        backArr: { type: 'string', maxLength: 5 },
        lodgingName: { type: 'string', maxLength: 80 },
        lodgingAmount: { type: 'integer', minimum: 0, maximum: 100000000 },
      },
      required: ['title', 'place'],
      additionalProperties: false,
    },
  })
  createTrip(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('create_trip', input);
  }

  @Tool({
    name: 'update_trip', description: 'Update only supplied trip fields. Set both start/end to confirm draft dates; id stays the same. notes replaces up to 30 short notes. Record untimed pickup order or unknown details here. Dates cannot discard existing stops. Companion age is optional; one of: unknown, under10, teens, twenties, thirties, forties, fifties, sixties, seventiesPlus.',
    capability: 'travel-map.edit',
    inputSchema: { type: 'object', properties: {
      tripId: { type: 'string', maxLength: 60 }, expectedVersion: { type: 'string', maxLength: 71 },
      title: { type: 'string', maxLength: 80 }, place: { type: 'string', maxLength: 30 },
      start: { type: 'string', maxLength: 10 }, end: { type: 'string', maxLength: 10 },
      from: { type: 'string', maxLength: 40 }, with: { type: 'string', maxLength: 40 }, style: { type: 'string', maxLength: 40 }, stay: { type: 'string', maxLength: 40 },
      partySize: { type: 'integer', minimum: 1, maximum: 100 },
      companions: { type: 'array', maxItems: 20, items: { type: 'object', properties: { name: { type: 'string', maxLength: 40 }, age: { type: 'string', maxLength: 13 }, note: { type: 'string', maxLength: 200 } }, required: ['name'], additionalProperties: false } },
      notes: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 200 } },
    }, required: ['tripId', 'expectedVersion'], additionalProperties: false },
  })
  updateTrip(input: JsonObject): Promise<JsonObject | undefined> { return this.run('update_trip', input); }

  @Tool({
    name: 'add_stops', description: 'Insert 1–30 stops into dated days at their time: each goes before the first stop that starts later (same time: after it), so the day stays in time order. The stop that follows an insertion gets a review mark on its travel line. date/time/name required. kind defaults to the miscellaneous kind, duration to 0, lock to false. legMode and legMinutes (send both) write the travel line into the new stop; not allowed for the first stop of a day. No guessed time: use update_trip.notes if unknown. Read keys/version again after saving. No automatic route estimates.',
    capability: 'travel-map.edit',
    inputSchema: { type: 'object', properties: {
      tripId: { type: 'string', maxLength: 60 }, expectedVersion: { type: 'string', maxLength: 71 },
      stops: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'object', properties: {
        date: { type: 'string', maxLength: 10 }, time: { type: 'string', maxLength: 5 }, name: { type: 'string', maxLength: 120 },
        duration: { type: 'integer', minimum: 0, maximum: 1440 }, kind: { type: 'string', maxLength: 12 }, note: { type: 'string', maxLength: 200 }, lock: { type: 'boolean' },
        lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 },
        legMode: { type: 'string', maxLength: 12 }, legMinutes: { type: 'integer', minimum: 0, maximum: 1440 },
      }, required: ['date', 'time', 'name'], additionalProperties: false } },
    }, required: ['tripId', 'expectedVersion', 'stops'], additionalProperties: false },
  })
  addStops(input: JsonObject): Promise<JsonObject | undefined> { return this.run('add_stops', input); }

  @Tool({
    name: 'set_checklist',
    description: 'Replace the full preparation list: up to 100 items and 10 groups. Send only text, checked, group, owner (a name the person gave), mart (buy at the mart) and stopKey (a stop key from read_plan) for each item. Leave out any field that read_plan shows as null, and never send stopName or linkLost (read-only). Send every item you keep, or it is cleared. items:[] clears the list.',
    capability: 'travel-map.edit',
    inputSchema: { type: 'object', properties: {
      tripId: { type: 'string', maxLength: 60 }, expectedVersion: { type: 'string', maxLength: 71 },
      items: { type: 'array', maxItems: 100, items: { type: 'object', properties: {
        text: { type: 'string', maxLength: 200 }, checked: { type: 'boolean' }, group: { type: 'string', maxLength: 20 },
        owner: { type: 'string', maxLength: 20 }, mart: { type: 'boolean' }, stopKey: { type: 'string', maxLength: 60 },
        stopName: { type: 'string', maxLength: 120 }, linkLost: { type: 'boolean' },
      }, required: ['text'], additionalProperties: false } },
    }, required: ['tripId', 'expectedVersion', 'items'], additionalProperties: false },
  })
  setChecklist(input: JsonObject): Promise<JsonObject | undefined> { return this.run('set_checklist', input); }

  @Tool({
    name: 'edit_stop',
    description: 'Edit a stop or booking. Supply either key copied from read_plan OR exact stopName (optional date). Ambiguous names are rejected. A time or index is not a key. newName renames it (its links, photos, cost and travel line stay). legMode and legMinutes set the travel line into this stop, keeping its cost; send both when it has none (not for a booking or the first stop of a day). Setting either clears its review mark. Times are not moved. splitAmong lists the travelers who share the cost (names from read_plan; [] or every traveler clears the list); it needs a cost above zero. Coordinates: send lat and lng together, only from a map or search result; clearLocation:true removes them.',
    capability: 'travel-map.edit',
    inputSchema: {
      type: 'object',
      properties: {
        tripId: { type: 'string', maxLength: 60 },
        expectedVersion: { type: 'string', maxLength: 71 },
        key: { type: 'string', maxLength: 60 },
        stopName: { type: 'string', maxLength: 120 },
        date: { type: 'string', maxLength: 10 },
        startMinute: { type: 'integer', minimum: 0, maximum: 2879 },
        lock: { type: 'boolean' },
        duration: { type: 'integer', minimum: 0, maximum: 1440 },
        costState: { type: 'string', maxLength: 7, enum: ['amount', 'free', 'missing', 'none'] },
        costAmount: { type: 'integer', minimum: 0, maximum: 100000000 },
        costBasis: { type: 'string', maxLength: 2, enum: ['전체', '1인'] },
        costCategory: { type: 'string', maxLength: 6, enum: ['숙소', '식비', '이동', '체험·입장', '쇼핑·기타', '항공'] },
        paidBy: { type: 'string', maxLength: 20 },
        note: { type: 'string', maxLength: 200 },
        lat: { type: 'number', minimum: -90, maximum: 90 },
        lng: { type: 'number', minimum: -180, maximum: 180 },
        clearLocation: { type: 'boolean' },
        newName: { type: 'string', maxLength: 120 },
        legMode: { type: 'string', maxLength: 12 },
        legMinutes: { type: 'integer', minimum: 0, maximum: 1440 },
        splitAmong: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 20 } },
      },
      required: ['tripId', 'expectedVersion'],
      additionalProperties: false,
    },
  })
  editStop(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('edit_stop', input);
  }

  @Tool({
    name: 'move_stop',
    description: 'Move a trip stop to another position in the same day.',
    capability: 'travel-map.move',
    inputSchema: {
      type: 'object',
      properties: {
        tripId: { type: 'string', maxLength: 60 },
        expectedVersion: { type: 'string', maxLength: 71 },
        key: { type: 'string', maxLength: 60 },
        toIndex: { type: 'integer', minimum: 0, maximum: 30 },
      },
      required: ['tripId', 'expectedVersion', 'key', 'toIndex'],
      additionalProperties: false,
    },
  })
  moveStop(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('move_stop', input);
  }

  @Tool({
    name: 'remove_stop',
    description: 'Remove a trip stop and flag the neighboring travel leg for review.',
    capability: 'travel-map.remove',
    inputSchema: {
      type: 'object',
      properties: {
        tripId: { type: 'string', maxLength: 60 },
        expectedVersion: { type: 'string', maxLength: 71 },
        key: { type: 'string', maxLength: 60 },
      },
      required: ['tripId', 'expectedVersion', 'key'],
      additionalProperties: false,
    },
  })
  removeStop(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('remove_stop', input);
  }

  @Tool({
    name: 'pick_transit',
    description: 'Choose one of the documented transit options.',
    capability: 'travel-map.transit',
    inputSchema: {
      type: 'object',
      properties: {
        tripId: { type: 'string', maxLength: 60 },
        expectedVersion: { type: 'string', maxLength: 71 },
        key: { type: 'string', maxLength: 60 },
        optionId: { type: 'string', maxLength: 24 },
      },
      required: ['tripId', 'expectedVersion', 'key', 'optionId'],
      additionalProperties: false,
    },
  })
  pickTransit(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('pick_transit', input);
  }

  @Tool({
    name: 'read_photo',
    description: 'Read one photo of a stop or booking as an image (at most 600 KB). Take the key and index from read_plan. The image is never stored in the App state.',
    capability: 'travel-map.load', mutation: false,
    inputSchema: { type: 'object', properties: { tripId: { type: 'string', maxLength: 60 }, key: { type: 'string', maxLength: 60 }, index: { type: 'integer', minimum: 0, maximum: 999 } }, required: ['tripId', 'key', 'index'], additionalProperties: false },
    resultProjection: { allow: ['image', 'caption', 'key', 'index', 'total'] },
  })
  readPhoto(input: JsonObject): Promise<JsonObject | undefined> { return this.run('read_photo', input); }

  @Tool({
    name: 'read_photos',
    description: 'Read up to 10 photos of stops or bookings at once. Each item needs key and index from read_plan. Items that fail return an error field instead of image. The trip file is read once, and the photos are read in parallel.',
    capability: 'travel-map.load', mutation: false,
    inputSchema: { type: 'object', properties: { tripId: { type: 'string', maxLength: 60 }, items: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'object', properties: { key: { type: 'string', maxLength: 60 }, index: { type: 'integer', minimum: 0, maximum: 999 } }, required: ['key', 'index'], additionalProperties: false } } }, required: ['tripId', 'items'], additionalProperties: false },
    resultProjection: { allow: ['items'] },
  })
  readPhotos(input: JsonObject): Promise<JsonObject | undefined> { return this.run('read_photos', input); }

  @Tool({
    name: 'attach_photo',
    description: 'Attach a photo that already sits in the trip photo folder to a stop or booking. Send only the file name (jpg, jpeg, png or webp). Give its source with sourceLinkEncoded (the https address, base64url-encoded), sourceTitle, sourceNote and sourceChecked (M/D). highlight:true marks the stop for the cover. If the receipt is failed, the photo may already be attached: read_plan before any retry, and never attach the same file twice.',
    capability: 'travel-map.edit',
    inputSchema: { type: 'object', properties: {
      tripId: { type: 'string', maxLength: 60 }, expectedVersion: { type: 'string', maxLength: 71 },
      key: { type: 'string', maxLength: 60 }, stopName: { type: 'string', maxLength: 120 }, date: { type: 'string', maxLength: 10 },
      image: { type: 'string', maxLength: 120 }, caption: { type: 'string', maxLength: 120 }, highlight: { type: 'boolean' },
      sourceLinkEncoded: { type: 'string', maxLength: 700 }, sourceTitle: { type: 'string', maxLength: 120 }, sourceNote: { type: 'string', maxLength: 200 }, sourceChecked: { type: 'string', maxLength: 5 },
    }, required: ['tripId', 'expectedVersion', 'image'], additionalProperties: false },
  })
  attachPhoto(input: JsonObject): Promise<JsonObject | undefined> { return this.run('attach_photo', input); }

  @Tool({
    name: 'remove_photo',
    description: 'Remove one photo line from a stop or booking. Take the key and index from read_plan. Web source lines stay.',
    capability: 'travel-map.edit',
    inputSchema: { type: 'object', properties: {
      tripId: { type: 'string', maxLength: 60 }, expectedVersion: { type: 'string', maxLength: 71 },
      key: { type: 'string', maxLength: 60 }, index: { type: 'integer', minimum: 0, maximum: 999 },
    }, required: ['tripId', 'expectedVersion', 'key', 'index'], additionalProperties: false },
  })
  removePhoto(input: JsonObject): Promise<JsonObject | undefined> { return this.run('remove_photo', input); }

  @Tool({
    name: 'add_expenses',
    description: 'Record 1–20 costs that have no stop, as booking lines: name, amount in won (1–100,000,000), optional paidBy (a traveler name), splitAmong (traveler names; omit for everyone), splitAmong (traveler names separated by commas; omit it for everyone), category (lodging, food, transit, activities, other or flight; default other) and note (the booking description; without one, a fixed expense word). All items are written or none. A name must not repeat an existing booking name. Read keys again after saving.',
    capability: 'travel-map.edit',
    inputSchema: {
      type: 'object',
      properties: {
        tripId: { type: 'string', maxLength: 60 },
        expectedVersion: { type: 'string', maxLength: 71 },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', maxLength: 120 },
              amount: { type: 'integer', minimum: 1, maximum: 100000000 },
              paidBy: { type: 'string', maxLength: 20 },
              splitAmong: { type: 'string', maxLength: 420 },
              category: { type: 'string', maxLength: 12 },
              note: { type: 'string', maxLength: 200 },
            },
            required: ['name', 'amount'],
            additionalProperties: false,
          },
        },
      },
      required: ['tripId', 'expectedVersion', 'items'],
      additionalProperties: false,
    },
  })
  addExpenses(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('add_expenses', input);
  }

  @Tool({
    name: 'remove_expense',
    description: 'Remove one booking that has no stop, by its key from read_plan (an x followed by a number), with its lines. A locked booking or one with a photo is refused. A stop cost is cleared with edit_stop costState none instead. Later booking keys move up by one: read_plan again before the next edit.',
    capability: 'travel-map.edit',
    inputSchema: {
      type: 'object',
      properties: {
        tripId: { type: 'string', maxLength: 60 },
        expectedVersion: { type: 'string', maxLength: 71 },
        key: { type: 'string', maxLength: 60 },
      },
      required: ['tripId', 'expectedVersion', 'key'],
      additionalProperties: false,
    },
  })
  removeExpense(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('remove_expense', input);
  }

  @Tool({
    name: 'confirm_transfer',
    description: 'Mark one transfer of the settlement in read_plan as sent (sent:true) or not sent (sent:false). from, to and amount must equal one transfer due now exactly, or nothing is written. Sent marks left from older amounts are removed by this call.',
    capability: 'travel-map.edit',
    inputSchema: {
      type: 'object',
      properties: {
        tripId: { type: 'string', maxLength: 60 },
        expectedVersion: { type: 'string', maxLength: 71 },
        from: { type: 'string', maxLength: 20 },
        to: { type: 'string', maxLength: 20 },
        amount: { type: 'integer', minimum: 1, maximum: 100000000 },
        sent: { type: 'boolean' },
      },
      required: ['tripId', 'expectedVersion', 'from', 'to', 'amount', 'sent'],
      additionalProperties: false,
    },
  })
  confirmTransfer(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('confirm_transfer', input);
  }

  @Tool({
    name: 'set_budget',
    description: 'Set or clear a trip budget and its flight inclusion rules.',
    capability: 'travel-map.budget',
    inputSchema: {
      type: 'object',
      properties: {
        tripId: { type: 'string', maxLength: 60 },
        expectedVersion: { type: 'string', maxLength: 71 },
        amount: { type: 'integer', minimum: 0, maximum: 100000000 },
        basis: { type: 'string', maxLength: 2, enum: ['전체', '1인'] },
        flight: { type: 'string', maxLength: 2, enum: ['포함', '제외'] },
      },
      required: ['tripId', 'expectedVersion', 'basis', 'flight'],
      additionalProperties: false,
    },
  })
  setBudget(input: JsonObject): Promise<JsonObject | undefined> {
    return this.run('set_budget', input);
  }
}
