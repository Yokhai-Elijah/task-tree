import { useEffect, useMemo, useRef, useState } from 'react';
import { STATUS_LABEL } from '../lib/graph.js';
import { addDays, daysBetween, dueInfo, formatDate, parseDate, todayDate } from '../lib/dates.js';
import { MOBILE_QUERY, useMediaQuery } from '../hooks/useMediaQuery.js';
import Icon from './Icons.jsx';

const SCALES = {
  week: { label: 'Days', dayW: 34 },
  month: { label: 'Weeks', dayW: 10 },
};

/** Monday on or before the date. */
function startOfWeek(d) {
  const day = (d.getDay() + 6) % 7; // Mon=0
  return addDays(d, -day);
}

export default function Timeline({ data, analysis, selectedId, onOpen }) {
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [scale, setScale] = useState('week');
  const scroller = useRef(null);
  const labelW = isMobile ? 132 : 250;
  const { dayW } = SCALES[scale];
  const today = todayDate();

  const model = useMemo(() => {
    const byId = new Map(data.tasks.map((t) => [t.id, t]));
    const items = [];
    const unscheduled = [];
    for (const t of data.tasks) {
      if (!t.start_date && !t.due_date) {
        unscheduled.push(t);
        continue;
      }
      const start = parseDate(t.start_date || t.due_date);
      const end = parseDate(t.due_date || t.start_date);
      // Warn when a task starts before something it waits on is due.
      const warnings = (analysis.get(t.id)?.prerequisites ?? [])
        .map((id) => byId.get(id))
        .filter((p) => !t.completed_at && p?.due_date && !p.completed_at && parseDate(p.due_date) > start)
        .map((p) => `Starts before "${p.title}" is due (${formatDate(p.due_date)})`);
      items.push({ task: t, start, end, point: !t.start_date || !t.due_date, warnings });
    }
    if (!items.length) return { items, unscheduled, groups: [] };

    const min = new Date(Math.min(today, ...items.map((i) => i.start)));
    const max = new Date(Math.max(today, ...items.map((i) => i.end)));
    const rangeStart = startOfWeek(addDays(min, -3));
    const rangeEnd = addDays(max, 14);
    const days = daysBetween(rangeStart, rangeEnd) + 1;

    const groupsMap = new Map();
    for (const i of items) {
      const key = i.task.workstream || 'No workstream';
      if (!groupsMap.has(key)) groupsMap.set(key, []);
      groupsMap.get(key).push(i);
    }
    const groups = [...groupsMap.entries()]
      .sort(([a], [b]) => (a === 'No workstream') - (b === 'No workstream') || a.localeCompare(b))
      .map(([name, list]) => ({ name, list: list.sort((a, b) => a.start - b.start || a.end - b.end) }));

    // Header labels.
    const months = [];
    const ticks = [];
    for (let i = 0; i < days; i++) {
      const d = addDays(rangeStart, i);
      if (i === 0 || d.getDate() === 1) {
        if (months.length) months.at(-1).span = i - months.at(-1).i;
        months.push({ i, span: days - i, label: d.toLocaleDateString([], { month: 'long', year: 'numeric' }) });
      }
      if (scale === 'week') ticks.push({ i, label: d.getDate(), weekend: d.getDay() === 0 || d.getDay() === 6 });
      else if (d.getDay() === 1) ticks.push({ i, label: d.toLocaleDateString([], { month: 'short', day: 'numeric' }) });
    }
    return { items, unscheduled, groups, rangeStart, days, months, ticks };
    // today only changes daily; recompute with data or scale
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.tasks, analysis, scale]);

  const width = (model.days ?? 0) * dayW;
  const x = (date) => daysBetween(model.rangeStart, date) * dayW;
  const todayX = model.rangeStart ? x(today) + dayW / 2 : 0;

  function scrollToToday(smooth = true) {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ left: Math.max(0, todayX - (el.clientWidth - labelW) / 3), behavior: smooth ? 'smooth' : 'auto' });
  }

  useEffect(() => {
    scrollToToday(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scale, model.days, labelW]);

  return (
    <div className="timeline" style={{ '--tl-label': `${labelW}px`, '--tl-day': `${dayW}px` }}>
      <div className="timeline-bar">
        <span className="canvas-title">Timeline</span>
        <div className="filters" role="group" aria-label="Zoom">
          {Object.entries(SCALES).map(([key, s]) => (
            <button
              key={key}
              className={`filter ${scale === key ? 'active' : ''}`}
              aria-pressed={scale === key}
              onClick={() => setScale(key)}
            >
              {s.label}
            </button>
          ))}
        </div>
        {model.items.length > 0 && (
          <button className="ghost-button" onClick={() => scrollToToday()}>
            <Icon name="calendar" size={16} /> Today
          </button>
        )}
        {!isMobile && (
          <div className="tl-legend" aria-hidden="true">
            <span><i className="lg ready" /> Ready</span>
            <span><i className="lg blocked" /> Blocked</span>
            <span><i className="lg done" /> Done</span>
            <span><i className="lg overdue" /> Overdue</span>
          </div>
        )}
      </div>

      {model.items.length === 0 ? (
        <div className="timeline-empty">
          <Icon name="calendar" size={28} />
          <h2>No dates yet</h2>
          <p className="muted">Open a task and set a start or due date under Dates. Scheduled tasks show up here as bars.</p>
        </div>
      ) : (
        <div className="timeline-scroll" ref={scroller}>
          <div className="tl-grid" style={{ width: labelW + width }}>
            <div className="tl-header">
              <div className="tl-corner">Task</div>
              <div className="tl-scale" style={{ width }}>
                <div className="tl-months">
                  {model.months.map((m) => (
                    <div key={m.i} className="tl-month" style={{ left: m.i * dayW, width: m.span * dayW }}>
                      <span>{m.label}</span>
                    </div>
                  ))}
                </div>
                <div className="tl-ticks">
                  {model.ticks.map((t) => (
                    <span
                      key={t.i}
                      className={`tl-tick ${t.weekend ? 'weekend' : ''} ${scale === 'week' ? 'day' : 'week'}`}
                      style={{ left: t.i * dayW, width: scale === 'week' ? dayW : undefined }}
                    >
                      {t.label}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="tl-body">
              <div className="tl-today" style={{ left: labelW + todayX }} aria-hidden="true">
                <span>Today</span>
              </div>
              {model.groups.map((g) => (
                <div key={g.name} className="tl-group">
                  <div className="tl-group-row">
                    <div className="tl-group-label">
                      {g.name} <span className="muted">{g.list.length}</span>
                    </div>
                  </div>
                  {g.list.map((item) => (
                    <TimelineRow
                      key={item.task.id}
                      item={item}
                      status={analysis.get(item.task.id)?.status ?? 'ready'}
                      selected={item.task.id === selectedId}
                      left={x(item.start)}
                      barW={(daysBetween(item.start, item.end) + 1) * dayW}
                      width={width}
                      scale={scale}
                      onOpen={onOpen}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {model.unscheduled.length > 0 && (
        <section className="tl-unscheduled">
          <h3>
            Not scheduled yet <span className="count-pill">{model.unscheduled.length}</span>
          </h3>
          <div className="chips">
            {model.unscheduled.map((t) => (
              <button key={t.id} className="chip task-chip" onClick={() => onOpen(t.id)}>
                <span className={`dot ${analysis.get(t.id)?.status}`} />
                {t.title}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function TimelineRow({ item, status, selected, left, barW, width, scale, onOpen }) {
  const { task, point, warnings } = item;
  const due = dueInfo(task);
  const overdue = due.tone === 'overdue';
  const range = point
    ? formatDate(task.due_date || task.start_date)
    : `${formatDate(task.start_date)} – ${formatDate(task.due_date)}`;
  const title = `${task.title}\n${STATUS_LABEL[status]} · ${range}${overdue ? ` · ${due.label}` : ''}${
    warnings.length ? `\n⚠ ${warnings.join('\n⚠ ')}` : ''
  }`;

  return (
    <div className={`tl-row ${selected ? 'selected' : ''}`}>
      <button className="tl-label" onClick={() => onOpen(task.id)} title={title}>
        <span className={`dot ${status}`} />
        <span className="tl-label-text">{task.title}</span>
        {warnings.length > 0 && (
          <span className="tl-warn" aria-label={warnings.join('. ')}>
            <Icon name="warning" size={14} />
          </span>
        )}
      </button>
      <div className={`tl-track ${scale}`} style={{ width }}>
        {point ? (
          <button
            className={`tl-diamond status-${status} ${overdue ? 'overdue' : ''}`}
            style={{ left: left + (scale === 'week' ? 17 : 5) }}
            onClick={() => onOpen(task.id)}
            title={title}
            aria-label={title}
          />
        ) : (
          <button
            className={`tl-bar status-${status} ${overdue ? 'overdue' : ''}`}
            style={{ left: left + 1, width: Math.max(barW - 2, 6) }}
            onClick={() => onOpen(task.id)}
            title={title}
            aria-label={title}
          >
            {barW > 110 && <span>{range}</span>}
          </button>
        )}
      </div>
    </div>
  );
}
