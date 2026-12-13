/** Serial newest-view publication; superseded/failed uploads never advertise a ready handle. */
export function viewSync({
  publish,
  status = () => {},
  delay = 250,
  ttlMs = 25 * 60 * 1000,
  now = Date.now,
}) {
  let latest = null,
    ready = null,
    inFlight = null,
    timer = null,
    error = null,
    readyUntil = 0,
    expiryTimer = null,
    disposed = false;
  const waiters = new Set();
  const settle = (version, err) => {
    for (const w of waiters)
      if (w.version === version) {
        waiters.delete(w);
        err ? w.reject(err) : w.resolve(ready);
      }
  };
  const changed = () =>
    Object.assign(new Error("VIEW_CHANGED"), { code: "VIEW_CHANGED" });
  function expire() {
    if (ready && now() >= readyUntil) {
      ready = null;
      if (expiryTimer) clearTimeout(expiryTimer);
      expiryTimer = null;
      announce();
    }
  }
  function announce() {
    status({
      state: error
        ? "failed"
        : ready === latest?.metadata.snapshotVersion
          ? "ready"
          : "pending",
      snapshotVersion:
        ready === latest?.metadata.snapshotVersion ? ready : null,
      error,
    });
  }
  async function pump() {
    if (
      disposed ||
      inFlight ||
      !latest ||
      ready === latest.metadata.snapshotVersion
    )
      return;
    const value = latest,
      version = value.metadata.snapshotVersion;
    inFlight = version;
    try {
      await publish(value);
      if (!disposed && latest.metadata.snapshotVersion === version) {
        ready = version;
        readyUntil = now() + ttlMs;
        if (expiryTimer) clearTimeout(expiryTimer);
        expiryTimer = setTimeout(expire, ttlMs);
        expiryTimer?.unref?.();
        error = null;
        settle(version);
      }
    } catch (e) {
      if (!disposed && latest.metadata.snapshotVersion === version) {
        error = e;
        settle(version, e);
      }
    } finally {
      inFlight = null;
      if (disposed) return;
      announce();
      if (latest.metadata.snapshotVersion !== version) void pump();
    }
  }
  return {
    enqueue(value, { immediate = false, force = false } = {}) {
      if (disposed) return;
      expire();
      const version = value.metadata.snapshotVersion;
      if (latest?.metadata.snapshotVersion === version && !force) return;
      if (latest) settle(latest.metadata.snapshotVersion, changed());
      latest = structuredClone(value);
      ready = null;
      if (expiryTimer) clearTimeout(expiryTimer);
      expiryTimer = null;
      error = null;
      if (timer) clearTimeout(timer);
      announce();
      timer = setTimeout(
        () => {
          timer = null;
          void pump();
        },
        immediate ? 0 : delay,
      );
    },
    ensure(version) {
      expire();
      if (disposed) return Promise.reject(changed());
      if (latest?.metadata.snapshotVersion !== version)
        return Promise.reject(changed());
      if (ready === version) return Promise.resolve(version);
      error = null;
      if (timer) clearTimeout(timer);
      timer = null;
      const promise = new Promise((resolve, reject) =>
        waiters.add({ version, resolve, reject }),
      );
      void pump();
      return promise;
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(expiryTimer);
      for (const w of waiters) w.reject(changed());
      waiters.clear();
    },
    inspect() {
      expire();
      return {
        state: error
          ? "failed"
          : ready === latest?.metadata.snapshotVersion
            ? "ready"
            : "pending",
        snapshotVersion:
          ready === latest?.metadata.snapshotVersion ? ready : null,
        inFlight,
      };
    },
  };
}
