/** Event-driven idle gate; retries a failed notification, never polls for changes. */
export const externalChange = (result, active, deck) =>
  !result?.isError &&
  active &&
  !!deck &&
  result?.structuredContent?.state?.deckId === deck.id &&
  result.structuredContent.state.revision > deck.revision;
export function createApplyGate({
  isIdle,
  apply,
  failed = () => {},
  schedule = queueMicrotask,
  retrySchedule = (fn) => setTimeout(fn, 100),
  maxRetries = 2,
}) {
  let pending = null,
    running = false,
    scheduled = false,
    retries = 0;
  function kick() {
    if (scheduled) return;
    scheduled = true;
    schedule(async () => {
      scheduled = false;
      if (running || !pending || !isIdle()) return;
      const item = pending;
      pending = null;
      running = true;
      try {
        await apply(item);
        retries = 0;
      } catch (e) {
        if (!pending) pending = item;
        if (retries++ < maxRetries) retrySchedule(kick);
        else {
          pending = null;
          retries = 0;
          failed(e);
        }
      } finally {
        running = false;
        if (pending && retries === 0) kick();
      }
    });
  }
  return {
    notify(item) {
      if (
        !pending ||
        pending.deckId !== item.deckId ||
        item.revision > pending.revision
      )
        pending = item;
      kick();
    },
    idle: kick,
    inspect: () => ({ pending, running, retries }),
  };
}
