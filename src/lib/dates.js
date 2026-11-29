// Task dates are stored as plain calendar dates ("2026-12-05"), with no time
// zone. These helpers keep them that way so a due date never shifts by a day.

const DAY = 86_400_000;

/** "2026-12-05" -> Date at local midnight, or null. */
export function parseDate(s) {
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Date -> "2026-12-05". */
export function toISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayDate() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
}

/** Whole calendar days from a to b (b - a), safe across daylight-saving changes. */
export function daysBetween(a, b) {
  const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((ub - ua) / DAY);
}

export function formatDate(s, { weekday = false, year = false } = {}) {
  const d = typeof s === 'string' ? parseDate(s) : s;
  if (!d) return '';
  return d.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(weekday ? { weekday: 'short' } : {}),
    ...(year || d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  });
}

/**
 * How a task's due date should read and look.
 * tone: 'overdue' | 'today' | 'soon' (≤3 days) | 'later' | 'done' | null (no date)
 */
export function dueInfo(task) {
  if (!task.due_date) return { tone: null, label: '', short: '' };
  const due = parseDate(task.due_date);
  const short = formatDate(due);
  if (task.completed_at) return { tone: 'done', label: `Due ${short}`, short };
  const days = daysBetween(todayDate(), due);
  if (days < 0) {
    const n = -days;
    return { tone: 'overdue', label: `Overdue by ${n} day${n === 1 ? '' : 's'}`, short: `${short} · late` };
  }
  if (days === 0) return { tone: 'today', label: 'Due today', short: 'Today' };
  if (days === 1) return { tone: 'soon', label: 'Due tomorrow', short: 'Tomorrow' };
  if (days <= 3) return { tone: 'soon', label: `Due in ${days} days`, short };
  return { tone: 'later', label: `Due ${short}`, short };
}

/** "3h ago", "2 days ago", "just now". */
export function timeAgo(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d} day${d === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
