import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { renameSelf, setStatusText } from '../lib/actions.js';
import { THEMES } from '../lib/theme.js';
import { initials } from '../lib/graph.js';
import Icon from './Icons.jsx';

export const VIEWS = [
  { id: 'tree', label: 'Task tree', short: 'Tree', icon: 'tree' },
  { id: 'timeline', label: 'Timeline', short: 'Timeline', icon: 'timeline' },
  { id: 'mine', label: 'My tasks', short: 'Mine', icon: 'mine', badge: 'mine' },
  { id: 'chat', label: 'Team channel', short: 'Chat', icon: 'chat' },
  { id: 'activity', label: 'Activity', short: 'Activity', icon: 'activity', badge: 'activity' },
  { id: 'team', label: 'Team', short: 'Team', icon: 'team' },
];

export function Avatar({ person, presence, size = 'md' }) {
  const state = presence?.get(person?.id);
  return (
    <span className={`avatar avatar-${size}`} title={person?.name}>
      {initials(person?.name ?? '?')}
      {state && <span className={`presence-dot ${state}`} aria-label={state === 'online' ? 'Online' : 'Away'} />}
    </span>
  );
}

export default function Header({ me, view, onView, counts, presence, profiles, theme, undo, isMobile, run }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const here = profiles.filter((p) => presence.has(p.id));

  return (
    <header className="app-header">
      <div className="logo">
        ▲ TASK <span>TREE</span>
      </div>

      {!isMobile && (
        <nav className="tabs" aria-label="Views">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              className={`tab ${view === v.id ? 'active' : ''}`}
              aria-current={view === v.id ? 'page' : undefined}
              onClick={() => onView(v.id)}
            >
              {v.label}
              {v.badge && counts[v.badge] > 0 && <span className="badge">{counts[v.badge]}</span>}
            </button>
          ))}
        </nav>
      )}

      <div className="header-right">
        {here.length > 0 && (
          <button
            className="online-stack"
            onClick={() => onView('team')}
            title={`Here now: ${here.map((p) => p.name).join(', ')}`}
          >
            {here.slice(0, isMobile ? 2 : 4).map((p) => (
              <Avatar key={p.id} person={p} presence={presence} size="sm" />
            ))}
            {here.length > (isMobile ? 2 : 4) && <span className="online-more">+{here.length - (isMobile ? 2 : 4)}</span>}
          </button>
        )}

        <button
          className="icon-text-button"
          onClick={undo.run}
          disabled={!undo.next}
          title={undo.next ? `Undo: ${undo.next} (Ctrl+Z)` : 'Nothing to undo'}
          aria-label={undo.next ? `Undo: ${undo.next}` : 'Nothing to undo'}
        >
          <Icon name="undo" />
          {!isMobile && <span>Undo</span>}
        </button>

        <div className="account">
          <button
            className="account-button"
            onClick={() => setMenuOpen((o) => !o)}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
          >
            <Avatar person={me} presence={presence} size="sm" />
            {!isMobile && <span className="account-name">{me.name}</span>}
          </button>
          {menuOpen && <AccountMenu me={me} theme={theme} onClose={() => setMenuOpen(false)} run={run} />}
        </div>
      </div>
    </header>
  );
}

function AccountMenu({ me, theme, onClose, run }) {
  const ref = useRef(null);
  const [name, setName] = useState(me.name);
  const [status, setStatus] = useState(me.status_text ?? '');

  useEffect(() => {
    const onDown = (e) => {
      if (!ref.current?.contains(e.target) && !e.target.closest('.account-button')) onClose();
    };
    const onKey = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  function saveProfile(e) {
    e.preventDefault();
    const n = name.trim();
    const s = status.trim();
    if (n && n !== me.name) run(() => renameSelf(me.id, n), 'Name updated.');
    if (s !== (me.status_text ?? '')) run(() => setStatusText(me.id, s), s ? 'Status updated.' : 'Status cleared.');
    onClose();
  }

  return (
    <div className="menu" ref={ref} role="menu">
      <div className="menu-head">
        <strong>{me.name}</strong>
        <span className="muted small">
          {me.email} · {me.role}
        </span>
      </div>

      <form className="stack tight" onSubmit={saveProfile}>
        <label>
          Display name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </label>
        <label>
          Status
          <input
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            maxLength={80}
            placeholder="At the test site, back Monday…"
          />
        </label>
        <button type="submit" className="small-button">
          Save
        </button>
      </form>

      <div className="menu-section">
        <span className="menu-label">
          <Icon name="palette" size={16} /> Theme
        </span>
        <div className="theme-options" role="radiogroup" aria-label="Theme">
          {[['auto', 'Match device'], ...Object.entries(THEMES).map(([k, v]) => [k, v.label])].map(([key, label]) => (
            <button
              key={key}
              role="radio"
              aria-checked={theme.choice === key}
              className={`theme-option ${theme.choice === key ? 'active' : ''}`}
              onClick={() => theme.choose(key)}
            >
              <span className={`theme-swatch swatch-${key}`} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </div>

      <button className="menu-item" onClick={() => supabase.auth.signOut()}>
        <Icon name="logout" size={16} /> Sign out
      </button>
    </div>
  );
}
