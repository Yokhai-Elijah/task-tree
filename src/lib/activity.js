// Turns activity rows into readable sentences.

import { formatDate } from './dates.js';

const ROLE = { member: 'a member', lead: 'a lead', admin: 'an admin', owner: 'the owner' };

/**
 * Returns { actor, text, task, extra } where `actor` is the person's name,
 * `text` the action ("completed", "assigned Bo to"), `task` the task title
 * (or null) and `extra` an optional detail line.
 */
export function describeActivity(a, profilesById, meId, titleOf) {
  const name = (id) => (id === meId ? 'you' : profilesById.get(id)?.name ?? 'a former member');
  const actor = a.actor_id ? (a.actor_id === meId ? 'You' : profilesById.get(a.actor_id)?.name ?? 'A former member') : 'Someone';
  const self = a.subject_id && a.subject_id === a.actor_id;
  const d = a.detail ?? {};
  const task = a.task_title ?? null;

  switch (a.verb) {
    case 'created':
      return { actor, text: 'created', task };
    case 'completed':
      return { actor, text: d.undo ? 'undid reopening' : 'completed', task };
    case 'reopened':
      if (d.undo) return { actor, text: 'undid completing', task };
      return {
        actor,
        text: 'reopened',
        task,
        extra: d.because_of ? `Because "${titleOf?.(Number(d.because_of)) ?? 'a prerequisite'}" was reopened` : null,
      };
    case 'binned':
      return { actor, text: 'moved to the bin', task };
    case 'flagged':
      return { actor, text: 'flagged as a key task:', task };
    case 'unflagged':
      return { actor, text: 'removed the key flag from', task };
    case 'restored':
      return { actor, text: 'restored', task };
    case 'deleted':
      return { actor, text: 'permanently deleted', task };
    case 'renamed':
      return { actor, text: 'renamed', task, extra: d.from ? `Was "${d.from}"` : null };
    case 'dates_changed': {
      const parts = [];
      if (d.start_date) parts.push(`starts ${formatDate(d.start_date)}`);
      if (d.due_date) parts.push(`due ${formatDate(d.due_date)}`);
      return { actor, text: parts.length ? 'set dates on' : 'cleared the dates on', task, extra: parts.join(', ') || null };
    }
    case 'assigned':
      return self ? { actor, text: 'took', task } : { actor, text: `assigned ${name(a.subject_id)} to`, task };
    case 'unassigned':
      return self ? { actor, text: 'dropped', task } : { actor, text: `took ${name(a.subject_id)} off`, task };
    case 'commented': {
      const files = Number(d.attachments || 0);
      const fileText = files ? `${files} attachment${files === 1 ? '' : 's'}` : '';
      return { actor, text: 'commented on', task, extra: [d.excerpt, fileText].filter(Boolean).join(' · ') || null };
    }
    case 'linked':
      return { actor, text: 'added a link to', task, extra: d.label || null };
    case 'joined':
      return { actor: profilesById.get(a.subject_id)?.name ?? 'Someone', text: 'joined the team', task: null };
    case 'role_changed':
      return { actor, text: `made ${name(a.subject_id)} ${ROLE[d.to] ?? d.to}`, task: null };
    default:
      return { actor, text: a.verb, task };
  }
}

/** Day heading for grouping: "Today", "Yesterday", "Mon, Nov 24". */
export function dayLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
