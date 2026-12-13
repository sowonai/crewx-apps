// `정리`: new card positions from the relations alone. Layered drawing (the principle crewx-ui's workflow graph gets from ELK):
// break the cycles, put the cards in layers along the map's direction, order each layer to cross few lines, and leave a slot for every
// relation-name pill between the layers. @dagrejs/dagre does that in 48KB, in the screen's thread, in one deterministic pass; ELK would
// add 1.4MB and block the screen for up to two seconds, because the screen sandbox lets no Worker start.
//
// Same input, same positions: the cards go in as the file lists them. A few other input orders are tried and the drawing with the fewest
// crossings (counted on dagre's own routes) wins; the orders come from a seeded generator, so the winner is the same every time.
//
// Pure and without `node:` imports (the screen bundles it). `createArrangeJob` runs one try per `step`, so the screen can breathe between them.
import dagre from '@dagrejs/dagre';

const RANKDIR = { LR: 'LR', RL: 'RL', TB: 'TB', TD: 'TB', BT: 'BT' };
export const ARRANGE_OPTIONS = Object.freeze({ nodeGap: 40, layerGap: 64, edgeGap: 14, pillStackGap: 4, variants: 8, largeVariants: 3, largeEdges: 100 });

function seeded(seed) {
  let state = (seed * 2654435761 + 12345) >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
}
function shuffled(list, random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

function properCross(p1, p2, p3, p4) {
  const d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x);
  if (Math.abs(d) < 1e-9) return false;
  const t = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d;
  const u = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d;
  return t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6;
}
function crossings(lines) {
  let count = 0;
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const a = lines[i], b = lines[j];
    if (a.v === b.v || a.w === b.w || a.v === b.w || a.w === b.v) continue;
    for (let s = 0; s + 1 < a.points.length; s++) for (let t = 0; t + 1 < b.points.length; t++) if (properCross(a.points[s], a.points[s + 1], b.points[t], b.points[t + 1])) count++;
  }
  return count;
}

export function arrange(input) {
  const job = createArrangeJob(input);
  while (!job.step(1e9)) { /* run to the end */ }
  return job.result();
}

// `cards` optionally carries the screen's measured box per ID; `card` remains the fallback for callers without a DOM.
export function createArrangeJob({ nodes, edges, direction = 'LR', pills = [], card, cards = [], options = {} }) {
  const o = { ...ARRANGE_OPTIONS, ...options };
  const sizes = new Map(cards.map((c) => [c.id, c]));
  const sizeOf = (id) => sizes.get(id) ?? card;
  // dagre keeps its nodes in plain objects, so a card called `constructor` would clash: it gets numbered names inside.
  const inner = new Map(nodes.map((n, i) => [n.id, `v${i}`]));
  // One layout edge per pair of cards: the relations between the same two cards share one slot, their pills stacked.
  const pairs = new Map();
  edges.forEach((edge, index) => {
    if (edge.from === edge.to || !inner.has(edge.from) || !inner.has(edge.to)) return;
    const key = `${edge.from}\u0000${edge.to}`;
    const pill = pills[index] ?? { w: 0, h: 0 };
    const pair = pairs.get(key);
    if (!pair) pairs.set(key, { from: inner.get(edge.from), to: inner.get(edge.to), w: pill.w, h: pill.h });
    else { pair.w = Math.max(pair.w, pill.w); pair.h += pill.h + o.pillStackGap; }
  });
  const pairList = [...pairs.values()];
  const tries = pairList.length < 3 ? 1 : pairList.length > o.largeEdges ? o.largeVariants : o.variants;
  let tried = 0;
  let best = null;
  let output = null;

  const layoutOnce = (seed) => {
    const random = seeded(seed);
    const order = seed === 0 ? nodes : shuffled(nodes, random);
    const edgeOrder = seed === 0 ? pairList : shuffled(pairList, random);
    const g = new dagre.graphlib.Graph({ multigraph: true });
    g.setGraph({ rankdir: RANKDIR[direction] ?? 'LR', nodesep: o.nodeGap, ranksep: o.layerGap, edgesep: o.edgeGap, marginx: 0, marginy: 0 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const n of order) { const size = sizeOf(n.id); g.setNode(inner.get(n.id), { width: size.w, height: size.h }); }
    edgeOrder.forEach((pair, n) => g.setEdge(pair.from, pair.to, { width: pair.w, height: pair.h, labelpos: 'c', minlen: 1 }, `e${n}`));
    dagre.layout(g);
    const lines = [];
    for (const ed of g.edges()) { const l = g.edge(ed); if (l?.points) lines.push({ v: ed.v, w: ed.w, points: l.points }); }
    const positions = {};
    let minX = Infinity, minY = Infinity;
    for (const n of nodes) {
      const v = g.node(inner.get(n.id));
      const size = sizeOf(n.id);
      positions[n.id] = { x: v.x - size.w / 2, y: v.y - size.h / 2 };
      minX = Math.min(minX, positions[n.id].x); minY = Math.min(minY, positions[n.id].y);
    }
    for (const id of Object.keys(positions)) positions[id] = { x: Math.round(positions[id].x - minX), y: Math.round(positions[id].y - minY) };
    return { positions, crossings: crossings(lines) };
  };

  return {
    step(budgetMs = 8) {
      if (output) return true;
      const until = performance.now() + budgetMs;
      while (tried < tries) {
        const found = layoutOnce(tried);
        tried++;
        if (!best || found.crossings < best.crossings) best = found;
        if (best.crossings === 0) tried = tries;
        if (performance.now() >= until && tried < tries) return false;
      }
      output = { positions: best?.positions ?? {}, tries: tried, crossings: best?.crossings ?? 0 };
      return true;
    },
    result() { return output; },
  };
}
