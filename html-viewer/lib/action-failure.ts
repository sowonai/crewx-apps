export type ActionFailureOutcome = 'failed' | 'rejected';

/**
 * A refusal or failure the backend reports on purpose. `detail` is for the App log and must hold no
 * credential, upstream body or user text. `server.ts` turns it into the SDK's AppError.
 */
export class ActionFailure extends Error {
  readonly code: string;
  readonly detail: string | null;
  readonly outcome: ActionFailureOutcome;

  constructor(code: string, detail: string | null = null, outcome: ActionFailureOutcome = 'failed') {
    super(code);
    this.name = 'ActionFailure';
    this.code = code;
    this.detail = detail;
    this.outcome = outcome;
  }
}
