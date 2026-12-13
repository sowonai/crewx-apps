// Stable error codes of the travel-map engine. Every code has an English `detail`: the recovery step an agent
// reads in the rejected receipt. The screen maps codes to its own copy, so details are for agents only.
export const ERROR_CODES = new Set([
  'TRIP_NOT_FOUND', 'TRIP_ID_INVALID', 'DOCUMENT_CHANGED', 'DOCUMENT_UNREADABLE',
  'FORMAT_NEWER', 'STOP_UNKNOWN', 'STOP_AMBIGUOUS', 'OPTION_UNKNOWN', 'OPTION_UNAVAILABLE',
  'LOCK_CONFLICT', 'TRIP_UNDATED', 'DATES_HAVE_STOPS', 'PLAN_TOO_LARGE', 'VALUE_INVALID',
  'PHOTO_NOT_FOUND', 'PHOTO_FORMAT_INVALID', 'PHOTO_TOO_LARGE', 'FILE_BUSY', 'FILE_NOT_FOUND',
]);

const DETAILS = Object.freeze({
  TRIP_NOT_FOUND: 'No trip file has this tripId. Call load with {} and copy one of the trip ids it lists.',
  TRIP_ID_INVALID: 'tripId must be a trip id from load: YYYY-MM-DD-place, or draft-place for an undated draft.',
  DOCUMENT_CHANGED: 'The trip file changed after expectedVersion was read, so nothing was written. Call read_plan (or load), check the new version, and retry.',
  FILE_BUSY: 'Another write is holding this trip file, so nothing was written. Wait a moment, then call read_plan and retry with its version.',
  FILE_NOT_FOUND: 'The host does not give this window this trip file, so nothing was written. Do not retry with another trip id: ask the person to open that trip in its own window.',
  DOCUMENT_UNREADABLE: 'The trip file has a format error, so nothing was written. Fix that line in the file, or ask the person.',
  FORMAT_NEWER: 'This trip was saved by a newer Travel Planner format and is read-only here. Ask the person to open it in the newer App.',
  STOP_UNKNOWN: 'No stop matches this key or stopName. Do not guess keys, times or names: call read_plan and copy the stop key, or the exact stopName.',
  STOP_AMBIGUOUS: 'More than one stop has this stopName, so nothing was changed. Call read_plan, then retry with the key of the stop you mean, or add date.',
  OPTION_UNKNOWN: 'The stop key or optionId is not a transit option here. Use an optionId listed under transitOptions in read_plan for that stop.',
  OPTION_UNAVAILABLE: 'That transit option is marked unavailable. Pick an available option from read_plan.',
  LOCK_CONFLICT: 'The change would move a locked (🔒) stop. Unlock it first with edit_stop lock:false, or choose a time that keeps the lock.',
  TRIP_UNDATED: 'This trip has no dates yet (an undated draft). Set start and end with update_trip first, then add dated stops.',
  DATES_HAVE_STOPS: 'A day outside the new dates still has stops, so nothing was written. Move or remove those stops first, then change the dates.',
  PLAN_TOO_LARGE: 'The plan is too large to return in one read. Call read_plan with date set to one day of the trip.',
  PHOTO_NOT_FOUND: 'The photo file is not in this trip folder (docs/trips/<tripId>/). Copy the image there with its file name, then call attach_photo again.',
  PHOTO_FORMAT_INVALID: 'The file is not a real jpg, png or webp image with that extension. Convert it to a real jpg, png or webp, then try again.',
  PHOTO_TOO_LARGE: 'The photo is larger than 600 KB, so it cannot be read or attached. Resize it to 1600 px on the long side and save it at 600 KB or less, then try again.',
  VALUE_INVALID: 'A field is missing, has the wrong type, or is outside its allowed range. Check the input against this action, then retry. Nothing was written.',
});

export class EngineError extends Error {
  constructor(code, detail) {
    super(code);
    this.name = 'EngineError';
    this.code = ERROR_CODES.has(code) ? code : 'VALUE_INVALID';
    this.detail = detail || DETAILS[this.code];
  }
}

// A store refused or failed a file operation. Its code is one of ERROR_CODES, so the engine passes it on unchanged.
export class StorageError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

export function detailFor(code) {
  return DETAILS[code] || DETAILS.VALUE_INVALID;
}
