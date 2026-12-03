import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import TaskNode from './TaskNode.jsx';
import DependencyEdge from './DependencyEdge.jsx';
import Icon from './Icons.jsx';
import { NODE_H, NODE_W, tidyLayout, wouldCreateCycle } from '../lib/graph.js';
import { addDependency, moveTasks, removeDependency } from '../lib/actions.js';
import { themeColor } from '../lib/theme.js';
import { useToast } from '../lib/toast.jsx';

const nodeTypes = { task: TaskNode };
const edgeTypes = { dependency: DependencyEdge };
// Leave room for the filter bar (top), zoom buttons (left) and mini-map (right).
const FIT = { padding: { top: '76px', right: '232px', bottom: '36px', left: '60px' }, duration: 300 };
// On phones, don't zoom out so far that cards are unreadable; centre instead and let people pan.
const FIT_MOBILE = { padding: 0.1, duration: 300, minZoom: 0.55 };

export default function TaskTree({
  data,
  analysis,
  profilesById,
  selectedId,
  onSelect,
  onNewTask,
  onOpenBin,
  focus,
  isMobile,
  theme,
  hideDone,
  onHideDone,
  run,
}) {
  const toast = useToast();
  const { screenToFlowPosition, setCenter, fitView, getViewport } = useReactFlow();
  const wrapper = useRef(null);
  const dragging = useRef(new Set());
  const dragStart = useRef(new Map());
  const [selectedEdge, setSelectedEdge] = useState(null);
  const [filter, setFilter] = useState('all');
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = wrapper.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([entry]) => {
      const { width: w, height: h } = entry.contentRect;
      setSize({ width: Math.round(w), height: Math.round(h) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Colours for SVG bits that can't read CSS variables (arrowheads).
  const colours = useMemo(
    () => ({ edge: themeColor('--edge'), active: themeColor('--edge-active') }),
    // Re-read when the theme changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [theme],
  );

  const assigneesByTask = useMemo(() => {
    const map = new Map();
    for (const a of data.task_assignees) {
      const p = profilesById.get(a.user_id);
      if (!p) continue;
      if (!map.has(a.task_id)) map.set(a.task_id, []);
      map.get(a.task_id).push(p);
    }
    return map;
  }, [data.task_assignees, profilesById]);

  const titleOf = useCallback((id) => data.tasks.find((t) => t.id === id)?.title ?? 'task', [data.tasks]);

  const onInsert = useCallback(
    (prerequisiteId, dependentId) => onNewTask({ mode: 'insert', prerequisiteId, dependentId }),
    [onNewTask],
  );

  const onRemove = useCallback(
    (prerequisiteId, dependentId) => {
      setSelectedEdge(null);
      run(() => removeDependency(prerequisiteId, dependentId), 'Dependency removed.', {
        undoLabel: `remove line "${titleOf(prerequisiteId)}" → "${titleOf(dependentId)}"`,
        undo: () => addDependency(prerequisiteId, dependentId),
      });
    },
    [run, titleOf],
  );

  // Nodes live in local state so dragging is smooth; they're re-synced from the
  // database whenever it changes, except for whatever is being dragged right now.
  const [nodes, setNodes, onNodesChange] = useNodesState([]);

  // "Hide done" removes completed tasks (and their lines) from the canvas.
  const visibleTasks = useMemo(
    () => (hideDone ? data.tasks.filter((t) => !t.completed_at) : data.tasks),
    [data.tasks, hideDone],
  );
  const visibleDeps = useMemo(() => {
    if (!hideDone) return data.dependencies;
    const ids = new Set(visibleTasks.map((t) => t.id));
    return data.dependencies.filter((d) => ids.has(d.prerequisite_id) && ids.has(d.dependent_id));
  }, [data.dependencies, visibleTasks, hideDone]);

  useEffect(() => {
    if (hideDone && filter === 'done') setFilter('all');
  }, [hideDone, filter]);

  useEffect(() => {
    setNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      return visibleTasks.map((task) => {
        const id = String(task.id);
        const old = prevById.get(id);
        const info = analysis.get(task.id);
        const dimmed = filter === 'key' ? !task.flagged : filter !== 'all' && info?.status !== filter;
        return {
          id,
          type: 'task',
          position: old && dragging.current.has(id) ? old.position : { x: task.x, y: task.y },
          selected: task.id === selectedId,
          className: dimmed ? 'dimmed' : '',
          width: NODE_W,
          height: NODE_H,
          data: {
            task,
            status: info?.status ?? 'ready',
            assignees: assigneesByTask.get(task.id) ?? [],
            onAdd: onNewTask,
          },
        };
      });
    });
  }, [visibleTasks, analysis, assigneesByTask, selectedId, filter, onNewTask, setNodes]);

  const edges = useMemo(
    () =>
      visibleDeps.map((d) => {
        const id = `${d.prerequisite_id}-${d.dependent_id}`;
        const highlighted = d.prerequisite_id === selectedId || d.dependent_id === selectedId;
        const colour = highlighted ? colours.active : colours.edge;
        return {
          id,
          type: 'dependency',
          source: String(d.prerequisite_id),
          target: String(d.dependent_id),
          selected: id === selectedEdge,
          markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 18, height: 18 },
          style: { stroke: highlighted ? 'var(--edge-active)' : 'var(--edge)', strokeWidth: highlighted ? 2.5 : 1.75 },
          data: { prerequisiteId: d.prerequisite_id, dependentId: d.dependent_id, highlighted, onInsert, onRemove },
        };
      }),
    [visibleDeps, selectedId, selectedEdge, colours, onInsert, onRemove],
  );

  // Centre on a task when asked (opened from elsewhere, or just created).
  useEffect(() => {
    if (!focus) return;
    const t = data.tasks.find((x) => x.id === focus.id);
    if (t) setCenter(t.x + NODE_W / 2, t.y + NODE_H / 2, { zoom: Math.max(getViewport().zoom, 0.9), duration: 400 });
    // Only when a new focus request arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  // Auto-centre: if the selected task ends up out of view (e.g. the side panel
  // opened and the canvas got narrower), glide it back into view.
  useEffect(() => {
    if (selectedId == null || !width || isMobile) return;
    const t = data.tasks.find((x) => x.id === selectedId);
    if (!t) return;
    const { x, y, zoom } = getViewport();
    const left = t.x * zoom + x;
    const top = t.y * zoom + y;
    const margin = 24;
    const minimap = 232; // keep clear of the mini-map in the bottom-right corner
    const out =
      left < margin + 40 ||
      top < margin + 50 ||
      left + NODE_W * zoom > width - minimap ||
      top + NODE_H * zoom > height - margin;
    if (out) setCenter(t.x + NODE_W / 2, t.y + NODE_H / 2, { zoom, duration: 300 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, width]);

  // Re-fit when the canvas changes size a lot (phone rotated, window resized).
  const lastSize = useRef(null);
  useEffect(() => {
    if (!width || !height) return;
    const prev = lastSize.current;
    lastSize.current = { width, height };
    if (prev && (Math.abs(prev.width - width) > 200 || Math.abs(prev.height - height) > 200) && selectedId == null) {
      fitView(isMobile ? FIT_MOBILE : FIT);
    }
  }, [width, height, fitView, selectedId, isMobile]);

  const onConnect = useCallback(
    ({ source, target }) => {
      const prerequisiteId = Number(source);
      const dependentId = Number(target);
      if (wouldCreateCycle(data.dependencies, prerequisiteId, dependentId)) {
        toast('That would create a loop: those tasks would wait on each other.', 'error');
        return;
      }
      if (data.dependencies.some((d) => d.prerequisite_id === prerequisiteId && d.dependent_id === dependentId)) {
        toast('That dependency already exists.', 'error');
        return;
      }
      run(() => addDependency(prerequisiteId, dependentId), 'Dependency added.', {
        undoLabel: `connect "${titleOf(prerequisiteId)}" → "${titleOf(dependentId)}"`,
        undo: () => removeDependency(prerequisiteId, dependentId),
      });
    },
    [data.dependencies, run, toast, titleOf],
  );

  const onNodeDragStart = useCallback(
    (_e, _node, dragged) => {
      for (const n of dragged) {
        dragging.current.add(n.id);
        const t = data.tasks.find((x) => String(x.id) === n.id);
        if (t) dragStart.current.set(n.id, { id: t.id, x: t.x, y: t.y });
      }
    },
    [data.tasks],
  );

  const onNodeDragStop = useCallback(
    (_e, _node, dragged) => {
      const moves = dragged
        .map((n) => ({ id: Number(n.id), x: n.position.x, y: n.position.y }))
        .filter((m) => {
          const t = data.tasks.find((x) => x.id === m.id);
          return t && (Math.round(t.x) !== Math.round(m.x) || Math.round(t.y) !== Math.round(m.y));
        });
      const before = moves.map((m) => dragStart.current.get(String(m.id))).filter(Boolean);
      const finish = () => {
        for (const n of dragged) {
          dragging.current.delete(n.id);
          dragStart.current.delete(n.id);
        }
      };
      if (!moves.length) return finish();
      run(() => moveTasks(moves), null, {
        undoLabel: moves.length === 1 ? `move "${titleOf(moves[0].id)}"` : `move ${moves.length} tasks`,
        undo: () => moveTasks(before),
      }).finally(finish);
      return undefined;
    },
    [data.tasks, run, titleOf],
  );

  async function tidy() {
    const before = data.tasks.map((t) => ({ id: t.id, x: t.x, y: t.y }));
    const after = tidyLayout(data.tasks, data.dependencies);
    const changed = after.filter((p) => {
      const t = data.tasks.find((x) => x.id === p.id);
      return Math.round(t.x) !== p.x || Math.round(t.y) !== p.y;
    });
    if (!changed.length) {
      fitView(isMobile ? FIT_MOBILE : FIT);
      return;
    }
    await run(() => moveTasks(changed), 'Tree tidied up.', {
      undoLabel: 'tidy up',
      undo: () => moveTasks(before.filter((b) => changed.some((c) => c.id === b.id))),
    });
    setTimeout(() => fitView(isMobile ? FIT_MOBILE : FIT), 150);
  }

  function newIndependentTask() {
    const rect = wrapper.current.getBoundingClientRect();
    const centre = screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    onNewTask({ mode: 'independent', position: { x: centre.x - NODE_W / 2, y: centre.y - NODE_H / 2 } });
  }

  const counts = useMemo(() => {
    const c = { ready: 0, blocked: 0, done: 0, key: 0 };
    for (const i of analysis.values()) c[i.status]++;
    c.key = data.tasks.filter((t) => t.flagged).length;
    return c;
  }, [analysis, data.tasks]);

  return (
    <div className="canvas" ref={wrapper}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_e, node) => {
          setSelectedEdge(null);
          onSelect(Number(node.id));
        }}
        onEdgeClick={(_e, edge) => setSelectedEdge(edge.id)}
        onPaneClick={() => {
          setSelectedEdge(null);
          onSelect(null);
        }}
        onConnect={onConnect}
        onNodeDragStart={onNodeDragStart}
        onNodeDragStop={onNodeDragStop}
        deleteKeyCode={null}
        snapToGrid
        snapGrid={[10, 10]}
        minZoom={0.15}
        maxZoom={1.75}
        fitView
        fitViewOptions={isMobile ? FIT_MOBILE : FIT}
        forceColorMode={theme === 'day' ? 'light' : 'dark'}
      >
        <Background gap={24} size={1.2} color="var(--dots)" />
        <Controls showInteractive={false} fitViewOptions={isMobile ? FIT_MOBILE : FIT} position="bottom-left" />
        {!isMobile && (
          <MiniMap
            pannable
            zoomable
            nodeClassName={(n) => `mm-${n.data?.status ?? 'ready'}`}
            maskColor="var(--minimap-mask)"
          />
        )}
        <Panel position="top-left" className="canvas-bar">
          <span className="canvas-title">Dependency tree</span>
          <div className="filters" role="group" aria-label="Highlight by status">
            {[
              ['all', 'All', visibleTasks.length],
              ['ready', 'Ready', counts.ready],
              ['blocked', 'Blocked', counts.blocked],
              ...(hideDone ? [] : [['done', 'Done', counts.done]]),
              ...(counts.key ? [['key', 'Key', counts.key]] : []),
            ].map(([key, label, n]) => (
              <button
                key={key}
                className={`filter ${filter === key ? 'active' : ''} f-${key}`}
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                {key === 'key' && <Icon name="flag" size={12} />}
                {label} <span className="filter-count">{n}</span>
              </button>
            ))}
          </div>
          <span className="bar-divider" aria-hidden="true" />
          <button
            className={`filter hide-done ${hideDone ? 'active' : ''}`}
            aria-pressed={hideDone}
            onClick={() => onHideDone(!hideDone)}
            title={hideDone ? 'Show completed tasks' : 'Hide completed tasks'}
          >
            <Icon name={hideDone ? 'eyeOff' : 'eye'} size={14} />
            {hideDone ? `${counts.done} done hidden` : 'Hide done'}
          </button>
        </Panel>
        <Panel position="top-right" className="canvas-actions">
          <button className="ghost-button" onClick={tidy} title="Arrange the tree neatly and centre it">
            <Icon name="tidy" size={16} />
            <span>Tidy up</span>
          </button>
          <button className="ghost-button" onClick={onOpenBin} title="Recycle bin">
            <Icon name="bin" size={16} />
            <span>Bin</span>
            {data.binned.length > 0 && <span className="count-pill">{data.binned.length}</span>}
          </button>
          {!isMobile && (
            <button className="primary" onClick={newIndependentTask}>
              <Icon name="plus" size={16} /> New task
            </button>
          )}
        </Panel>
      </ReactFlow>
      {isMobile && (
        <button className="fab primary" onClick={newIndependentTask} aria-label="New task">
          <Icon name="plus" size={24} />
        </button>
      )}
      {visibleTasks.length === 0 && data.tasks.length > 0 && (
        <div className="canvas-empty">
          <p>Every task is done.</p>
          <button onClick={() => onHideDone(false)}>Show completed tasks</button>
        </div>
      )}
      {data.tasks.length === 0 && (
        <div className="canvas-empty">
          <p>Start your tree by adding the first task.</p>
          <button className="primary" onClick={newIndependentTask}>
            New task
          </button>
        </div>
      )}
    </div>
  );
}
