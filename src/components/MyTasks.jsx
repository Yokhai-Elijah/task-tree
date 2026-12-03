import { STATUS_LABEL, TYPE_LABEL } from '../lib/graph.js';
import { assign, unassign } from '../lib/actions.js';
import { dueInfo } from '../lib/dates.js';
import Icon from './Icons.jsx';

// Soonest due first; tasks without a due date last.
const byDue = (a, b) => (a.due_date ?? '9999') .localeCompare(b.due_date ?? '9999') || a.id - b.id;

export default function MyTasks({ data, analysis, me, onOpen, run }) {
  const tasksById = new Map(data.tasks.map((t) => [t.id, t]));
  const mineIds = new Set(data.task_assignees.filter((a) => a.user_id === me.id).map((a) => a.task_id));
  const assigned = new Set(data.task_assignees.map((a) => a.task_id));
  const mine = [...mineIds].map((id) => tasksById.get(id)).filter(Boolean);

  const group = (status) => mine.filter((t) => analysis.get(t.id)?.status === status).sort(byDue);
  const overdue = mine.filter((t) => dueInfo(t).tone === 'overdue');
  const openForPickup = data.tasks
    .filter((t) => !assigned.has(t.id) && analysis.get(t.id)?.status === 'ready')
    .sort(byDue);

  const take = (t) =>
    run(() => assign(t.id, me.id), "You're on it.", {
      undoLabel: `take "${t.title}"`,
      undo: () => unassign(t.id, me.id),
    });

  return (
    <div className="page">
      <div className="page-inner">
        <h1>My tasks</h1>
        <p className="muted">
          Tasks assigned to you, soonest due first. "Ready" means everything they wait on is done.
          {overdue.length > 0 && (
            <strong className="overdue-note">
              {' '}
              {overdue.length} overdue.
            </strong>
          )}
        </p>

        <Group title="Ready to work on" tasks={group('ready')} analysis={analysis} tasksById={tasksById} onOpen={onOpen}
          empty="Nothing ready right now." />
        <Group title="Blocked" tasks={group('blocked')} analysis={analysis} tasksById={tasksById} onOpen={onOpen}
          empty="Nothing blocked." showBlockers />
        <Group title="Done" tasks={group('done')} analysis={analysis} tasksById={tasksById} onOpen={onOpen}
          empty="Nothing completed yet." />

        <h2 className="group-title">Unassigned and ready</h2>
        <p className="muted small">Nobody has these yet. Pick one up.</p>
        {openForPickup.length === 0 && <p className="empty-note">None.</p>}
        <ul className="card-list">
          {openForPickup.map((t) => (
            <li key={t.id} className="task-card">
              <TaskCardMain task={t} onOpen={onOpen} />
              <button className="small-button" onClick={() => take(t)}>
                Take it
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function TaskCardMain({ task, onOpen, children }) {
  const due = dueInfo(task);
  return (
    <button className="task-card-main" onClick={() => onOpen(task.id)}>
      <span className="eyebrow">
        #{task.id} · {TYPE_LABEL[task.type]}
        {task.workstream && ` · ${task.workstream}`}
      </span>
      <span className="task-card-title">
        {task.flagged && (
          <span className="key-badge inline" title="Key task">
            <Icon name="flag" size={11} /> Key
          </span>
        )}
        {task.title}
      </span>
      {due.tone && due.tone !== 'done' && <span className={`due-chip ${due.tone}`}>{due.label}</span>}
      {children}
    </button>
  );
}

function Group({ title, tasks, analysis, tasksById, onOpen, empty, showBlockers }) {
  return (
    <>
      <h2 className="group-title">
        {title} <span className="muted">({tasks.length})</span>
      </h2>
      {tasks.length === 0 && <p className="empty-note">{empty}</p>}
      <ul className="card-list">
        {tasks.map((t) => {
          const info = analysis.get(t.id);
          const blockers = showBlockers
            ? info.prerequisites.map((id) => tasksById.get(id)).filter((p) => p && !p.completed_at)
            : [];
          return (
            <li key={t.id} className="task-card">
              <TaskCardMain task={t} onOpen={onOpen}>
                {blockers.length > 0 && (
                  <span className="muted small">Waiting on: {blockers.map((b) => b.title).join(', ')}</span>
                )}
              </TaskCardMain>
              <span className={`status-pill ${info.status}`}>{STATUS_LABEL[info.status]}</span>
            </li>
          );
        })}
      </ul>
    </>
  );
}
