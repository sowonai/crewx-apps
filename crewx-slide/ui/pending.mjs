// MCP Apps tool-result has CallToolResult params, without a request/receipt id.
// CrewX external state notifications have no result. Keep exactly one call in
// flight; only result-bearing or terminal error notifications can complete it.
export function serialCalls({
  send,
  active = () => {},
  pending = () => {},
  external = () => {},
}) {
  let flight = null,
    queue = Promise.resolve();
  const seen = new Set();
  const key = (r) =>
    r?.structuredContent?.instanceId &&
    Number.isInteger(r?.structuredContent?.revision)
      ? `${r.structuredContent.instanceId}:${r.structuredContent.revision}:${r.isError ? "error" : "result"}`
      : null;
  const isPending = (r) =>
    r?.isError && r.content?.[0]?.text === "ACTION_PENDING";
  const terminal = (r) =>
    !isPending(r) && (r?.isError || r?.structuredContent?.result !== undefined);
  function settle(f, r, error) {
    if (flight !== f) return;
    flight = null;
    active(false, f.params);
    const k = key(r);
    if (k) {
      seen.add(k);
      if (seen.size > 256) seen.delete(seen.values().next().value);
    }
    if (error || r?.isError) {
      const e =
        error ??
        Object.assign(Error(r.content?.[0]?.text ?? "Action failed"), {
          code: r.content?.[0]?.text ?? "ACTION_FAILED",
        });
      f.reject(e);
    } else if (r?.structuredContent?.result !== undefined)
      f.resolve(r.structuredContent.result);
    else f.reject(Object.assign(Error("No result was received."), { code: "NO_RESULT" }));
  }
  function wait(f, reason) {
    f.waiting = true;
    pending(reason, f.params);
    if (f.pushed) settle(f, f.pushed);
  }
  return {
    call(params) {
      const p = queue.then(
        () =>
          new Promise((resolve, reject) => {
            const f = { resolve, reject, waiting: false, pushed: null, params };
            flight = f;
            active(true, params);
            Promise.resolve()
              .then(() => send(params))
              .then(
                (r) => {
                  if (flight !== f) return;
                  if (isPending(r)) wait(f, "pending");
                  else settle(f, r);
                },
                (e) => {
                  if (flight !== f) return;
                  if (e?.code === -32001) wait(f, "unknown");
                  else settle(f, null, e);
                },
              );
          }),
      );
      queue = p.catch(() => {});
      return p;
    },
    notify(r) {
      const k = key(r);
      if (k && seen.has(k)) return true;
      if (!flight || !terminal(r)) {
        external(r);
        return false;
      }
      // A push can race the RPC's ACTION_PENDING response. Buffer it until the
      // direct reply establishes that this call is pending/unknown.
      if (flight.waiting) settle(flight, r);
      else flight.pushed = r;
      return true;
    },
    get waiting() {
      return !!flight?.waiting;
    },
  };
}
