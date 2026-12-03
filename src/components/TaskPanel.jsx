import { useEffect, useState } from 'react';
import { STATUS_LABEL, TYPE_LABEL, completedDownstream } from '../lib/graph.js';
import { dueInfo, timeAgo } from '../lib/dates.js';
import { describeActivity } from '../lib/activity.js';
import { supabase } from '../lib/supabase.js';
import {
  addLink,
  assign,
  binTask,
  removeLink,
  restoreTask,
  revertCompletion,
  setCompleted,
  setDates,
  setFlag,
  unassign,
  updateTask,
} from '../lib/actions.js';
import { useConfirm } from '../lib/confirm.jsx';
import { isAdmin as isAdminRole, isLead as isLeadRole } from '../lib/roles.js';
import Discussion from './Discussion.jsx';
import Icon from './Icons.jsx';
import { Avatar } from './Header.jsx';

export default function TaskPanel({
  task,
  data,
  analysis,
  profilesById,
  presence,
  me,
  mobile,
  onSelect,
  onClose,
  onNewTask,
  run,
}) {
  const [tab, setTab] = useState('overview');
  const info = analysis.get(task.id);
  const isLead = isLeadRole(me);
  const due = dueInfo(task);

  return (
    <aside className={`panel ${mobile ? 'sheet' : ''}`} aria-label="Task details">
      <div className="panel-head">
        {mobile && (
          <button className="icon-text-button back" onClick={onClose}>
            <Icon name="back" /> Back
          </button>
        )}
        <div className="eyebrow">
          #{task.id} · {TYPE_LABEL[task.type]}
          {task.workstream && ` · ${task.workstream}`}
        </div>
        {!mobile && (
          <button className="icon-button" onClick={onClose} aria-label="Close panel">
            <Icon name="close" />
          </button>
        )}
      </div>

      <div className="panel-title-block">
        {task.flagged && (
          <div className="key-banner">
            <Icon name="flag" size={15} /> Key task
            <span className="muted small">
              · flagged by {profilesById.get(task.flagged_by)?.name ?? 'an admin'}
              {task.flagged_at ? ` ${timeAgo(task.flagged_at)}` : ''}
            </span>
          </div>
        )}
        <h2 className="panel-title">{task.title}</h2>
        <div className="row wrap">
          <span className={`status-pill ${info.status}`}>{STATUS_LABEL[info.status]}</span>
          {due.tone && <span className={`due-chip ${due.tone}`}>{due.label}</span>}
          {task.completed_at && (
            <span className="muted small">
              by {profilesById.get(task.completed_by)?.name ?? 'someone'} · {timeAgo(task.completed_at)}
            </span>
          )}
        </div>
      </div>

      <div className="panel-tabs" role="tablist">
        {[
          ['overview', 'Overview'],
          ['discussion', 'Discussion'],
          ['history', 'History'],
        ].map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={`panel-tab ${tab === id ? 'active' : ''}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="panel-body">
        {tab === 'overview' && (
          <Overview
            task={task}
            info={info}
            data={data}
            analysis={analysis}
            profilesById={profilesById}
            presence={presence}
            me={me}
            isLead={isLead}
            onSelect={onSelect}
            onClose={onClose}
            onNewTask={onNewTask}
            run={run}
          />
        )}
        {tab === 'discussion' && <Discussion taskId={task.id} profilesById={profilesById} me={me} presence={presence} />}
        {tab === 'history' && (
          <TaskHistory task={task} data={data} profilesById={profilesById} me={me} latest={data.activity?.[0]?.id} />
        )}
      </div>
    </aside>
  );
}

function Overview({ task, info, data, analysis, profilesById, presence, me, isLead, onSelect, onClose, onNewTask, run }) {
  const assigneeIds = data.task_assignees.filter((a) => a.task_id === task.id).map((a) => a.user_id);
  const isAssignee = assigneeIds.includes(me.id);
  const canComplete = isLead || isAssignee || assigneeIds.length === 0;
  const canBin = isLead || task.created_by === me.id;
  const links = data.task_links.filter((l) => l.task_id === task.id);
  const tasksById = new Map(data.tasks.map((t) => [t.id, t]));

  const confirm = useConfirm();
  const canFlag = isAdminRole(me);

  async function toggleComplete() {
    const done = !task.completed_at;
    if (done) {
      if (info.status === 'blocked') {
        const open = info.prerequisites
          .filter((id) => !tasksById.get(id)?.completed_at)
          .map((id) => tasksById.get(id)?.title);
        const ok = await confirm({
          title: 'Mark complete anyway?',
          message: `"${task.title}" is still waiting on ${open.length === 1 ? 'this task' : 'these tasks'}:`,
          items: open,
          confirmLabel: 'Mark complete',
          tone: 'warning',
        });
        if (!ok) return;
      }
      run(() => setCompleted(task.id, true), 'Marked complete.', {
        undoLabel: `complete "${task.title}"`,
        undo: () => revertCompletion([task.id]),
      });
      return;
    }
    // Reopening also reopens completed tasks that depend on this one.
    const above = completedDownstream(task.id, data.dependencies, tasksById);
    if (above.length) {
      const ok = await confirm({
        title: `Reopen ${above.length + 1} tasks?`,
        message: `Reopening "${task.title}" also reopens the completed task${above.length === 1 ? '' : 's'} that depend${
          above.length === 1 ? 's' : ''
        } on it. You can undo this.`,
        items: above.map((id) => tasksById.get(id)?.title),
        confirmLabel: 'Reopen all',
        tone: 'warning',
      });
      if (!ok) return;
    }
    run(
      () => setCompleted(task.id, false),
      above.length ? `Reopened, along with ${above.length} task${above.length === 1 ? '' : 's'} above it.` : 'Reopened.',
      { undoLabel: `reopen "${task.title}"`, undo: () => revertCompletion([task.id, ...above]) },
    );
  }

  async function moveToBin() {
    const ok = await confirm({
      title: 'Move to the bin?',
      message: `"${task.title}" and its lines will be hidden from the tree. You can restore it from the Bin.`,
      confirmLabel: 'Move to bin',
      tone: 'danger',
    });
    if (!ok) return;
    run(
      async () => {
        await binTask(task.id);
        onClose();
      },
      'Moved to the bin.',
      { undoLabel: `bin "${task.title}"`, undo: () => restoreTask(task.id) },
    );
  }

  function toggleFlag() {
    const next = !task.flagged;
    run(() => setFlag(task.id, next), next ? 'Flagged as a key task.' : 'Key flag removed.', {
      undoLabel: next ? `flag "${task.title}"` : `unflag "${task.title}"`,
      undo: () => setFlag(task.id, !next),
    });
  }

  return (
    <>
      <button
        className={`wide complete-button ${task.completed_at ? '' : 'primary'}`}
        onClick={toggleComplete}
        disabled={!canComplete}
        title={canComplete ? '' : 'Only assignees or a lead can change this'}
      >
        {task.completed_at ? '↶ Reopen task' : '✓ Mark complete'}
      </button>
      {canFlag && (
        <button className={`wide flag-button ${task.flagged ? 'active' : ''}`} onClick={toggleFlag}>
          <Icon name="flag" size={16} /> {task.flagged ? 'Remove key flag' : 'Flag as key task'}
        </button>
      )}

      <Section title="Dates">
        <Dates task={task} run={run} />
      </Section>

      <Section title="Assigned to">
        <Assignees
          task={task}
          assigneeIds={assigneeIds}
          profilesById={profilesById}
          presence={presence}
          data={data}
          me={me}
          isLead={isLead}
          run={run}
        />
      </Section>

      <Section title={`Waiting on (${info.prerequisites.length})`}>
        {info.prerequisites.length === 0 && <p className="muted small">Nothing. This can start any time.</p>}
        <TaskLinks ids={info.prerequisites} tasksById={tasksById} analysis={analysis} onSelect={onSelect} />
        <button className="small-button" onClick={() => onNewTask({ mode: 'prerequisite', targetId: task.id })}>
          + Add prerequisite
        </button>
      </Section>

      <Section title={`Unlocks (${info.dependents.length})`}>
        <TaskLinks ids={info.dependents} tasksById={tasksById} analysis={analysis} onSelect={onSelect} />
        <button className="small-button" onClick={() => onNewTask({ mode: 'dependent', targetId: task.id })}>
          + Add next task
        </button>
      </Section>

      <Section title="Links & leads">
        <Links taskId={task.id} links={links} profilesById={profilesById} me={me} isLead={isLead} run={run} />
      </Section>

      <Section title="Details">
        <Details task={task} run={run} />
      </Section>

      {canBin && (
        <div className="danger-zone">
          <button className="danger wide" onClick={moveToBin}>
            <Icon name="bin" size={16} /> Move to bin
          </button>
        </div>
      )}
    </>
  );
}

function Section({ title, children }) {
  return (
    <section className="section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function Dates({ task, run }) {
  const [start, setStart] = useState(task.start_date ?? '');
  const [due, setDue] = useState(task.due_date ?? '');
  const [error, setError] = useState('');

  useEffect(() => {
    setStart(task.start_date ?? '');
    setDue(task.due_date ?? '');
  }, [task.start_date, task.due_date]);

  function save(nextStart, nextDue) {
    if (nextStart && nextDue && nextStart > nextDue) {
      setError('The start date has to be on or before the due date.');
      return;
    }
    setError('');
    if ((nextStart || null) === (task.start_date ?? null) && (nextDue || null) === (task.due_date ?? null)) return;
    const before = { start: task.start_date, due: task.due_date };
    run(() => setDates(task.id, nextStart, nextDue), 'Dates saved.', {
      undoLabel: `change dates on "${task.title}"`,
      undo: () => setDates(task.id, before.start, before.due),
    });
  }

  return (
    <div className="stack tight">
      <div className="row dates-row">
        <label>
          Start
          <input
            type="date"
            value={start}
            max={due || undefined}
            onChange={(e) => {
              setStart(e.target.value);
              save(e.target.value, due);
            }}
          />
        </label>
        <label>
          Due
          <input
            type="date"
            value={due}
            min={start || undefined}
            onChange={(e) => {
              setDue(e.target.value);
              save(start, e.target.value);
            }}
          />
        </label>
      </div>
      {(start || due) && (
        <button
          type="button"
          className="link-button small"
          onClick={() => {
            setStart('');
            setDue('');
            save('', '');
          }}
        >
          Clear dates
        </button>
      )}
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

function TaskLinks({ ids, tasksById, analysis, onSelect }) {
  if (!ids.length) return null;
  return (
    <ul className="task-list">
      {ids.map((id) => {
        const t = tasksById.get(id);
        if (!t) return null;
        const status = analysis.get(id)?.status;
        const due = dueInfo(t);
        return (
          <li key={id}>
            <button className="task-link" onClick={() => onSelect(id)}>
              <span className={`dot ${status}`} aria-label={STATUS_LABEL[status]} />
              <span className="task-link-title">{t.title}</span>
              {due.tone && due.tone !== 'done' && <span className={`due-chip ${due.tone}`}>{due.short}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Assignees({ task, assigneeIds, profilesById, presence, data, me, isLead, run }) {
  const [adding, setAdding] = useState('');
  const others = data.profiles.filter((p) => !assigneeIds.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name));

  const doAssign = (userId) =>
    run(() => assign(task.id, userId), userId === me.id ? "You're on it." : 'Assigned.', {
      undoLabel: `assign ${profilesById.get(userId)?.name ?? 'someone'}`,
      undo: () => unassign(task.id, userId),
    });
  const doUnassign = (userId) =>
    run(() => unassign(task.id, userId), 'Removed from task.', {
      undoLabel: `unassign ${profilesById.get(userId)?.name ?? 'someone'}`,
      undo: () => assign(task.id, userId),
    });

  return (
    <>
      <div className="chips">
        {assigneeIds.length === 0 && <span className="muted small">Nobody yet. Anyone can complete it.</span>}
        {assigneeIds.map((id) => {
          const p = profilesById.get(id);
          const canRemove = isLead || id === me.id;
          return (
            <span className="chip person-chip" key={id}>
              <Avatar person={p} presence={presence} size="xs" />
              {p?.name ?? 'Unknown'}
              {canRemove && (
                <button className="chip-x" aria-label={`Remove ${p?.name}`} onClick={() => doUnassign(id)}>
                  ×
                </button>
              )}
            </span>
          );
        })}
      </div>
      <div className="row">
        {!assigneeIds.includes(me.id) && (
          <button className="small-button" onClick={() => doAssign(me.id)}>
            + Assign me
          </button>
        )}
        {isLead && others.length > 0 && (
          <select
            value={adding}
            aria-label="Assign someone"
            onChange={(e) => {
              const id = e.target.value;
              setAdding('');
              if (id) doAssign(id);
            }}
          >
            <option value="">Assign someone…</option>
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </div>
    </>
  );
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function Links({ taskId, links, profilesById, me, isLead, run }) {
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    let clean = url.trim();
    if (clean && !/^https?:\/\//i.test(clean)) clean = `https://${clean}`;
    try {
      new URL(clean);
    } catch {
      setError('Enter a full web address.');
      return;
    }
    setError('');
    const row = await run(() => addLink(taskId, label.trim(), clean), 'Link added.', {
      undoLabel: 'add link',
      undo: (added) => removeLink(added.id),
    });
    if (row) {
      setLabel('');
      setUrl('');
    }
  }

  return (
    <>
      {links.length === 0 && <p className="muted small">No links yet: Drive folders, datasheets, supplier quotes, contacts…</p>}
      <ul className="link-list">
        {links.map((l) => (
          <li key={l.id}>
            <a href={l.url} target="_blank" rel="noopener noreferrer">
              {l.label || hostOf(l.url)}
            </a>
            <span className="muted small"> · {profilesById.get(l.added_by)?.name ?? 'someone'}</span>
            {(l.added_by === me.id || isLead) && (
              <button className="icon-button" aria-label="Remove link" onClick={() => run(() => removeLink(l.id), 'Link removed.')}>
                ×
              </button>
            )}
          </li>
        ))}
      </ul>
      <form className="stack tight" onSubmit={submit}>
        <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="Label (optional)" />
        <div className="row">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://…"
            aria-label="Link address"
            required
          />
          <button type="submit">Add</button>
        </div>
        {error && <p className="form-error">{error}</p>}
      </form>
    </>
  );
}

const DETAIL_KEYS = ['title', 'type', 'workstream', 'description'];

function Details({ task, run }) {
  const [draft, setDraft] = useState(() => Object.fromEntries(DETAIL_KEYS.map((k) => [k, task[k]])));
  const dirty = DETAIL_KEYS.some((k) => draft[k] !== task[k]);
  const set = (k) => (e) => setDraft((d) => ({ ...d, [k]: e.target.value }));

  function save(e) {
    e.preventDefault();
    if (!draft.title.trim()) return;
    const before = Object.fromEntries(DETAIL_KEYS.map((k) => [k, task[k]]));
    run(
      () => updateTask(task.id, { ...draft, title: draft.title.trim(), workstream: draft.workstream.trim() }),
      'Saved.',
      { undoLabel: `edit "${task.title}"`, undo: () => updateTask(task.id, before) },
    );
  }

  return (
    <form className="stack tight" onSubmit={save}>
      <label>
        Title
        <input value={draft.title} onChange={set('title')} maxLength={140} required />
      </label>
      <div className="row">
        <label>
          Kind
          <select value={draft.type} onChange={set('type')}>
            {Object.entries(TYPE_LABEL).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label>
          Workstream
          <input value={draft.workstream} onChange={set('workstream')} maxLength={60} placeholder="Plumbing" />
        </label>
      </div>
      <label>
        Description
        <textarea value={draft.description} onChange={set('description')} maxLength={4000} rows={3} />
      </label>
      {dirty && (
        <button type="submit" className="primary">
          Save details
        </button>
      )}
    </form>
  );
}

function TaskHistory({ task, data, profilesById, me, latest }) {
  const [rows, setRows] = useState(null);
  const titleOf = (id) => data.tasks.find((t) => t.id === id)?.title;

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('activity')
      .select('*')
      .eq('task_id', task.id)
      .order('id', { ascending: false })
      .limit(100)
      .then(({ data: r }) => {
        if (!cancelled) setRows(r ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [task.id, latest]);

  if (rows === null) return <p className="muted small">Loading…</p>;
  if (!rows.length) return <p className="empty-note">No history yet.</p>;
  return (
    <ul className="history">
      {rows.map((a) => {
        const d = describeActivity(a, profilesById, me.id, titleOf);
        return (
          <li key={a.id} className="history-item">
            <span className={`history-dot verb-${a.verb}`} aria-hidden="true" />
            <div>
              <div>
                <strong>{d.actor}</strong> {d.text}
              </div>
              {d.extra && <div className="muted small history-extra">{d.extra}</div>}
              <div className="muted small" title={new Date(a.created_at).toLocaleString()}>
                {timeAgo(a.created_at)}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
