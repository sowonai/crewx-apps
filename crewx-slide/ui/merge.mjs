/** Pure three-way reconciliation. Bounds are atomic; style keys are independent. */
const copy = (v) => (v === undefined ? undefined : structuredClone(v));
const normalized = (v) =>
  Array.isArray(v)
    ? v.map(normalized)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .filter(
              (k) =>
                k !== "revision" &&
                k !== "updatedAt" &&
                !(k === "durationMs" && v[k] === 3000) &&
                !(k === "motion" && v[k] === "none"),
            )
            .map((k) => [k, normalized(v[k])]),
        )
      : v;
export const sameContent = (a, b) =>
  JSON.stringify(normalized(a)) === JSON.stringify(normalized(b));
const sorted = (v) =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sorted(v[k])]),
        )
      : v;
const equal = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const normalizedField = (value, field) =>
  (field === "durationMs" && value === 3000) ||
  (field === "motion" && value === "none")
    ? undefined
    : value;
export function changedSlides(base, remote) {
  const b = new Map(base.slides.map((s) => [s.id, s])),
    r = new Map(remote.slides.map((s) => [s.id, s]));
  return [
    ...new Set([
      ...remote.slides.map((s) => s.id),
      ...base.slides.map((s) => s.id),
    ]),
  ]
    .filter((id) => !sameContent(b.get(id), r.get(id)))
    .map((id) => ({
      id,
      index:
        (r.has(id) ? remote : base).slides.findIndex((s) => s.id === id) + 1,
      kind: !b.has(id) ? "added" : !r.has(id) ? "removed" : "changed",
    }));
}
export function mergeDecks(base, local, remote) {
  const conflicts = [];
  const conflict = (context, field) => conflicts.push({ ...context, field });
  function value(b, l, r, context, field) {
    if (field === "durationMs" || field === "motion") {
      b = normalizedField(b, field);
      l = normalizedField(l, field);
      r = normalizedField(r, field);
    }
    if (equal(l, b)) return copy(r);
    if (equal(r, b) || equal(l, r)) return copy(l);
    conflict(context, field);
    return copy(l); // local-wins sentinel
  }
  function fields(b, l, r, context, skip = []) {
    const out = {};
    for (const k of [
      ...new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)]),
    ].sort()) {
      if (skip.includes(k)) continue;
      const v =
        k === "style" || k === "metadata"
          ? undefined
          : value(b[k], l[k], r[k], context, k);
      if (k === "style" || k === "metadata")
        out[k] = objectFields(b[k] ?? {}, l[k] ?? {}, r[k] ?? {}, context, k);
      else if (v !== undefined) out[k] = v;
    }
    return out;
  }
  function objectFields(b, l, r, context, prefix) {
    const out = {};
    for (const k of [
      ...new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)]),
    ].sort()) {
      const v =
        k === "updatedAt"
          ? copy(r[k])
          : value(b[k], l[k], r[k], context, prefix + "." + k);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  function ordered(b, l, r, context, field) {
    const common = new Set(b.filter((id) => l.includes(id) && r.includes(id)));
    const project = (arr) => arr.filter((id) => common.has(id));
    let out = value(project(b), project(l), project(r), context, field);
    // Insert additions and locally retained deleted items beside their source neighbors.
    for (const source of [r, l])
      for (let i = 0; i < source.length; i++) {
        const id = source[i];
        if (out.includes(id)) continue;
        const next = source.slice(i + 1).find((x) => out.includes(x));
        const prev = source
          .slice(0, i)
          .reverse()
          .find((x) => out.includes(x));
        out.splice(
          next !== undefined
            ? out.indexOf(next)
            : prev !== undefined
              ? out.indexOf(prev) + 1
              : out.length,
          0,
          id,
        );
      }
    return out;
  }
  function collection(b, l, r, context, field, merge) {
    const B = new Map(b.map((x) => [x.id, x])),
      L = new Map(l.map((x) => [x.id, x])),
      R = new Map(r.map((x) => [x.id, x])),
      items = new Map();
    for (const id of [...new Set([...B.keys(), ...L.keys(), ...R.keys()])]) {
      const x = B.get(id),
        y = L.get(id),
        z = R.get(id),
        c =
          field === "slides"
            ? { slideId: id, elementId: null }
            : { ...context, elementId: id };
      let item;
      if (!x) {
        if (y && z && !sameContent(y, z)) conflict(c, "added");
        item = copy(y ?? z);
      } else if (!y || !z) {
        if (!y && !z) continue;
        const present = y ?? z;
        if (!sameContent(x, present)) {
          conflict(c, "deleted");
          item = copy(y);
        } // local deletion wins against remote edit
      } else if (sameContent(x, y)) item = copy(z);
      else if (sameContent(x, z) || sameContent(y, z)) item = copy(y);
      else item = merge(x, y, z, c);
      if (item) {
        if (z?.revision !== undefined) item.revision = z.revision;
        items.set(id, item);
      }
    }
    return ordered(
      b.map((x) => x.id),
      l.map((x) => x.id),
      r.map((x) => x.id),
      context,
      field + ".order",
    )
      .filter((id) => items.has(id))
      .map((id) => items.get(id));
  }
  const deck = fields(base, local, remote, { slideId: null, elementId: null }, [
    "slides",
    "revision",
  ]);
  deck.revision = remote.revision;
  deck.slides = collection(
    base.slides,
    local.slides,
    remote.slides,
    {},
    "slides",
    (b, l, r, c) => ({
      ...fields(b, l, r, c, ["elements", "revision"]),
      revision: r.revision,
      elements: collection(
        b.elements,
        l.elements,
        r.elements,
        c,
        "elements",
        (b, l, r, c) => fields(b, l, r, c),
      ),
    }),
  );
  return { deck, conflicts, changedSlides: changedSlides(base, remote) };
}
