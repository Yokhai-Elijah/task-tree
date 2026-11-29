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

/**
 * A tidy layered layout: final milestones on top, each prerequisite below what
 * it unlocks, rows ordered to reduce crossing lines. Tasks with no connections
 * go in a row at the bottom. Returns [{ id, x, y }] for every task.
 */
export function tidyLayout(tasks, dependencies) {
  if (!tasks.length) return [];
  const ids = new Set(tasks.map((t) => t.id));
  const deps = dependencies.filter((d) => ids.has(d.prerequisite_id) && ids.has(d.dependent_id));
  const dependentsOf = new Map(tasks.map((t) => [t.id, []]));
  const prereqsOf = new Map(tasks.map((t) => [t.id, []]));
  for (const d of deps) {
    dependentsOf.get(d.prerequisite_id).push(d.dependent_id);
    prereqsOf.get(d.dependent_id).push(d.prerequisite_id);
  }
  const connected = (id) => dependentsOf.get(id).length + prereqsOf.get(id).length > 0;

  // Row = longest path up to a task with no dependents (row 0 is the top).
  const row = new Map();
  const rowOf = (id, stack = new Set()) => {
    if (row.has(id)) return row.get(id);
    if (stack.has(id)) return 0; // shouldn't happen: cycles are refused
    stack.add(id);
    const ups = dependentsOf.get(id);
    const r = ups.length ? 1 + Math.max(...ups.map((u) => rowOf(u, stack))) : 0;
    stack.delete(id);
    row.set(id, r);
    return r;
  };
  const linked = tasks.filter((t) => connected(t.id));
  const loose = tasks.filter((t) => !connected(t.id));
  linked.forEach((t) => rowOf(t.id));

  const rows = [];
  for (const t of linked) (rows[row.get(t.id)] ??= []).push(t.id);
  for (let i = 0; i < rows.length; i++) rows[i] ??= [];

  // Order rows by the average position of their neighbours, a few passes each way.
  const order = new Map();
  rows.forEach((r) => r.sort((a, b) => a - b).forEach((id, i) => order.set(id, i)));
  const bary = (id, neighbours) => {
    const ns = neighbours.get(id).filter((n) => order.has(n));
    return ns.length ? ns.reduce((s, n) => s + order.get(n), 0) / ns.length : order.get(id);
  };
  for (let pass = 0; pass < 4; pass++) {
    const down = pass % 2 === 0;
    const sequence = down ? rows.slice(1) : rows.slice(0, -1).reverse();
    for (const r of sequence) {
      const ref = down ? dependentsOf : prereqsOf;
      r.sort((a, b) => bary(a, ref) - bary(b, ref) || a - b);
      r.forEach((id, i) => order.set(id, i));
    }
  }

  const colW = NODE_W + 50;
  const out = [];
  const place = (ids, y) => {
    const width = (ids.length - 1) * colW;
    ids.forEach((id, i) => out.push({ id, x: Math.round(i * colW - width / 2), y }));
  };
  rows.forEach((r, i) => place(r, i * ROW_GAP));
  if (loose.length) place(loose.map((t) => t.id).sort((a, b) => a - b), rows.length * ROW_GAP + (rows.length ? 40 : 0));

  // Shift so everything starts near the top-left.
  const minX = Math.min(...out.map((p) => p.x));
  return out.map((p) => ({ ...p, x: p.x - minX + 40, y: p.y + 40 }));
}
