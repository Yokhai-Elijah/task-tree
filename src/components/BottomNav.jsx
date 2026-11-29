import Icon from './Icons.jsx';
import { VIEWS } from './Header.jsx';

/** Tab bar along the bottom of the screen on phones. */
export default function BottomNav({ view, onView, counts }) {
  return (
    <nav className="bottom-nav" aria-label="Views">
      {VIEWS.map((v) => (
        <button
          key={v.id}
          className={`bottom-tab ${view === v.id ? 'active' : ''}`}
          aria-current={view === v.id ? 'page' : undefined}
          onClick={() => onView(v.id)}
        >
          <span className="bottom-icon">
            <Icon name={v.icon} size={22} />
            {v.badge && counts[v.badge] > 0 && <span className="badge dot-badge">{counts[v.badge]}</span>}
          </span>
          <span className="bottom-label">{v.short}</span>
        </button>
      ))}
    </nav>
  );
}
