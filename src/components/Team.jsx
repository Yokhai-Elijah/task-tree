import { useCallback, useEffect, useState } from 'react';
import {
  inviteMember,
  listInvites,
  removeMember,
  revokeInvite,
  setMemberRole,
  transferOwnership,
} from '../lib/actions.js';
import { timeAgo } from '../lib/dates.js';
import { useToast } from '../lib/toast.jsx';
import { useConfirm } from '../lib/confirm.jsx';
import { ROLE_HELP, ROLE_LABEL, isAdmin as isAdminRole, isLead as isLeadRole, isOwner as isOwnerRole, roleRank } from '../lib/roles.js';
import { Avatar } from './Header.jsx';
import Icon from './Icons.jsx';

// Roles an admin can hand out. "Owner" only moves by handing over ownership.
const ASSIGNABLE = ['member', 'lead', 'admin'];

function lastSeen(p, presence) {
  const state = presence.get(p.id);
  if (state === 'online') return 'Online now';
  if (state === 'away') return 'Away';
  if (p.last_seen_at) return `Last seen ${timeAgo(p.last_seen_at)}`;
  return 'Not seen yet';
}

export default function Team({ profiles, data, analysis, presence, me, onShowActivity, run }) {
  const toast = useToast();
  const confirm = useConfirm();
  const isAdmin = isAdminRole(me);
  const isLead = isLeadRole(me);
  const isOwner = isOwnerRole(me);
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
      await confirm({
        title: 'Invite message',
        message: 'Copy this and send it to them:',
        children: <textarea className="copy-box" readOnly value={text} rows={3} onFocus={(e) => e.target.select()} />,
        confirmLabel: 'Done',
        hideCancel: true,
      });
    }
  }

  async function changeRole(p, next) {
    if (next === p.role) return;
    const ok = await confirm({
      title: `Make ${p.name} ${ROLE_LABEL[next].toLowerCase()}?`,
      message: ROLE_HELP[next],
      confirmLabel: `Make ${ROLE_LABEL[next].toLowerCase()}`,
      tone: roleRank(next) < roleRank(p.role) ? 'warning' : 'default',
    });
    if (!ok) return;
    run(() => setMemberRole(p.id, next), `${p.name} is now ${ROLE_LABEL[next].toLowerCase()}.`);
  }

  async function remove(p) {
    const ok = await confirm({
      title: `Remove ${p.name}?`,
      message: 'They lose access straight away. Their tasks, messages and history stay.',
      confirmLabel: 'Remove from team',
      tone: 'danger',
    });
    if (!ok) return;
    run(() => removeMember(p.id), `${p.name} removed.`).then(loadInvites);
  }

  async function handOver(p) {
    const ok = await confirm({
      title: `Make ${p.name} the owner?`,
      message: `${p.name} gets full access and can't be removed. You'll become an admin, and only ${p.name} could make you owner again.`,
      confirmLabel: 'Hand over ownership',
      tone: 'danger',
    });
    if (!ok) return;
    run(() => transferOwnership(p.id), `${p.name} is now the owner.`);
  }

  async function cancelInvite(inv) {
    const ok = await confirm({
      title: 'Cancel this invite?',
      message: `${inv.email} won't be able to sign in unless you invite them again.`,
      confirmLabel: 'Cancel invite',
      cancelLabel: 'Keep invite',
      tone: 'danger',
    });
    if (!ok) return;
    run(() => revokeInvite(inv.email), 'Invite cancelled.').then(loadInvites);
  }

  const sorted = [...profiles].sort(
    (a, b) =>
      roleRank(b.role) - roleRank(a.role) ||
      (presence.has(b.id) ? 1 : 0) - (presence.has(a.id) ? 1 : 0) ||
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
                {ASSIGNABLE.filter((k) => isAdmin || k === 'member').map((k) => (
                  <option key={k} value={k}>
                    {ROLE_LABEL[k]}
                  </option>
                ))}
              </select>
              <button type="submit" className="primary">
                Invite
              </button>
            </form>
            <p className="muted small role-help">
              <strong>{ROLE_LABEL[role]}:</strong> {ROLE_HELP[role]}
            </p>
            {error && <p className="form-error">{error}</p>}
          </section>
        )}

        <h2 className="group-title">Members</h2>
        <ul className="member-list">
          {sorted.map((p) => {
            const theirsIsOwner = p.role === 'owner';
            return (
              <li key={p.id} className={`member ${theirsIsOwner ? 'is-owner' : ''}`}>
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
                  {isAdmin && !theirsIsOwner ? (
                    <select
                      value={p.role}
                      aria-label={`Role for ${p.name}`}
                      onChange={(e) => changeRole(p, e.target.value)}
                    >
                      {ASSIGNABLE.map((k) => (
                        <option key={k} value={k}>
                          {ROLE_LABEL[k]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className={`role-chip role-${p.role}`}>
                      {theirsIsOwner && <Icon name="crown" size={12} />} {ROLE_LABEL[p.role]}
                    </span>
                  )}
                  <button className="small-button" onClick={() => onShowActivity(p.id)}>
                    Activity
                  </button>
                  {isOwner && p.id !== me.id && (
                    <button className="small-button" onClick={() => handOver(p)} title="Hand over ownership">
                      Make owner
                    </button>
                  )}
                  {isAdmin && p.id !== me.id && !theirsIsOwner && (
                    <button className="small-button danger-text" onClick={() => remove(p)}>
                      Remove
                    </button>
                  )}
                  {theirsIsOwner && p.id !== me.id && (
                    <span className="muted small owner-lock" title="The owner can't be removed or demoted">
                      <Icon name="lock" size={14} /> Protected
                    </span>
                  )}
                </div>
              </li>
            );
          })}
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
                      {ROLE_LABEL[inv.role]} · invited {timeAgo(inv.added_at)}
                    </div>
                  </div>
                  <div className="member-actions">
                    <button className="small-button" onClick={() => copyInvite(inv.email)}>
                      Copy invite
                    </button>
                    {(isAdmin || inv.role === 'member') && (
                      <button className="small-button danger-text" onClick={() => cancelInvite(inv)}>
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
          {['member', 'lead', 'admin', 'owner'].map((k) => (
            <div key={k}>
              <dt>
                <span className={`role-chip role-${k}`}>{ROLE_LABEL[k]}</span>
              </dt>
              <dd className="muted small">{ROLE_HELP[k]}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
