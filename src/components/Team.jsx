import { useCallback, useEffect, useState } from 'react';
import { inviteMember, listInvites, removeMember, revokeInvite, setMemberRole } from '../lib/actions.js';
import { timeAgo } from '../lib/dates.js';
import { useToast } from '../lib/toast.jsx';
import { Avatar } from './Header.jsx';

const ROLES = {
  member: 'Member',
  lead: 'Lead',
  admin: 'Admin',
};
const ROLE_HELP = {
  member: 'Can create, edit, connect and complete tasks, and chat.',
  lead: 'Also assigns anyone, deletes from the bin, removes any message or link, and invites members.',
  admin: 'Also changes roles, invites leads and admins, and removes people.',
};

function lastSeen(p, presence) {
  const state = presence.get(p.id);
  if (state === 'online') return 'Online now';
  if (state === 'away') return 'Away';
  if (p.last_seen_at) return `Last seen ${timeAgo(p.last_seen_at)}`;
  return 'Not seen yet';
}

export default function Team({ profiles, data, analysis, presence, me, onShowActivity, run }) {
  const toast = useToast();
  const isAdmin = me.role === 'admin';
  const isLead = me.role !== 'member';
  const [invites, setInvites] = useState([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('member');
  const [error, setError] = useState('');

  const loadInvites = useCallback(async () => {
    if (!isLead) return;
    try {
      const rows = await listInvites();
      const joined = new Set(profiles.map((p) => p.email));
      setInvites(rows.filter((r) => !joined.has(r.email)));
    } catch {
      /* not allowed or offline: just don't show invites */
    }
  }, [isLead, profiles]);

  useEffect(() => {
    loadInvites();
  }, [loadInvites]);

  const openCount = (id) =>
    data.task_assignees.filter((a) => a.user_id === id && analysis.get(a.task_id) && analysis.get(a.task_id).status !== 'done')
      .length;

  async function invite(e) {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) {
      setError('Enter a full email address, like name@gmail.com.');
      return;
    }
    setError('');
    const ok = await run(async () => {
      await inviteMember(clean, role);
      return true;
    }, `Invited ${clean}.`);
    if (ok) {
      setEmail('');
      setRole('member');
      loadInvites();
    }
  }

  async function copyInvite(address) {
    const text = `You've been added to our task tree: ${window.location.origin}\nSign in with Google using ${address}.`;
    try {
      await navigator.clipboard.writeText(text);
      toast('Invite message copied. Paste it into a text or email.');
    } catch {
      window.prompt('Copy this invite message:', text);
    }
  }

  const sorted = [...profiles].sort(
    (a, b) =>
      (presence.has(b.id) ? 1 : 0) - (presence.has(a.id) ? 1 : 0) ||
      ['admin', 'lead', 'member'].indexOf(a.role) - ['admin', 'lead', 'member'].indexOf(b.role) ||
      a.name.localeCompare(b.name),
  );

  return (
    <div className="page">
      <div className="page-inner">
        <h1>Team</h1>
        <p className="muted">
          {profiles.length} {profiles.length === 1 ? 'person' : 'people'} ·{' '}
          {[...presence.values()].filter((s) => s === 'online').length} online now
        </p>

        {isLead && (
          <section className="card-section">
            <h2>Invite someone</h2>
            <p className="muted small">They sign in with Google using this email. Nobody else can get in.</p>
            <form className="invite-form" onSubmit={invite}>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@gmail.com"
                aria-label="Email address"
                required
              />
              <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">
                {Object.entries(ROLES)
                  .filter(([k]) => isAdmin || k === 'member')
                  .map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
              </select>
              <button type="submit" className="primary">
                Invite
              </button>
            </form>
            <p className="muted small role-help">
              <strong>{ROLES[role]}:</strong> {ROLE_HELP[role]}
            </p>
            {error && <p className="form-error">{error}</p>}
          </section>
        )}

        <h2 className="group-title">Members</h2>
        <ul className="member-list">
          {sorted.map((p) => (
            <li key={p.id} className="member">
              <Avatar person={p} presence={presence} size="lg" />
              <div className="member-main">
                <div className="member-name">
                  <strong>{p.name}</strong>
                  {p.id === me.id && <span className="muted small"> (you)</span>}
                </div>
                {p.status_text && <div className="member-status">"{p.status_text}"</div>}
                <div className="muted small">
                  {lastSeen(p, presence)} · {openCount(p.id)} open task{openCount(p.id) === 1 ? '' : 's'}
                </div>
                <div className="muted small member-email">{p.email}</div>
              </div>
              <div className="member-actions">
                {isAdmin ? (
                  <select
                    value={p.role}
                    aria-label={`Role for ${p.name}`}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (next === p.role) return;
                      if (!window.confirm(`Make ${p.name} ${ROLES[next].toLowerCase()}?\n\n${ROLE_HELP[next]}`)) return;
                      run(() => setMemberRole(p.id, next), `${p.name} is now ${ROLES[next].toLowerCase()}.`);
                    }}
                  >
                    {Object.entries(ROLES).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className={`role-chip role-${p.role}`}>{ROLES[p.role]}</span>
                )}
                <button className="small-button" onClick={() => onShowActivity(p.id)}>
                  Activity
                </button>
                {isAdmin && p.id !== me.id && (
                  <button
                    className="small-button danger-text"
                    onClick={() => {
                      if (
                        !window.confirm(
                          `Remove ${p.name} from the team?\n\nThey lose access straight away. Their tasks, messages and history stay.`,
                        )
                      )
                        return;
                      run(() => removeMember(p.id), `${p.name} removed.`).then(loadInvites);
                    }}
                  >
                    Remove
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>

        {isLead && invites.length > 0 && (
          <>
            <h2 className="group-title">Invited, not joined yet</h2>
            <ul className="member-list">
              {invites.map((inv) => (
                <li key={inv.email} className="member pending">
                  <span className="avatar avatar-lg">✉</span>
                  <div className="member-main">
                    <strong>{inv.email}</strong>
                    <div className="muted small">
                      {ROLES[inv.role]} · invited {timeAgo(inv.added_at)}
                    </div>
                  </div>
                  <div className="member-actions">
                    <button className="small-button" onClick={() => copyInvite(inv.email)}>
                      Copy invite
                    </button>
                    {(isAdmin || inv.role === 'member') && (
                      <button
                        className="small-button danger-text"
                        onClick={() => run(() => revokeInvite(inv.email), 'Invite cancelled.').then(loadInvites)}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}

        <h2 className="group-title">What each role can do</h2>
        <dl className="role-table">
          {Object.entries(ROLES).map(([k, v]) => (
            <div key={k}>
              <dt>
                <span className={`role-chip role-${k}`}>{v}</span>
              </dt>
              <dd className="muted small">{ROLE_HELP[k]}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
