/**
 * Toast queue rules, no DOM. The screen renders `list()` and forwards pointer/focus to pause/resume.
 *
 * kinds
 *  - info: auto-dismissed after `infoMs`; paused while hovered or focused.
 *  - persistent: stays until closed or its action is used.
 * limits
 *  - at most `max` toasts; newest first in list().
 *  - a new info toast replaces older info toasts; it is dropped when every slot holds a persistent toast.
 *  - a persistent toast is never replaced by an info toast; a new persistent one evicts the oldest info toast,
 *    then the oldest persistent toast. The same `key` or identical persistent text replaces its predecessor.
 */
export function createToasts({
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (h) => clearTimeout(h),
  now = () => Date.now(),
  infoMs = 5000,
  max = 2,
  onChange = () => {},
} = {}) {
  let seq = 0,
    items = []; // oldest first
  const timers = new Map(); // id -> { handle, remaining, started }
  const emit = () => onChange(snapshot());
  const snapshot = () => [...items].reverse().map((t) => ({ ...t }));
  function stop(id) {
    const t = timers.get(id);
    if (t?.handle !== null && t?.handle !== undefined) clearTimer(t.handle);
    timers.delete(id);
  }
  function start(id, ms) {
    const entry = { handle: null, remaining: ms, started: now() };
    entry.handle = setTimer(() => dismiss(id), ms);
    timers.set(id, entry);
  }
  function remove(id) {
    const before = items.length;
    items = items.filter((t) => t.id !== id);
    stop(id);
    return items.length !== before;
  }
  function dismiss(id) {
    if (remove(id)) emit();
  }
  return {
    add({ text, kind = "info", action = null, key = null } = {}) {
      if (typeof text !== "string" || !text) return null;
      if (kind !== "info" && kind !== "persistent") throw Error("toast kind");
      const gone = new Set();
      if (key) for (const t of items) if (t.key === key) gone.add(t.id);
      if (kind === "persistent")
        for (const t of items)
          if (t.kind === "persistent" && t.text === text) gone.add(t.id);
      if (kind === "info")
        for (const t of items) if (t.kind === "info") gone.add(t.id);
      for (const id of gone) remove(id);
      if (kind === "info" && items.length >= max) {
        emit();
        return null;
      }
      while (items.length >= max) {
        const victim =
          items.find((t) => t.kind === "info") ??
          items.find((t) => t.kind === "persistent");
        remove(victim.id);
      }
      const toast = { id: ++seq, text, kind, action, key };
      items.push(toast);
      if (kind === "info") start(toast.id, infoMs);
      emit();
      return toast.id;
    },
    dismiss,
    dismissKey(key) {
      const ids = items.filter((t) => t.key === key).map((t) => t.id);
      for (const id of ids) remove(id);
      if (ids.length) emit();
    },
    clearInfo() {
      const ids = items.filter((t) => t.kind === "info").map((t) => t.id);
      for (const id of ids) remove(id);
      if (ids.length) emit();
    },
    /** Hover or keyboard focus: stop the countdown and remember the time left. */
    pause(id) {
      const t = timers.get(id);
      if (!t || t.handle === null) return;
      clearTimer(t.handle);
      t.remaining = Math.max(0, t.remaining - (now() - t.started));
      t.handle = null;
    },
    resume(id) {
      const t = timers.get(id);
      if (!t || t.handle !== null) return;
      start(id, t.remaining);
    },
    list: snapshot,
    dispose() {
      for (const id of [...timers.keys()]) stop(id);
      items = [];
    },
  };
}
