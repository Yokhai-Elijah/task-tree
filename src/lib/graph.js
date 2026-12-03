// Pure helpers for the dependency graph. No Supabase or React in here,
// so they're easy to test on their own.

export const NODE_W = 210;
export const NODE_H = 96;
export const ROW_GAP = 160; // vertical distance between a task and its prerequisite

export const TYPE_LABEL = {
  task: 'Task',
  uncertainty: 'Uncertainty',
  milestone: 'Milestone',
  safety: 'Safety gate',
};

export const STATUS_LABEL = { done: 'Done', ready: 'Ready', blocked: 'Blocked' };

/**
 * For every task: its status and its direct prerequisites / dependents.
 *   done    - marked complete
 *   ready   - not done, and every prerequisite is done (or it has none)
 *   blocked - not done, and at least one prerequisite isn't
 */
export function analyse(tasks, dependencies) {
  const info = new Map(tasks.map((t) => [t.id, { prerequisites: [], dependents: [], status: 'ready' }]));
  for (const d of dependencies) {
    info.get(d.dependent_id)?.prerequisites.push(d.prerequisite_id);
    info.get(d.prerequisite_id)?.dependents.push(d.dependent_id);
  }
  const done = new Set(tasks.filter((t) => t.completed_at).map((t) => t.id));
  for (const t of tasks) {
    const i = info.get(t.id);
    if (done.has(t.id)) i.status = 'done';
    else if (i.prerequisites.every((p) => done.has(p))) i.status = 'ready';
    else i.status = 'blocked';
  }
  return info;
}

/** Every task that `id` depends on, directly or indirectly (including itself). */
export function upstreamOf(id, dependencies) {
  const seen = new Set();
  const queue = [id];
  while (queue.length) {
    const v = queue.shift();
    if (seen.has(v)) continue;
    seen.add(v);
    for (const d of dependencies) if (d.dependent_id === v) queue.push(d.prerequisite_id);
  }
  return seen;
}

/** Quick client-side check so the user gets instant feedback. The database checks again. */
export function wouldCreateCycle(dependencies, prerequisiteId, dependentId) {
  if (prerequisiteId === dependentId) return true;
  return upstreamOf(prerequisiteId, dependencies).has(dependentId);
}

function overlaps(tasks, x, y, skip) {
  return tasks.some(
    (t) => !skip.has(t.id) && Math.abs(t.x - x) < NODE_W + 30 && Math.abs(t.y - y) < NODE_H + 30,
  );
}

/** The nearest free spot to (x, y), preferring to slide sideways so rows stay rows. */
export function placeNear(tasks, x, y, skip = new Set()) {
  if (!overlaps(tasks, x, y, skip)) return { x, y };
  const step = NODE_W + 40;
  for (let i = 1; i <= 10; i++) {
    for (const dx of [i * step, -i * step]) {
      if (!overlaps(tasks, x + dx, y, skip)) return { x: x + dx, y };
    }
  }
  return { x, y: y + ROW_GAP };
}

/**
 * Where a new task should go, plus any existing tasks that need to move to make
 * room. Prerequisites sit below the tasks they unlock.
 *
 * context.mode: 'independent' | 'prerequisite' | 'dependent' | 'insert'
 * Returns { position: {x, y}, moves: [{ id, x, y }] }
 */
export function layoutForNewTask(context, tasks, dependencies) {
  const byId = new Map(tasks.map((t) => [t.id, t]));

  if (context.mode === 'prerequisite') {
    const t = byId.get(context.targetId);
    return { position: placeNear(tasks, t.x, t.y + ROW_GAP), moves: [] };
  }

  if (context.mode === 'dependent') {
    const t = byId.get(context.targetId);
    return { position: placeNear(tasks, t.x, t.y - ROW_GAP), moves: [] };
  }

  if (context.mode === 'insert') {
    const below = byId.get(context.prerequisiteId);
    const above = byId.get(context.dependentId);
    // Make room for two rows: push the prerequisite and everything under it down.
    const needed = 2 * ROW_GAP - (below.y - above.y);
    let moves = [];
    let working = tasks;
    if (needed > 0) {
      const chain = upstreamOf(below.id, dependencies);
      moves = tasks.filter((t) => chain.has(t.id)).map((t) => ({ id: t.id, x: t.x, y: t.y + needed }));
      const moved = new Map(moves.map((m) => [m.id, m]));
      working = tasks.map((t) => (moved.has(t.id) ? { ...t, ...moved.get(t.id) } : t));
    }
    const newBelow = working.find((t) => t.id === below.id);
    const x = Math.round((newBelow.x + above.x) / 2);
    const y = Math.round((newBelow.y + above.y) / 2);
    return { position: placeNear(working, x, y), moves };
  }

  const { x, y } = context.position ?? { x: 0, y: 0 };
  return { position: placeNear(tasks, Math.round(x), Math.round(y)), moves: [] };
}

export function initials(name = '') {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

/**
 * Completed tasks that would be reopened along with `id`: the database reopens
 * completed dependents, then their completed dependents, and so on.
 */
export function completedDownstream(id, dependencies, tasksById) {
  const out = [];
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length) {
    const v = queue.shift();
    for (const d of dependencies) {
      if (d.prerequisite_id !== v || seen.has(d.dependent_id)) continue;
      const t = tasksById.get(d.dependent_id);
      if (!t?.completed_at) continue;
      seen.add(d.dependent_id);
      out.push(d.dependent_id);
      queue.push(d.dependent_id);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tidy layout
// ---------------------------------------------------------------------------
// A layered ("Sugiyama") layout:
//  1. Split the tree into separate groups of connected tasks.
//  2. Rows: each task sits one row below the lowest task it unlocks, so final
//     milestones are at the top and prerequisites hang underneath.
//  3. Lines that skip rows get invisible waypoints, so nothing is drawn
//     through a task and the ordering accounts for them.
//  4. Order each row to minimise crossing lines (repeated sweeps + swaps).
//  5. Position each row so tasks line up under what they unlock, with even
//     spacing (least-squares placement that keeps the order).
//  6. Groups sit side by side; unconnected tasks go in a grid underneath.

const GAP = 50; // between task cards
const WAYPOINT_W = 24; // space reserved for a line passing through a row
const WAYPOINT_GAP = 26;
const GROUP_GAP = 140;

export function tidyLayout(tasks, dependencies) {
  if (!tasks.length) return [];
  const ids = tasks.map((t) => t.id).sort((a, b) => a - b);
  const idSet = new Set(ids);
  const deps = dependencies.filter((d) => idSet.has(d.prerequisite_id) && idSet.has(d.dependent_id));
  const ups = new Map(ids.map((id) => [id, []]));
  for (const d of deps) ups.get(d.prerequisite_id).push(d.dependent_id);

  // 1. Connected groups (union-find).
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  for (const d of deps) {
    const a = find(d.prerequisite_id);
    const b = find(d.dependent_id);
    if (a !== b) parent.set(a, b);
  }
  const groups = new Map();
  for (const id of ids) {
    const r = find(id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(id);
  }
  const connected = [...groups.values()].filter((g) => g.length > 1).sort((a, b) => b.length - a.length || a[0] - b[0]);
  const loose = [...groups.values()].filter((g) => g.length === 1).map((g) => g[0]);

  const out = [];
  let offsetX = 0;
  let tallest = 0;
  for (const group of connected) {
    const { positions, width, rows } = layoutGroup(group, ups);
    for (const p of positions) out.push({ id: p.id, x: offsetX + p.x, y: p.y });
    offsetX += width + GROUP_GAP;
    tallest = Math.max(tallest, rows);
  }

  if (loose.length) {
    const perRow = Math.max(4, Math.min(8, Math.round(Math.sqrt(loose.length * 2.5))));
    const top = connected.length ? tallest * ROW_GAP + 60 : 0;
    loose.forEach((id, i) =>
      out.push({ id, x: (i % perRow) * (NODE_W + GAP), y: top + Math.floor(i / perRow) * ROW_GAP }),
    );
  }

  const minX = Math.min(...out.map((p) => p.x));
  const minY = Math.min(...out.map((p) => p.y));
  return out.map((p) => ({ id: p.id, x: Math.round(p.x - minX + 40), y: Math.round(p.y - minY + 40) }));
}

function layoutGroup(group, ups) {
  const inGroup = new Set(group);
  const upOf = (id) => ups.get(id).filter((u) => inGroup.has(u));

  // 2. Rows: longest path up to a task with no dependents (row 0 = top).
  const rank = new Map();
  const rankOf = (id) => {
    if (rank.has(id)) return rank.get(id);
    rank.set(id, 0);
    const u = upOf(id);
    const r = u.length ? 1 + Math.max(...u.map(rankOf)) : 0;
    rank.set(id, r);
    return r;
  };
  group.forEach(rankOf);

  // 3. Layered graph with waypoints for long lines.
  const nodes = new Map();
  const above = new Map(); // key -> neighbours in the row above
  const below = new Map(); // key -> neighbours in the row below
  const link = (upper, lower) => {
    (above.get(lower) ?? above.set(lower, []).get(lower)).push(upper);
    (below.get(upper) ?? below.set(upper, []).get(upper)).push(lower);
  };
  for (const id of group) nodes.set(`t${id}`, { rank: rank.get(id), w: NODE_W, real: true, id });
  let n = 0;
  for (const id of group) {
    for (const dep of upOf(id)) {
      let lower = `t${id}`;
      for (let r = rank.get(id) - 1; r > rank.get(dep); r--) {
        const k = `w${n++}`;
        nodes.set(k, { rank: r, w: WAYPOINT_W, real: false });
        link(k, lower);
        lower = k;
      }
      link(`t${dep}`, lower);
    }
  }
  const R = Math.max(...[...nodes.values()].map((v) => v.rank)) + 1;

  // Initial order: depth-first from the top row, so related tasks start together.
  let rows = Array.from({ length: R }, () => []);
  const seen = new Set();
  const dfs = (k) => {
    if (seen.has(k)) return;
    seen.add(k);
    rows[nodes.get(k).rank].push(k);
    for (const c of below.get(k) ?? []) dfs(c);
  };
  [...nodes.keys()].filter((k) => nodes.get(k).rank === 0).forEach(dfs);
  [...nodes.keys()].forEach(dfs);

  // 4. Crossing reduction.
  const pos = new Map();
  const index = () => rows.forEach((row) => row.forEach((k, i) => pos.set(k, i)));
  index();
  const crossings = () => {
    let c = 0;
    for (let r = 1; r < R; r++) {
      const edges = [];
      for (const k of rows[r]) for (const u of above.get(k) ?? []) edges.push([pos.get(u), pos.get(k)]);
      for (let i = 0; i < edges.length; i++) {
        for (let j = i + 1; j < edges.length; j++) {
          if ((edges[i][0] - edges[j][0]) * (edges[i][1] - edges[j][1]) < 0) c++;
        }
      }
    }
    return c;
  };
  const sortRow = (row, adj) => {
    const key = new Map(
      row.map((k) => {
        const ns = adj.get(k) ?? [];
        if (!ns.length) return [k, pos.get(k)];
        const ps = ns.map((x) => pos.get(x)).sort((a, b) => a - b);
        const mid = Math.floor(ps.length / 2);
        const median = ps.length % 2 ? ps[mid] : (ps[mid - 1] + ps[mid]) / 2;
        const mean = ps.reduce((a, b) => a + b, 0) / ps.length;
        return [k, (median + mean) / 2];
      }),
    );
    row.sort((a, b) => key.get(a) - key.get(b) || pos.get(a) - pos.get(b));
    row.forEach((k, i) => pos.set(k, i));
  };
  let best = rows.map((r) => [...r]);
  let bestC = crossings();
  for (let it = 0; it < 24 && bestC > 0; it++) {
    if (it % 2 === 0) for (let r = 1; r < R; r++) sortRow(rows[r], above);
    else for (let r = R - 2; r >= 0; r--) sortRow(rows[r], below);
    const c = crossings();
    if (c < bestC) {
      bestC = c;
      best = rows.map((r) => [...r]);
    }
  }
  rows = best;
  index();
  // Swap neighbours while it helps.
  for (let pass = 0; pass < 4 && bestC > 0; pass++) {
    let improved = false;
    for (const row of rows) {
      for (let i = 0; i + 1 < row.length; i++) {
        [row[i], row[i + 1]] = [row[i + 1], row[i]];
        index();
        const c = crossings();
        if (c < bestC) {
          bestC = c;
          improved = true;
        } else {
          [row[i], row[i + 1]] = [row[i + 1], row[i]];
          index();
        }
      }
    }
    if (!improved) break;
  }

  // 5. Horizontal positions.
  const sep = (a, b) => {
    const A = nodes.get(a);
    const B = nodes.get(b);
    return (A.w + B.w) / 2 + (A.real && B.real ? GAP : WAYPOINT_GAP);
  };
  const x = new Map();
  rows.forEach((row) => {
    let cx = 0;
    row.forEach((k, i) => {
      if (i) cx += sep(row[i - 1], k);
      x.set(k, cx);
    });
    const shift = cx / 2;
    row.forEach((k) => x.set(k, x.get(k) - shift));
  });

  // Closest positions to `desired` that keep the order and spacing
  // (isotonic regression via pool-adjacent-violators).
  const place = (row, desired, weight) => {
    const offsets = [0];
    for (let i = 1; i < row.length; i++) offsets.push(offsets[i - 1] + sep(row[i - 1], row[i]));
    const blocks = [];
    for (let i = 0; i < row.length; i++) {
      let b = { start: i, end: i, sum: (desired[i] - offsets[i]) * weight[i], w: weight[i] };
      b.v = b.sum / b.w;
      while (blocks.length && blocks.at(-1).v > b.v) {
        const p = blocks.pop();
        b = { start: p.start, end: b.end, sum: p.sum + b.sum, w: p.w + b.w };
        b.v = b.sum / b.w;
      }
      blocks.push(b);
    }
    for (const b of blocks) for (let i = b.start; i <= b.end; i++) x.set(row[i], b.v + offsets[i]);
  };
  const avg = (ks) => ks.reduce((s, k) => s + x.get(k), 0) / ks.length;
  for (let it = 0; it < 16; it++) {
    const down = it % 2 === 0;
    const both = it >= 10;
    const order = down ? [...rows.keys()] : [...rows.keys()].reverse();
    for (const r of order) {
      const row = rows[r];
      const desired = row.map((k) => {
        const ns = both ? [...(above.get(k) ?? []), ...(below.get(k) ?? [])] : (down ? above : below).get(k) ?? [];
        return ns.length ? avg(ns) : x.get(k);
      });
      // Waypoints bend more easily than real tasks, so lines straighten.
      const weight = row.map((k) => (nodes.get(k).real ? 1 : 0.6));
      place(row, desired, weight);
    }
  }

  // Final pass, top to bottom: centre each task under what it unlocks, giving
  // straight lines for simple chains and symmetric fans for branches. Waypoints
  // follow their line exactly.
  for (let r = 1; r < R; r++) {
    const row = rows[r];
    const desired = row.map((k) => {
      const ns = above.get(k) ?? [];
      return ns.length ? avg(ns) : x.get(k);
    });
    place(row, desired, row.map((k) => (nodes.get(k).real ? 1 : 3)));
  }
  // …then pull single-child parents straight over their child where there's room.
  for (let r = R - 2; r >= 0; r--) {
    const row = rows[r];
    const desired = row.map((k) => {
      const kids = below.get(k) ?? [];
      const ups = above.get(kids[0]) ?? [];
      return kids.length === 1 && ups.length === 1 ? x.get(kids[0]) : x.get(k);
    });
    place(row, desired, row.map((k) => ((below.get(k) ?? []).length === 1 ? 2 : 1)));
  }

  // 6. Real tasks only; x is the card's left edge.
  const real = [...nodes.entries()].filter(([, v]) => v.real);
  const minC = Math.min(...real.map(([k]) => x.get(k)));
  const maxC = Math.max(...real.map(([k]) => x.get(k)));
  return {
    positions: real.map(([k, v]) => ({ id: v.id, x: x.get(k) - minC, y: v.rank * ROW_GAP })),
    width: maxC - minC + NODE_W,
    rows: R,
  };
}

/** Count of crossing lines in a laid-out tree (used by tests). */
export function countCrossings(positions, dependencies) {
  const at = new Map(positions.map((p) => [p.id, p]));
  const segs = dependencies
    .filter((d) => at.has(d.prerequisite_id) && at.has(d.dependent_id))
    .map((d) => {
      const a = at.get(d.prerequisite_id);
      const b = at.get(d.dependent_id);
      return [a.x + NODE_W / 2, a.y, b.x + NODE_W / 2, b.y + NODE_H, d];
    });
  const cross = (p, q) => {
    const [x1, y1, x2, y2] = p;
    const [x3, y3, x4, y4] = q;
    const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
    if (Math.abs(den) < 1e-9) return false;
    const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
    const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / den;
    return t > 0.001 && t < 0.999 && u > 0.001 && u < 0.999;
  };
  let c = 0;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i][4];
      const b = segs[j][4];
      const shared = [a.prerequisite_id, a.dependent_id].some((v) => v === b.prerequisite_id || v === b.dependent_id);
      if (!shared && cross(segs[i], segs[j])) c++;
    }
  }
  return c;
}
