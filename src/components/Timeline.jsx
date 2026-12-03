import { useEffect, useMemo, useRef, useState } from 'react';
import { STATUS_LABEL } from '../lib/graph.js';
import { addDays, daysBetween, dueInfo, formatDate, parseDate, todayDate } from '../lib/dates.js';
import { MOBILE_QUERY, useMediaQuery } from '../hooks/useMediaQuery.js';
import Icon from './Icons.jsx';

const SCALES = {
  week: { label: 'Days', dayW: 34 },
  month: { label: 'Weeks', dayW: 10 },
};
const ROW_H = 40;
const GROUP_H = 34;
const BAR_TOP = 9;
const BAR_H = 22;

/** Monday on or before the date. */
function startOfWeek(d) {
  const day = (d.getDay() + 6) % 7;
  return addDays(d, -day);
}

export default function Timeline({ data, analysis, selectedId, onOpen, hideDone, onHideDone }) {
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [scale, setScale] = useState('week');
  const [grouped, setGrouped] = useState(false);
  const [hovered, setHovered] = useState(null);
  const scroller = useRef(null);
  const labelW = isMobile ? 132 : 260;
  const { dayW } = SCALES[scale];
  const today = todayDate();

  const model = useMemo(() => {
    const byId = new Map(data.tasks.map((t) => [t.id, t]));
    const shown = hideDone ? data.tasks.filter((t) => !t.completed_at) : data.tasks;
    const items = [];
    const unscheduled = [];
    for (const t of shown) {
      if (!t.start_date && !t.due_date) {
        unscheduled.push(t);
        continue;
      }
      const start = parseDate(t.start_date || t.due_date);
      const end = parseDate(t.due_date || t.start_date);
      const prereqs = (analysis.get(t.id)?.prerequisites ?? []).map((id) => byId.get(id)).filter(Boolean);
      const warnings = t.completed_at
        ? []
        : prereqs
            .filter((p) => p.due_date && !p.completed_at && parseDate(p.due_date) > start)
            .map((p) => `Starts before "${p.title}" is due (${formatDate(p.due_date)})`);
      const waitingOnUnscheduled = prereqs.filter((p) => !p.start_date && !p.due_date && !p.completed_at).map((p) => p.title);
      items.push({ task: t, start, end, point: !t.start_date || !t.due_date, warnings, waitingOnUnscheduled });
    }
    if (!items.length) return { items, unscheduled, rows: [], height: 0 };

    const min = new Date(Math.min(today, ...items.map((i) => i.start)));
    const max = new Date(Math.max(today, ...items.map((i) => i.end)));
    const rangeStart = startOfWeek(addDays(min, -3));
    const rangeEnd = addDays(max, 14);
    const days = daysBetween(rangeStart, rangeEnd) + 1;

    // Order: by start date, then by finish, then so a prerequisite comes before
    // what it unlocks when dates tie.
    const depth = new Map();
    const depthOf = (id, seen = new Set()) => {
      if (depth.has(id)) return depth.get(id);
      if (seen.has(id)) return 0;
      seen.add(id);
      const ps = analysis.get(id)?.prerequisites ?? [];
      const d = ps.length ? 1 + Math.max(...ps.map((p) => depthOf(p, seen))) : 0;
      depth.set(id, d);
      return d;
    };
    const byDate = (a, b) => a.start - b.start || a.end - b.end || depthOf(a.task.id) - depthOf(b.task.id) || a.task.id - b.task.id;

    // Lay out rows (with optional workstream headings) and remember where each task sits.
    const rows = [];
    let y = 0;
    const addTasks = (list) => {
      for (const item of list.sort(byDate)) {
        rows.push({ kind: 'task', item, y });
        y += ROW_H;
      }
    };
    if (grouped) {
      const groups = new Map();
      for (const i of items) {
        const key = i.task.workstream || 'No workstream';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(i);
      }
      [...groups.entries()]
        .sort(([a], [b]) => (a === 'No workstream') - (b === 'No workstream') || a.localeCompare(b))
        .forEach(([name, list]) => {
          rows.push({ kind: 'group', name, count: list.length, y });
          y += GROUP_H;
          addTasks(list);
        });
    } else {
      addTasks(items);
    }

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
    return { items, unscheduled, rows, height: y, rangeStart, days, months, ticks };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.tasks, analysis, scale, grouped, hideDone]);

  const width = (model.days ?? 0) * dayW;
  const xOf = (date) => daysBetween(model.rangeStart, date) * dayW;
  const todayX = model.rangeStart ? xOf(today) + dayW / 2 : 0;

  // Geometry of each bar, for drawing the arrows.
  const geometry = useMemo(() => {
    const g = new Map();
    for (const row of model.rows) {
      if (row.kind !== 'task') continue;
      const { item } = row;
      const left = xOf(item.start);
      const right = xOf(item.end) + dayW;
      const mid = row.y + ROW_H / 2;
      g.set(item.task.id, item.point ? { x1: left + dayW / 2, x2: left + dayW / 2, y: mid, item } : { x1: left, x2: right, y: mid, item });
    }
    return g;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, dayW]);

  // Arrows: prerequisite finish -> dependent start.
  const focus = hovered ?? selectedId;
  const arrows = useMemo(() => {
    const list = [];
    for (const d of data.dependencies) {
      const from = geometry.get(d.prerequisite_id);
      const to = geometry.get(d.dependent_id);
      if (!from || !to) continue;
      // Too early: the dependent is scheduled to start on or before the day its
      // prerequisite is due (ignored once either is done).
      const conflict = !to.item.task.completed_at && !from.item.task.completed_at && to.item.start <= from.item.end;
      list.push({ key: `${d.prerequisite_id}-${d.dependent_id}`, from, to, conflict, d });
    }
    return list;
  }, [data.dependencies, geometry]);

  function arrowPath({ from, to }) {
    const sx = from.x2 + (from.x2 === from.x1 ? 8 : 0);
    const ex = to.x1 - (to.x1 === to.x2 ? 9 : 0);
    const sy = from.y;
    const ey = to.y;
    const r = 5;
    const down = ey > sy ? 1 : -1;
    if (ex - sx >= 22) {
      // Room to go across: right, down/up, right.
      const mx = sx + 10;
      return `M ${sx} ${sy} H ${mx - r} Q ${mx} ${sy} ${mx} ${sy + down * r} V ${ey - down * r} Q ${mx} ${ey} ${mx + r} ${ey} H ${ex - 2}`;
    }
    // Dependent starts too early: loop back between the rows.
    const gutter = ey - down * (ROW_H / 2);
    const out = sx + 10;
    const back = ex - 12;
    return `M ${sx} ${sy} H ${out} V ${gutter} H ${back} V ${ey} H ${ex - 2}`;
  }

  function scrollToToday(smooth = true) {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ left: Math.max(0, todayX - (el.clientWidth - labelW) / 3), behavior: smooth ? 'smooth' : 'auto' });
  }

  useEffect(() => {
    scrollToToday(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scale, model.days, labelW]);

  const conflicts = arrows.filter((a) => a.conflict).length;
  const related = (a) => focus != null && (a.d.prerequisite_id === focus || a.d.dependent_id === focus);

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
        <span className="bar-divider" aria-hidden="true" />
        <button className={`filter ${grouped ? 'active' : ''}`} aria-pressed={grouped} onClick={() => setGrouped((g) => !g)}>
          Group by workstream
        </button>
        <button
          className={`filter ${hideDone ? 'active' : ''}`}
          aria-pressed={hideDone}
          onClick={() => onHideDone(!hideDone)}
        >
          <Icon name={hideDone ? 'eyeOff' : 'eye'} size={14} /> {hideDone ? 'Done hidden' : 'Hide done'}
        </button>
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
            <span><i className="lg-arrow" /> Depends on</span>
            {conflicts > 0 && <span className="lg-conflict-label"><i className="lg-arrow conflict" /> {conflicts} too early</span>}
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

            <div className="tl-body" style={{ height: model.height }}>
              {model.rows.map((row) =>
                row.kind === 'group' ? (
                  <div key={`g-${row.name}`} className="tl-group-row">
                    <div className="tl-group-label">
                      {row.name} <span className="muted">{row.count}</span>
                    </div>
                  </div>
                ) : (
                  <TimelineRow
                    key={row.item.task.id}
                    item={row.item}
                    status={analysis.get(row.item.task.id)?.status ?? 'ready'}
                    selected={row.item.task.id === selectedId}
                    dim={focus != null && row.item.task.id !== focus && !arrows.some((a) => related(a) && (a.d.prerequisite_id === row.item.task.id || a.d.dependent_id === row.item.task.id))}
                    left={xOf(row.item.start)}
                    barW={(daysBetween(row.item.start, row.item.end) + 1) * dayW}
                    width={width}
                    scale={scale}
                    dayW={dayW}
                    onOpen={onOpen}
                    onHover={setHovered}
                  />
                ),
              )}

              <svg
                className="tl-arrows"
                style={{ left: labelW, width, height: model.height }}
                width={width}
                height={model.height}
                aria-hidden="true"
              >
                <defs>
                  {['normal', 'active', 'conflict'].map((k) => (
                    <marker key={k} id={`tl-arrow-${k}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                      <path d="M0,0 L8,4 L0,8 z" className={`tl-arrowhead ${k}`} />
                    </marker>
                  ))}
                </defs>
                {arrows
                  .slice()
                  .sort((a, b) => Number(related(a)) - Number(related(b)) || Number(a.conflict) - Number(b.conflict))
                  .map((a) => {
                    const state = related(a) ? 'active' : a.conflict ? 'conflict' : 'normal';
                    const faded = focus != null && !related(a);
                    return (
                      <path
                        key={a.key}
                        d={arrowPath(a)}
                        className={`tl-arrow ${state} ${faded ? 'faded' : ''} ${a.conflict ? 'is-conflict' : ''}`}
                        markerEnd={`url(#tl-arrow-${state})`}
                      />
                    );
                  })}
              </svg>

              <div className="tl-today" style={{ left: labelW + todayX }} aria-hidden="true">
                <span>Today</span>
              </div>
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
                {t.flagged && <Icon name="flag" size={12} className="key-icon" />}
                {t.title}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function TimelineRow({ item, status, selected, dim, left, barW, width, scale, dayW, onOpen, onHover }) {
  const { task, point, warnings, waitingOnUnscheduled } = item;
  const due = dueInfo(task);
  const overdue = due.tone === 'overdue';
  const range = point
    ? formatDate(task.due_date || task.start_date)
    : `${formatDate(task.start_date)} – ${formatDate(task.due_date)}`;
  const notes = [
    ...warnings.map((w) => `⚠ ${w}`),
    ...(waitingOnUnscheduled.length ? [`Waits on unscheduled: ${waitingOnUnscheduled.join(', ')}`] : []),
  ];
  const title = `${task.flagged ? '★ Key task\n' : ''}${task.title}\n${STATUS_LABEL[status]} · ${range}${
    overdue ? ` · ${due.label}` : ''
  }${notes.length ? `\n${notes.join('\n')}` : ''}`;
  const hover = {
    onMouseEnter: () => onHover(task.id),
    onMouseLeave: () => onHover(null),
    onFocus: () => onHover(task.id),
    onBlur: () => onHover(null),
  };

  return (
    <div className={`tl-row ${selected ? 'selected' : ''} ${dim ? 'dim' : ''}`}>
      <button className="tl-label" onClick={() => onOpen(task.id)} title={title} {...hover}>
        <span className={`dot ${status}`} />
        {task.flagged && <Icon name="flag" size={13} className="key-icon" />}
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
            className={`tl-diamond status-${status} ${overdue ? 'overdue' : ''} ${task.flagged ? 'is-key' : ''}`}
            style={{ left: left + dayW / 2 }}
            onClick={() => onOpen(task.id)}
            title={title}
            aria-label={title}
            {...hover}
          />
        ) : (
          <button
            className={`tl-bar status-${status} ${overdue ? 'overdue' : ''} ${task.flagged ? 'is-key' : ''}`}
            style={{ left: left + 1, width: Math.max(barW - 2, 6), top: BAR_TOP, height: BAR_H }}
            onClick={() => onOpen(task.id)}
            title={title}
            aria-label={title}
            {...hover}
          >
            {barW > 110 && <span>{range}</span>}
          </button>
        )}
      </div>
    </div>
  );
}
