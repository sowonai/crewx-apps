// Draws the relation lines from card positions alone: orthogonal routes around the cards, and a spot for every relation-name pill.
// Pure and deterministic, no DOM and no `node:` imports (the screen bundles this file and the tests import it).
//
// The lines are never stored in the map file, so this function has to rebuild them from the positions every time: when a map is opened,
// after a card was dragged and when an agent edited the file. The same input gives the same lines.
//
// How it works. The cards are rasterised on an 8px grid (a card plus `clearance` is blocked). Each line is one A* search over
// (cell, heading) states: a step costs 1, a bend `bend`, a cell another line already uses `overlap` (same direction) or `cross`.
// A coarse 32px pre-pass picks a corridor first, so a line across the whole map does not flood the fine grid. Lines are laid shortest
// first and then ripped up and laid again longest first (`reroute` passes: 4, 3 or 1 by the number of lines). A pill goes to a free spot on its finished line; when
// there is none the line is bent through a free slot, and as a last resort the pill sits next to its line.
//
// `createRouteJob` runs the same steps in slices (`step(budgetMs)`) so the screen stays responsive; `routeAll` runs them to the end.
import { overlapRects } from './relation-geometry.mjs';

export const ROUTE_OPTIONS = Object.freeze({
  grid: 8, clearance: 10, stub: 16, pinMargin: 14,
  bend: 10, overlap: 40, cross: 100, adjacent: 2, near: 0.6,
  margin: 200, window: 36, coarse: 4, corridor: 1, reroute: null, maxCells: 800_000,
  pillPad: 6, pillArrowPad: 18, pillGap: 3, viaTries: 8, pillOnLine: 12,
});

const E = 0, S = 1, W = 2, N = 3; // a heading and a card side share one number
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];
const opposite = (side) => (side + 2) & 3;

class Heap {
  constructor() { this.f = new Float64Array(1 << 14); this.s = new Int32Array(1 << 14); this.n = 0; }
  clear() { this.n = 0; }
  push(f, s) {
    if (this.n === this.f.length) {
      const nf = new Float64Array(this.n * 2); nf.set(this.f); this.f = nf;
      const ns = new Int32Array(this.n * 2); ns.set(this.s); this.s = ns;
    }
    const F = this.f, SS = this.s;
    let i = this.n++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (F[p] < f || (F[p] === f && SS[p] <= s)) break;
      F[i] = F[p]; SS[i] = SS[p]; i = p;
    }
    F[i] = f; SS[i] = s;
  }
  pop() {
    const F = this.f, SS = this.s;
    const top = SS[0];
    const n = --this.n;
    if (n > 0) {
      const f = F[n], s = SS[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && (F[c + 1] < F[c] || (F[c + 1] === F[c] && SS[c + 1] < SS[c]))) c++;
        if (F[c] > f || (F[c] === f && SS[c] >= s)) break;
        F[i] = F[c]; SS[i] = SS[c]; i = c;
      }
      F[i] = f; SS[i] = s;
    }
    return top;
  }
}

function simplify(points) {
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && last.x === p.x && last.y === p.y) continue;
    out.push(p);
    while (out.length >= 3) {
      const a = out[out.length - 3], b = out[out.length - 2], c = out[out.length - 1];
      if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) out.splice(out.length - 2, 1);
      else break;
    }
  }
  return out;
}

// The text of everything a route depends on. Equal text, equal routes.
export function routeSignature({ cards, edges, direction = 'LR', pills = [], options = {} }) {
  const opt = Object.entries(options).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join(',');
  const cardText = cards.map((c) => `${c.id}@${c.x},${c.y},${c.w}x${c.h}`).join(';');
  const edgeText = edges.map((e, i) => `${e.from}>${e.to}#${pills[i]?.w ?? 0}x${pills[i]?.h ?? 0}`).join(';');
  return `${direction}|${opt}|${cardText}|${edgeText}`;
}

// The key of a relation line: the same text the screen uses to select a line.
export const routeKey = (edge) => `${edge.from}\u0000${edge.to}\u0000${edge.label ?? ''}`;

// The routes of `previous` ({ cards, edges, pills, routes: Map(routeKey -> route) }) that still hold for `next` ({ cards, edges, pills }):
// neither end moved, the pill has the same size, and no card that moved or was added stands on the line or the pill.
export function keepRoutes(previous, next) {
  const kept = new Map();
  if (!previous?.routes?.size) return kept;
  const before = new Map(previous.cards.map((c) => [c.id, c]));
  const changed = next.cards.filter((c) => {
    const b = before.get(c.id);
    return !b || b.x !== c.x || b.y !== c.y || b.w !== c.w || b.h !== c.h;
  });
  const changedIds = new Set(changed.map((c) => c.id));
  const pillBefore = new Map(previous.edges.map((e, i) => [routeKey(e), previous.pills[i]]));
  next.edges.forEach((edge, index) => {
    if (changedIds.has(edge.from) || changedIds.has(edge.to)) return;
    const key = routeKey(edge);
    const route = previous.routes.get(key);
    const pill = pillBefore.get(key);
    const now = next.pills[index];
    if (!route || !pill || !now || pill.w !== now.w || pill.h !== now.h) return;
    if (routeStillValid(route, changed)) kept.set(key, route);
  });
  return kept;
}

export function routeAll(input) {
  const job = createRouteJob(input);
  while (!job.step(1e9)) { /* run to the end */ }
  return job.result();
}

// Does a finished route still hold when only the cards in `movedRects` (their new rectangles) changed, and neither end of the route moved?
// The screen keeps such routes while it recomputes the rest, so a drag does not turn every line into a curve for a moment.
export function routeStillValid(route, movedRects, clearance = ROUTE_OPTIONS.clearance - 2) {
  if (!route?.ok || !route.points) return false;
  const rects = movedRects.map((r) => ({ x: r.x - clearance, y: r.y - clearance, w: r.w + 2 * clearance, h: r.h + 2 * clearance }));
  for (let i = 0; i + 1 < route.points.length; i++) {
    const a = route.points[i], b = route.points[i + 1];
    const seg = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
    for (const r of rects) if (r.x < seg.x + seg.w && seg.x < r.x + r.w && r.y < seg.y + seg.h && seg.y < r.y + r.h) return false;
  }
  if (route.label) {
    const label = { x: route.label.x - route.label.w / 2, y: route.label.y - route.label.h / 2, w: route.label.w, h: route.label.h };
    for (const r of movedRects) if (overlapRects(label, r, ROUTE_OPTIONS.pillPad)) return false;
  }
  return true;
}

export function createRouteJob({ cards, edges, direction = 'LR', pills = [], options = {} }) {
  const o = { ...ROUTE_OPTIONS, ...options };
  const steps = run();
  let finished = false;
  let output = null;
  const startedAt = Date.now();
  return {
    // Runs the job for about `budgetMs`; true when it is finished.
    step(budgetMs = 8) {
      if (finished) return true;
      const until = performance.now() + budgetMs;
      for (;;) {
        const next = steps.next();
        if (next.done) { finished = true; output = next.value; return true; }
        if (performance.now() >= until) return false;
      }
    },
    result() { return output; },
    get elapsed() { return Date.now() - startedAt; },
  };

  function* run() {
    const byId = new Map(cards.map((c) => [c.id, c]));
    const stats = { edges: edges.length, unrouted: 0, viaPills: 0, detachedPills: 0, failedPills: 0, expansions: 0, cells: 0, grid: 0 };
    const routes = new Array(edges.length).fill(null);
    if (!cards.length || !edges.length) return { routes, stats };

    // ---- grid
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of cards) { minX = Math.min(minX, c.x); minY = Math.min(minY, c.y); maxX = Math.max(maxX, c.x + c.w); maxY = Math.max(maxY, c.y + c.h); }
    let G = o.grid;
    const spanX = maxX - minX + 2 * o.margin, spanY = maxY - minY + 2 * o.margin;
    while ((spanX / G) * (spanY / G) > o.maxCells) G += 2;
    const gx0 = Math.floor((minX - o.margin) / G), gy0 = Math.floor((minY - o.margin) / G);
    const GW = Math.ceil((maxX + o.margin) / G) - gx0 + 1, GH = Math.ceil((maxY + o.margin) / G) - gy0 + 1;
    const NC = GW * GH;
    stats.cells = NC; stats.grid = G;
    const cellX = (i) => (gx0 + i) * G, cellY = (j) => (gy0 + j) * G;
    const colOf = (x) => Math.round(x / G) - gx0, rowOf = (y) => Math.round(y / G) - gy0;
    const blocked = new Uint8Array(NC);
    const near = new Uint8Array(NC);
    const occH = new Uint8Array(NC), occV = new Uint8Array(NC);
    const pillBlock = new Uint8Array(NC);
    const markRect = (arr, r, pad) => {
      const i0 = Math.max(0, Math.floor((r.x - pad) / G) - gx0), i1 = Math.min(GW - 1, Math.ceil((r.x + r.w + pad) / G) - gx0);
      const j0 = Math.max(0, Math.floor((r.y - pad) / G) - gy0), j1 = Math.min(GH - 1, Math.ceil((r.y + r.h + pad) / G) - gy0);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = cellX(i), y = cellY(j);
        if (x > r.x - pad && x < r.x + r.w + pad && y > r.y - pad && y < r.y + r.h + pad) arr[j * GW + i] = 1;
      }
    };
    for (const c of cards) markRect(near, c, o.clearance + 8);
    for (const c of cards) markRect(blocked, c, o.clearance);
    // coarse layer for the corridor pre-pass
    const F = o.coarse;
    const CW = Math.ceil(GW / F), CH = Math.ceil(GH / F);
    const cBlocked = new Float32Array(CW * CH);
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) if (blocked[j * GW + i]) cBlocked[((j / F) | 0) * CW + ((i / F) | 0)] += 1 / (F * F);
    const cOcc = new Uint16Array(CW * CH);
    const corr = new Uint32Array(CW * CH);
    let corrGen = 0;
    yield;

    // ---- sides and pins
    const horizontalFirst = direction === 'LR' || direction === 'RL';
    const sidesFor = (a, b) => {
      const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
      const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
      const need = 2 * o.stub;
      const acx = a.x + a.w / 2, acy = a.y + a.h / 2, bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
      const hOK = gapX >= need, vOK = gapY >= need;
      let horizontal;
      if (hOK && vOK) horizontal = horizontalFirst;
      else if (hOK) horizontal = true;
      else if (vOK) horizontal = false;
      else horizontal = Math.abs(bcx - acx) / (a.w + b.w) >= Math.abs(bcy - acy) / (a.h + b.h);
      if (horizontal) return bcx >= acx ? [E, W] : [W, E];
      return bcy >= acy ? [S, N] : [N, S];
    };
    // Every other pair of sides, nearest pins first: the way out when the preferred sides are blocked.
    const alternativeSides = (a, b, preferred) => {
      const pinAt = (c, side) => ({ x: side === E ? c.x + c.w : side === W ? c.x : c.x + c.w / 2, y: side === S ? c.y + c.h : side === N ? c.y : c.y + c.h / 2 });
      const pairs = [];
      for (let fs = 0; fs < 4; fs++) for (let ts = 0; ts < 4; ts++) {
        if (fs === preferred[0] && ts === preferred[1]) continue;
        const p = pinAt(a, fs), q = pinAt(b, ts);
        const away = (side, from, to) => ((DX[side] * (to.x - from.x) + DY[side] * (to.y - from.y)) < 0 ? 400 : 0);
        pairs.push({ fs, ts, cost: Math.abs(p.x - q.x) + Math.abs(p.y - q.y) + away(fs, p, q) + away(ts, q, p) });
      }
      return pairs.sort((p, q) => p.cost - q.cost || p.fs - q.fs || p.ts - q.ts).map((p) => [p.fs, p.ts]);
    };
    const attach = edges.map((e) => {
      const a = byId.get(e.from), b = byId.get(e.to);
      if (!a || !b) return null;
      if (e.from === e.to) return { fromSide: E, toSide: E };
      const [fs, ts] = sidesFor(a, b);
      return { fromSide: fs, toSide: ts };
    });
    const centerOf = (c) => ({ x: c.x + c.w / 2, y: c.y + c.h / 2 });
    const keyFor = (side, other) => (side === E || side === W ? centerOf(other).y : centerOf(other).x);
    const rangeOf = (c, side) => {
      const out = [];
      if (side === E || side === W) {
        const j0 = Math.ceil((c.y + o.pinMargin) / G), j1 = Math.floor((c.y + c.h - o.pinMargin) / G);
        for (let j = j0; j <= j1; j++) out.push(j - gy0);
        return out.length ? out : [rowOf(c.y + c.h / 2)];
      }
      const i0 = Math.ceil((c.x + o.pinMargin) / G), i1 = Math.floor((c.x + c.w - o.pinMargin) / G);
      for (let i = i0; i <= i1; i++) out.push(i - gx0);
      return out.length ? out : [colOf(c.x + c.w / 2)];
    };
    const sideLists = new Map();
    const listOf = (id, side) => { const k = `${id}:${side}`; if (!sideLists.has(k)) sideLists.set(k, []); return sideLists.get(k); };
    const buildLists = () => {
      sideLists.clear();
      edges.forEach((e, index) => {
        const at = attach[index];
        if (!at) return;
        const a = byId.get(e.from), b = byId.get(e.to);
        if (e.from === e.to) {
          listOf(e.from, E).push({ index, end: 'from', key: a.y + a.h / 2 - 1 });
          listOf(e.to, E).push({ index, end: 'to', key: a.y + a.h / 2 + 1 });
          return;
        }
        listOf(e.from, at.fromSide).push({ index, end: 'from', key: keyFor(at.fromSide, b) });
        listOf(e.to, at.toSide).push({ index, end: 'to', key: keyFor(at.toSide, a) });
      });
    };
    buildLists();
    // A card side holds one pin per grid row. When more lines want it, the ones farthest up and down move to the top and bottom side.
    for (const [k, list] of [...sideLists]) {
      const at = k.lastIndexOf(':');
      const id = k.slice(0, at), side = Number(k.slice(at + 1));
      if (side !== E && side !== W) continue;
      const capacity = rangeOf(byId.get(id), side).length;
      if (list.length <= capacity) continue;
      list.sort((p, q) => p.key - q.key || p.index - q.index);
      let overflow = list.length - capacity;
      let fromTop = true;
      while (overflow-- > 0) {
        const entry = fromTop ? list.shift() : list.pop();
        const edge = attach[entry.index];
        if (entry.end === 'from') edge.fromSide = fromTop ? N : S; else edge.toSide = fromTop ? N : S;
        fromTop = !fromTop;
      }
    }
    buildLists();

    const pinOf = new Map(); // `${index}:${end}` -> { side, pin: {x,y}, stub: {i,j} }
    const usedPins = new Map(); // `${id}:${side}` -> Map(row -> count)
    const makePin = (c, side, pick) => {
      if (side === E) return { side, pin: { x: c.x + c.w, y: cellY(pick) }, stub: { i: Math.ceil((c.x + c.w + o.stub) / G) - gx0, j: pick } };
      if (side === W) return { side, pin: { x: c.x, y: cellY(pick) }, stub: { i: Math.floor((c.x - o.stub) / G) - gx0, j: pick } };
      if (side === S) return { side, pin: { x: cellX(pick), y: c.y + c.h }, stub: { i: pick, j: Math.ceil((c.y + c.h + o.stub) / G) - gy0 } };
      return { side, pin: { x: cellX(pick), y: c.y }, stub: { i: pick, j: Math.floor((c.y - o.stub) / G) - gy0 } };
    };
    const noteUse = (id, side, pick) => {
      const k = `${id}:${side}`;
      if (!usedPins.has(k)) usedPins.set(k, new Map());
      usedPins.get(k).set(pick, (usedPins.get(k).get(pick) ?? 0) + 1);
    };
    for (const [k, list] of sideLists) {
      const at = k.lastIndexOf(':');
      const id = k.slice(0, at), side = Number(k.slice(at + 1));
      const c = byId.get(id);
      list.sort((p, q) => p.key - q.key || p.index - q.index);
      const range = rangeOf(c, side);
      const count = list.length;
      list.forEach((entry, n) => {
        const pick = count <= range.length
          ? range[Math.min(range.length - 1, Math.floor(((n + 0.5) * range.length) / count))]
          : range[Math.floor((n * range.length) / count)];
        pinOf.set(`${entry.index}:${entry.end}`, makePin(c, side, pick));
        noteUse(id, side, pick);
      });
    }
    // A pin for an edge that had to leave its preferred sides: the least used row nearest the middle of the side.
    const allocatePin = (c, side) => {
      const range = rangeOf(c, side);
      const used = usedPins.get(`${c.id}:${side}`) ?? new Map();
      const mid = (range.length - 1) / 2;
      let best = range[0], bestCost = Infinity;
      range.forEach((row, n) => {
        const cost = (used.get(row) ?? 0) * 1000 + Math.abs(n - mid);
        if (cost < bestCost) { bestCost = cost; best = row; }
      });
      noteUse(c.id, side, best);
      return makePin(c, side, best);
    };
    yield;

    // ---- A*
    const stamp = new Uint32Array(NC * 4);
    const gScore = new Float32Array(NC * 4);
    const parent = new Int32Array(NC * 4);
    let gen = 0;
    const heap = new Heap();
    const cStamp = new Uint32Array(CW * CH * 4), cG = new Float32Array(CW * CH * 4), cParent = new Int32Array(CW * CH * 4);
    let cGen = 0;
    const cheap = new Heap();

    // A generator so that a long search hands control back every few thousand steps (the screen stays responsive).
    function* astar(start, goal, win) {
      gen++;
      heap.clear();
      const startState = (start.j * GW + start.i) * 4 + start.dir;
      const goalCell = goal.j * GW + goal.i;
      const goalState = goalCell * 4 + goal.dir;
      stamp[startState] = gen; gScore[startState] = 0; parent[startState] = -1;
      const hOf = (i, j) => {
        const dx = Math.abs(goal.i - i), dy = Math.abs(goal.j - j);
        return dx + dy + (dx !== 0 && dy !== 0 ? o.bend : 0);
      };
      heap.push(hOf(start.i, start.j), startState);
      while (heap.n > 0) {
        const state = heap.pop();
        const g = gScore[state];
        if (state === goalState) {
          const cellsOut = [];
          let s = state;
          while (s !== -1) { cellsOut.push(s); s = parent[s]; }
          cellsOut.reverse();
          return cellsOut;
        }
        if ((++stats.expansions & 0xfff) === 0) yield;
        const cell = state >> 2, dir = state & 3;
        const i = cell % GW, j = (cell / GW) | 0;
        const ni = i + DX[dir], nj = j + DY[dir];
        if (ni >= win.i0 && ni <= win.i1 && nj >= win.j0 && nj <= win.j1 && (!win.corridor || corr[((nj / F) | 0) * CW + ((ni / F) | 0)] === corrGen)) {
          const nc = nj * GW + ni;
          const isGoalCell = nc === goalCell;
          if (!blocked[nc] || isGoalCell) {
            let cost = 1;
            if (!isGoalCell) {
              if (near[nc]) cost += o.near;
              if (pillBlock[nc]) cost += 30;
            }
            const horiz = dir === E || dir === W;
            const same = horiz ? occH[nc] : occV[nc];
            const other = horiz ? occV[nc] : occH[nc];
            if (same) cost += o.overlap * same;
            if (other) cost += o.cross * other;
            if (horiz) { if (nj > 0 && occH[nc - GW]) cost += o.adjacent; if (nj < GH - 1 && occH[nc + GW]) cost += o.adjacent; }
            else { if (ni > 0 && occV[nc - 1]) cost += o.adjacent; if (ni < GW - 1 && occV[nc + 1]) cost += o.adjacent; }
            const ns = nc * 4 + dir;
            const ng = g + cost;
            if (stamp[ns] !== gen || ng < gScore[ns]) {
              stamp[ns] = gen; gScore[ns] = ng; parent[ns] = state;
              heap.push(ng + hOf(ni, nj), ns);
            }
          }
        }
        for (let turn = 1; turn <= 3; turn += 2) {
          const nd = (dir + turn) & 3;
          const ns = cell * 4 + nd;
          const ng = g + o.bend;
          if (stamp[ns] !== gen || ng < gScore[ns]) {
            stamp[ns] = gen; gScore[ns] = ng; parent[ns] = state;
            heap.push(ng + hOf(i, j), ns);
          }
        }
      }
      return null;
    }

    // The 32px pre-pass: a rough path of coarse cells, marked as the only cells the fine search may use.
    function coarseCorridor(start, goal) {
      const si = (start.i / F) | 0, sj = (start.j / F) | 0, ti = (goal.i / F) | 0, tj = (goal.j / F) | 0;
      cGen++; cheap.clear();
      const s0 = (sj * CW + si) * 4 + start.dir;
      cStamp[s0] = cGen; cG[s0] = 0; cParent[s0] = -1;
      const hc = (i, j) => { const dx = Math.abs(ti - i), dy = Math.abs(tj - j); return dx + dy + (dx && dy ? o.bend / F : 0); };
      cheap.push(hc(si, sj), s0);
      const goalCell = tj * CW + ti;
      let found = -1;
      while (cheap.n > 0) {
        const st = cheap.pop();
        const g = cG[st];
        const cell = st >> 2, dir = st & 3;
        if (cell === goalCell) { found = st; break; }
        const i = cell % CW, j = (cell / CW) | 0;
        const ni = i + DX[dir], nj = j + DY[dir];
        if (ni >= 0 && nj >= 0 && ni < CW && nj < CH) {
          const nc = nj * CW + ni;
          const bf = cBlocked[nc];
          if (bf < 0.97 || nc === goalCell || nc === sj * CW + si) {
            const ns = nc * 4 + dir, ng = g + 1 + bf * 6 + cOcc[nc] * 0.02;
            if (cStamp[ns] !== cGen || ng < cG[ns]) { cStamp[ns] = cGen; cG[ns] = ng; cParent[ns] = st; cheap.push(ng + hc(ni, nj), ns); }
          }
        }
        for (let turn = 1; turn <= 3; turn += 2) {
          const ns = cell * 4 + ((dir + turn) & 3), ng = g + o.bend / F;
          if (cStamp[ns] !== cGen || ng < cG[ns]) { cStamp[ns] = cGen; cG[ns] = ng; cParent[ns] = st; cheap.push(ng + hc(i, j), ns); }
        }
      }
      if (found < 0) return false;
      corrGen++;
      let st = found;
      while (st !== -1) {
        const cell = st >> 2, i = cell % CW, j = (cell / CW) | 0;
        for (let dj = -o.corridor; dj <= o.corridor; dj++) for (let di = -o.corridor; di <= o.corridor; di++) {
          const a = i + di, b = j + dj;
          if (a >= 0 && b >= 0 && a < CW && b < CH) corr[b * CW + a] = corrGen;
        }
        st = cParent[st];
      }
      return true;
    }

    const full = { i0: 0, i1: GW - 1, j0: 0, j1: GH - 1 };
    const windowFor = (a, b) => ({
      i0: Math.max(0, Math.min(a.i, b.i) - o.window), i1: Math.min(GW - 1, Math.max(a.i, b.i) + o.window),
      j0: Math.max(0, Math.min(a.j, b.j) - o.window), j1: Math.min(GH - 1, Math.max(a.j, b.j) + o.window),
    });
    function* findPath(start, goal) {
      const wins = [];
      if (coarseCorridor(start, goal)) wins.push({ ...full, corridor: true });
      wins.push(windowFor(start, goal), full);
      for (const win of wins) {
        const found = yield* astar(start, goal, win);
        if (found) return found;
      }
      return null;
    }
    const toCells = (states) => states.map((s) => { const c = s >> 2; return { i: c % GW, j: (c / GW) | 0, dir: s & 3 }; });
    const bump = (list, delta) => {
      for (const c of list) {
        const idx = c.j * GW + c.i;
        const arr = (c.dir === E || c.dir === W) ? occH : occV;
        if (delta > 0) { if (arr[idx] < 250) arr[idx]++; } else if (arr[idx] > 0 && arr[idx] < 250) arr[idx]--;
        const ci = ((c.j / F) | 0) * CW + ((c.i / F) | 0);
        if (delta > 0) cOcc[ci]++; else if (cOcc[ci] > 0) cOcc[ci]--;
      }
    };
    const mark = (list) => bump(list, 1);
    const unmark = (list) => bump(list, -1);
    // With the line itself taken off the grid: does it still cross or share a cell with another line?
    const conflicts = (list) => {
      for (const c of list) { const idx = c.j * GW + c.i; if (occH[idx] > 0 || occV[idx] > 0) return true; }
      return false;
    };
    const inGrid = (c) => c.i >= 0 && c.j >= 0 && c.i < GW && c.j < GH;
    const usable = (c) => inGrid(c) && !blocked[c.j * GW + c.i];
    const endpoints = (index) => {
      const fp = pinOf.get(`${index}:from`), tp = pinOf.get(`${index}:to`);
      return { start: { i: fp.stub.i, j: fp.stub.j, dir: fp.side }, goal: { i: tp.stub.i, j: tp.stub.j, dir: opposite(tp.side) } };
    };
    const polyOf = (index, list) => {
      const fp = pinOf.get(`${index}:from`), tp = pinOf.get(`${index}:to`);
      const pts = [fp.pin, { x: cellX(fp.stub.i), y: cellY(fp.stub.j) }];
      for (const c of list) pts.push({ x: cellX(c.i), y: cellY(c.j) });
      pts.push({ x: cellX(tp.stub.i), y: cellY(tp.stub.j) }, tp.pin);
      return simplify(pts);
    };

    const order = edges.map((e, index) => {
      const a = byId.get(e.from), b = byId.get(e.to);
      const len = a && b ? Math.abs(centerOf(a).x - centerOf(b).x) + Math.abs(centerOf(a).y - centerOf(b).y) : 0;
      return { index, len };
    }).sort((p, q) => p.len - q.len || p.index - q.index);

    const paths = new Array(edges.length).fill(null); // path states of every routed edge, for rip-up

    // Phase 1: the lines, shortest first. An edge whose pins are blocked tries the other sides before it gives up.
    for (const { index } of order) {
      if (!attach[index]) continue;
      const e = edges[index];
      const tryRoute = function* () {
        const { start, goal } = endpoints(index);
        if (!usable(start) || !usable(goal)) return null;
        return yield* findPath(start, goal);
      };
      let found = yield* tryRoute();
      if (!found) {
        const a = byId.get(e.from), b = byId.get(e.to);
        const alternatives = e.from === e.to ? [] : alternativeSides(a, b, [attach[index].fromSide, attach[index].toSide]);
        for (const [fs, ts] of alternatives.slice(0, 8)) {
          pinOf.set(`${index}:from`, allocatePin(a, fs));
          pinOf.set(`${index}:to`, allocatePin(b, ts));
          found = yield* tryRoute();
          if (found) break;
        }
      }
      if (found) { paths[index] = toCells(found); mark(paths[index]); }
      yield;
    }

    // Phase 2: rip up and lay again, the longest first: they cross the most, and now every other line is known.
    // The dense maps (the 69-card, 164-line one) gain little from the later passes and the browser runs them 3-5x slower than node, so they get
    // fewer: on that map 0/1/2 passes give 1175/1093/1054 crossings in 0.24/0.43/0.61s (node), the old drawing 1199.
    const passes = o.reroute ?? (edges.length <= 60 ? 4 : edges.length <= 100 ? 3 : 1);
    for (let pass = 0; pass < passes; pass++) {
      for (let n = order.length - 1; n >= 0; n--) {
        const { index } = order[n];
        if (!paths[index]) continue;
        const { start, goal } = endpoints(index);
        unmark(paths[index]);
        // a line that shares no cell with another one is already as good as it gets
        if (!conflicts(paths[index])) { mark(paths[index]); continue; }
        const found = yield* findPath(start, goal);
        if (found) paths[index] = toCells(found);
        mark(paths[index]);
        yield;
      }
    }

    // ---- pills
    const placed = []; // rectangles of the pills already put down
    const cardRects = cards.map((c) => ({ id: c.id, x: c.x, y: c.y, w: c.w, h: c.h }));
    const rectAt = (cx, cy, p) => ({ x: cx - p.w / 2, y: cy - p.h / 2, w: p.w, h: p.h });
    const pillFits = (cx, cy, p, from, to) => {
      const r = rectAt(cx, cy, p);
      for (const c of cardRects) if (overlapRects(r, c, (c.id === from || c.id === to) ? o.pillArrowPad : o.pillPad)) return false;
      for (const q of placed) if (overlapRects(r, q, o.pillGap)) return false;
      return true;
    };
    const linesUnder = (cx, cy, p) => {
      const i0 = Math.max(0, Math.floor((cx - p.w / 2) / G) - gx0), i1 = Math.min(GW - 1, Math.ceil((cx + p.w / 2) / G) - gx0);
      const j0 = Math.max(0, Math.floor((cy - p.h / 2) / G) - gy0), j1 = Math.min(GH - 1, Math.ceil((cy + p.h / 2) / G) - gy0);
      let hits = 0;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (occH[j * GW + i] || occV[j * GW + i]) hits++;
      return hits;
    };
    const spotOnRoute = (points, p, from, to) => {
      let total = 0;
      for (let k = 0; k + 1 < points.length; k++) total += Math.abs(points[k + 1].x - points[k].x) + Math.abs(points[k + 1].y - points[k].y);
      let best = null, walked = 0;
      for (let k = 0; k + 1 < points.length; k++) {
        const a = points[k], b = points[k + 1];
        const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
        const horiz = a.y === b.y;
        for (let d = 0; d <= len; d += 4) {
          const cx = horiz ? a.x + Math.sign(b.x - a.x) * d : a.x;
          const cy = horiz ? a.y : a.y + Math.sign(b.y - a.y) * d;
          if (!pillFits(cx, cy, p, from, to)) continue;
          let score = Math.abs((walked + d) / Math.max(1, total) - 0.5) * 120 + (horiz ? 0 : 12) + linesUnder(cx, cy, p) * o.pillOnLine;
          for (let m = 1; m + 1 < points.length; m++) {
            if (Math.abs(points[m].x - cx) < p.w / 2 + 4 && Math.abs(points[m].y - cy) < p.h / 2 + 4) { score += 10; break; }
          }
          if (!best || score < best.score) best = { score, x: cx, y: cy };
        }
        walked += len;
      }
      return best;
    };
    const slotCandidates = function* (start, goal, p, from, to, dirX, extra) {
      const x0 = Math.min(start.i, goal.i) - extra, x1 = Math.max(start.i, goal.i) + extra;
      const y0 = Math.min(start.j, goal.j) - extra, y1 = Math.max(start.j, goal.j) + extra;
      const half = Math.ceil((p.w / 2 + 12) / G);
      const out = [];
      for (let j = Math.max(0, y0); j <= Math.min(GH - 1, y1); j++) {
        if ((j & 7) === 0) yield;
        for (let i = Math.max(half, x0); i <= Math.min(GW - 1 - half, x1); i += 2) {
          const cx = cellX(i), cy = cellY(j);
          if (!pillFits(cx, cy, p, from, to)) continue;
          let free = true;
          for (let d = -half; d <= half; d++) if (blocked[j * GW + i + d]) { free = false; break; }
          if (!free) continue;
          const A = { i: i - dirX * half, j }, B = { i: i + dirX * half, j };
          const detour = Math.abs(A.i - start.i) + Math.abs(A.j - start.j) + Math.abs(B.i - goal.i) + Math.abs(B.j - goal.j);
          let run = 0;
          for (let d = -half; d <= half; d++) run += occH[j * GW + i + d] * 5 + occV[j * GW + i + d] * 2;
          out.push({ i, j, A, B, cost: detour + run + linesUnder(cx, cy, p) * 2 });
        }
      }
      return out.sort((p1, p2) => p1.cost - p2.cost || p1.j - p2.j || p1.i - p2.i);
    };
    // A free rectangle near `at` (rings of 8px steps), for a pill that has no room on its line.
    const spotNear = (at, p, from, to) => {
      for (let ring = 0; ring <= 40; ring++) {
        let best = null;
        for (let dy = -ring; dy <= ring; dy++) for (let dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          const cx = at.x + dx * 8, cy = at.y + dy * 8;
          if (!pillFits(cx, cy, p, from, to)) continue;
          const cost = linesUnder(cx, cy, p);
          if (!best || cost < best.cost) best = { x: cx, y: cy, cost };
        }
        if (best) return best;
      }
      return null;
    };

    const pending = [];
    for (const { index } of order) {
      const e = edges[index];
      if (!attach[index]) continue;
      const pill = pills[index] ?? null;
      let points, label = null;
      if (paths[index]) {
        points = polyOf(index, paths[index]);
        if (pill) {
          const spot = spotOnRoute(points, pill, e.from, e.to);
          if (spot) label = { x: spot.x, y: spot.y, w: pill.w, h: pill.h };
          else pending.push(index);
        }
      } else {
        stats.unrouted++;
        points = [pinOf.get(`${index}:from`).pin, pinOf.get(`${index}:to`).pin];
        if (pill) pending.push(index);
      }
      routes[index] = { points, label, ok: Boolean(paths[index]) };
      if (label) { placed.push(rectAt(label.x, label.y, label)); markRect(pillBlock, placed[placed.length - 1], 2); }
      yield;
    }

    // Bend the line through a free pill slot, for the edges whose line had no spot.
    for (const index of pending) {
      const e = edges[index];
      const pill = pills[index];
      const route = routes[index];
      const ra = byId.get(e.from), rb = byId.get(e.to);
      let done = false;
      if (paths[index]) {
        const { start, goal } = endpoints(index);
        const dirX = centerOf(rb).x >= centerOf(ra).x ? 1 : -1;
        const heading = dirX === 1 ? E : W;
        unmark(paths[index]);
        for (const extra of [14, 40]) {
          const candidates = yield* slotCandidates(start, goal, pill, e.from, e.to, dirX, extra);
          let tried = 0;
          for (const cand of candidates) {
            if (tried++ >= o.viaTries) break;
            const legA = yield* findPath(start, { i: cand.A.i, j: cand.A.j, dir: heading });
            if (!legA) continue;
            const cellsA = toCells(legA);
            mark(cellsA);
            const legB = yield* findPath({ i: cand.B.i, j: cand.B.j, dir: heading }, goal);
            if (!legB) { unmark(cellsA); continue; }
            const cellsB = toCells(legB);
            mark(cellsB);
            paths[index] = [...cellsA, ...cellsB];
            route.points = polyOf(index, paths[index]);
            route.label = { x: cellX(cand.i), y: cellY(cand.j), w: pill.w, h: pill.h };
            placed.push(rectAt(route.label.x, route.label.y, pill));
            markRect(pillBlock, placed[placed.length - 1], 2);
            stats.viaPills++;
            done = true;
            break;
          }
          if (done) break;
          yield;
        }
        if (!done) mark(paths[index]);
      }
      if (!done) {
        const pts = route.points;
        const m = Math.floor((pts.length - 1) / 2);
        const a = pts[m], b = pts[m + 1] ?? a;
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const near2 = spotNear(mid, pill, e.from, e.to);
        if (near2) { route.label = { x: near2.x, y: near2.y, w: pill.w, h: pill.h, detached: true }; stats.detachedPills++; }
        else { route.label = { x: mid.x, y: mid.y, w: pill.w, h: pill.h, detached: true, failed: true }; stats.failedPills++; }
        placed.push(rectAt(route.label.x, route.label.y, pill));
      }
      yield;
    }
    return { routes, stats };
  }
}
