import { useMemo, useState } from 'react';
import { dayLabel, describeActivity } from '../lib/activity.js';
import { timeAgo } from '../lib/dates.js';
import { Avatar } from './Header.jsx';

export default function ActivityFeed({ activity, data, allTasks, profilesById, me, person, onPerson, onOpen, presence }) {
  const [onlyMine, setOnlyMine] = useState(false);
  const activeIds = useMemo(() => new Set(data.tasks.map((t) => t.id)), [data.tasks]);
  const titleOf = (id) => allTasks.find((t) => t.id === id)?.title;
  const myTasks = useMemo(
    () => new Set(data.task_assignees.filter((a) => a.user_id === me.id).map((a) => a.task_id)),
    [data.task_assignees, me.id],
  );

  const rows = activity.filter(
    (a) =>
      (!person || a.actor_id === person || a.subject_id === person) &&
      (!onlyMine || (a.task_id != null && myTasks.has(a.task_id))),
  );

  const groups = [];
  for (const a of rows) {
    const label = dayLabel(a.created_at);
    if (groups.at(-1)?.label !== label) groups.push({ label, items: [] });
    groups.at(-1).items.push(a);
  }

  const selected = person ? profilesById.get(person) : null;
  const people = [...profilesById.values()].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="page">
      <div className="page-inner">
        <h1>Activity</h1>
        <p className="muted">Everything that's happened on the tree, newest first.</p>

        <div className="feed-filters">
          <label>
            Person
            <select value={person} onChange={(e) => onPerson(e.target.value)}>
              <option value="">Everyone</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === me.id ? `${p.name} (you)` : p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
            Only tasks assigned to me
          </label>
        </div>

        {selected && (
          <div className="person-card">
            <Avatar person={selected} presence={presence} size="lg" />
            <div>
              <strong>{selected.name}</strong>
              <div className="muted small">
                {selected.role}
                {selected.status_text && ` · "${selected.status_text}"`}
              </div>
              <div className="muted small">
                {presence?.get(selected.id) === 'online'
                  ? 'Online now'
                  : selected.last_seen_at
                    ? `Last seen ${timeAgo(selected.last_seen_at)}`
                    : 'Not seen yet'}
              </div>
            </div>
          </div>
        )}

        {rows.length === 0 && <p className="empty-note">Nothing here yet.</p>}

        {groups.map((g) => (
          <section key={g.label} className="feed-day">
            <h2 className="group-title">{g.label}</h2>
            <ul className="feed">
              {g.items.map((a) => {
                const d = describeActivity(a, profilesById, me.id, titleOf);
                const canOpen = a.task_id != null && activeIds.has(a.task_id);
                return (
                  <li key={a.id} className="feed-item">
                    <Avatar person={profilesById.get(a.actor_id) ?? { name: '?' }} presence={presence} size="sm" />
                    <div className="feed-text">
                      <div>
                        <strong>{d.actor}</strong> {d.text}{' '}
                        {d.task &&
                          (canOpen ? (
                            <button className="link-button inline" onClick={() => onOpen(a.task_id)}>
                              {d.task}
                            </button>
                          ) : (
                            <span className="muted">{d.task}</span>
                          ))}
                      </div>
                      {d.extra && <div className="muted small feed-extra">{d.extra}</div>}
                    </div>
                    <time className="muted small" dateTime={a.created_at} title={new Date(a.created_at).toLocaleString()}>
                      {timeAgo(a.created_at)}
                    </time>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {activity.length >= 300 && <p className="muted small">Showing the latest 300 events.</p>}
      </div>
    </div>
  );
}
