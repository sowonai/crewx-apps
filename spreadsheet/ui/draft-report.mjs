// The Host's close guard. A window that reports `dirty: true` is not closed silently: the Host asks the person
// first (the title-bar dismiss runs the frame's unload guard). The App reports every change of its unsaved state.
export const DRAFT_STATE_METHOD = 'ui/notifications/crewx-draft-state';

/**
 * `send(message)` posts one notification to the Host (the App's `notification`). Only a change is sent. A send that
 * fails is retried with the next report, so the Host is not left believing an older state.
 */
export function createDraftReporter(send) {
  let lastSent = null;
  return {
    report(dirty) {
      const value = dirty === true;
      if (value === lastSent) return;
      lastSent = value;
      Promise.resolve()
        .then(() => send({ method: DRAFT_STATE_METHOD, params: { dirty: value } }))
        .catch(() => {
          if (lastSent === value) lastSent = null;
        });
    },
  };
}
