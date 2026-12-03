import { useCallback, useEffect, useMemo, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { isConfigured, supabase } from './lib/supabase.js';
import { useSession } from './hooks/useSession.js';
import { useTeamData } from './hooks/useTeamData.js';
import { usePresence } from './hooks/usePresence.js';
import { MOBILE_QUERY, useMediaQuery } from './hooks/useMediaQuery.js';
import { useToast } from './lib/toast.jsx';
import { useTheme } from './lib/theme.js';
import { pushUndo, undoLast, useUndoState } from './lib/undo.js';
import { analyse } from './lib/graph.js';
import Login from './components/Login.jsx';
import Header from './components/Header.jsx';
import BottomNav from './components/BottomNav.jsx';
import TaskTree from './components/TaskTree.jsx';
import TaskPanel from './components/TaskPanel.jsx';
import Timeline from './components/Timeline.jsx';
import MyTasks from './components/MyTasks.jsx';
import Discussion from './components/Discussion.jsx';
import ActivityFeed from './components/ActivityFeed.jsx';
import Team from './components/Team.jsx';
import BinDialog from './components/BinDialog.jsx';
import NewTaskDialog from './components/NewTaskDialog.jsx';

export default function App() {
  if (!isConfigured) {
    return (
      <div className="center-screen">
        <div className="card">
          <h1>Almost there</h1>
          <p>
            Copy <code>.env.example</code> to <code>.env.local</code>, fill in your Supabase URL and publishable key,
            then restart <code>npm run dev</code>.
          </p>
        </div>
      </div>
    );
  }
  return <SignedInGate />;
}

function SignedInGate() {
  const session = useSession();
  if (session === undefined) return <div className="center-screen muted">Loading…</div>;
  if (!session) return <Login />;
  return <Workspace session={session} />;
}

const seenKey = (id) => `task-tree-activity-seen-${id}`;

function Workspace({ session }) {
  const { data, error, refresh } = useTeamData(true);
  const toast = useToast();
  const theme = useTheme();
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const undoState = useUndoState();
  const [view, setView] = useState('tree');
  const [selectedId, setSelectedId] = useState(null);
  const [newTaskContext, setNewTaskContext] = useState(null);
  const [focus, setFocus] = useState(null); // { id, token } asks the canvas to centre on a task
  const [binOpen, setBinOpen] = useState(false);
  const [activityPerson, setActivityPerson] = useState('');
  const [hideDone, setHideDoneState] = useState(() => {
    try {
      return localStorage.getItem('task-tree-hide-done') === '1';
    } catch {
      return false;
    }
  });
  const setHideDone = useCallback((v) => {
    setHideDoneState(v);
    try {
      localStorage.setItem('task-tree-hide-done', v ? '1' : '0');
    } catch {
      /* private mode */
    }
  }, []);
  const [seenActivity, setSeenActivity] = useState(() => Number(localStorage.getItem(seenKey(session.user.id)) || 0));

  const me = data?.profiles.find((p) => p.id === session.user.id) ?? null;
  const presence = usePresence(me?.id);

  // Binned tasks (and lines touching them) are hidden everywhere except the bin.
  const team = useMemo(() => {
    if (!data) return null;
    const tasks = data.tasks.filter((t) => !t.deleted_at);
    const ids = new Set(tasks.map((t) => t.id));
    return {
      ...data,
      tasks,
      dependencies: data.dependencies.filter((d) => ids.has(d.prerequisite_id) && ids.has(d.dependent_id)),
      binned: data.tasks
        .filter((t) => t.deleted_at)
        .sort((a, b) => (b.deleted_at > a.deleted_at ? 1 : -1)),
    };
  }, [data]);

  const analysis = useMemo(() => (team ? analyse(team.tasks, team.dependencies) : new Map()), [team]);
  const profilesById = useMemo(() => new Map((data?.profiles ?? []).map((p) => [p.id, p])), [data]);

  const performUndo = useCallback(async () => {
    try {
      const label = await undoLast();
      if (label) toast(`Undone: ${label}`);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      refresh();
    }
  }, [refresh, toast]);

  /**
   * Run a database action, show a toast, and refresh. If opts.undo is given
   * (a function receiving the action's result), the action can be undone from
   * the toast, the header button or Ctrl+Z.
   */
  const run = useCallback(
    async (fn, successMessage, opts = {}) => {
      try {
        const result = await fn();
        if (opts.undo) {
          pushUndo(opts.undoLabel ?? successMessage ?? 'last change', () => opts.undo(result));
          toast(successMessage ?? 'Done', 'info', { label: 'Undo', onClick: performUndo });
        } else if (successMessage) {
          toast(successMessage);
        }
        return result;
      } catch (e) {
        toast(e.message, 'error');
        return undefined;
      } finally {
        refresh();
      }
    },
    [refresh, toast, performUndo],
  );

  // Ctrl+Z / Cmd+Z anywhere except while typing.
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return;
      const el = e.target;
      if (el.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      performUndo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [performUndo]);

  // Activity you haven't seen yet (by other people).
  const latestActivityId = data?.activity?.[0]?.id ?? 0;
  useEffect(() => {
    if (view === 'activity' && latestActivityId > seenActivity) {
      setSeenActivity(latestActivityId);
      localStorage.setItem(seenKey(session.user.id), String(latestActivityId));
    }
  }, [view, latestActivityId, seenActivity, session.user.id]);

  const openTask = useCallback(
    (id) => {
      setView((v) => (v === 'tree' || v === 'timeline' ? v : 'tree'));
      setSelectedId(id);
      setFocus({ id, token: Date.now() });
    },
    [],
  );

  const showPersonActivity = useCallback((userId) => {
    setActivityPerson(userId);
    setView('activity');
  }, []);

  if (error && !data) {
    return (
      <div className="center-screen">
        <div className="card">
          <h1>Couldn't load the task tree</h1>
          <p className="muted">{error}</p>
          <button onClick={() => refresh()}>Try again</button>
        </div>
      </div>
    );
  }
  if (!data) return <div className="center-screen muted">Loading tasks…</div>;

  if (!me) {
    return (
      <div className="center-screen">
        <div className="card">
          <h1>No access yet</h1>
          <p className="muted">
            You're signed in as {session.user.email}, but that email isn't on the team's access list. Ask an admin to
            add you.
          </p>
          <button onClick={() => supabase.auth.signOut()}>Sign out</button>
        </div>
      </div>
    );
  }

  const selectedTask = team.tasks.find((t) => t.id === selectedId) ?? null;
  const counts = {
    mine: team.task_assignees.filter(
      (a) => a.user_id === me.id && analysis.get(a.task_id)?.status === 'ready',
    ).length,
    activity: data.activity.filter((a) => a.id > seenActivity && a.actor_id !== me.id).length,
  };
  const withPanel = view === 'tree' || view === 'timeline';

  const panel = selectedTask && withPanel && (
    <TaskPanel
      key={selectedTask.id}
      task={selectedTask}
      data={team}
      analysis={analysis}
      profilesById={profilesById}
      presence={presence}
      me={me}
      mobile={isMobile}
      onSelect={openTask}
      onClose={() => setSelectedId(null)}
      onNewTask={setNewTaskContext}
      run={run}
    />
  );

  return (
    <div className={`app ${isMobile ? 'is-mobile' : ''}`}>
      <Header
        me={me}
        view={view}
        onView={setView}
        counts={counts}
        presence={presence}
        profiles={data.profiles}
        theme={theme}
        undo={{ next: undoState.next, run: performUndo }}
        isMobile={isMobile}
        run={run}
      />

      <main className="main">
        {view === 'tree' && (
          <div className={`work-layout ${panel ? 'with-panel' : ''}`}>
            <ReactFlowProvider>
              <TaskTree
                data={team}
                analysis={analysis}
                profilesById={profilesById}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onNewTask={setNewTaskContext}
                onOpenBin={() => setBinOpen(true)}
                focus={focus}
                isMobile={isMobile}
                theme={theme.theme}
                hideDone={hideDone}
                onHideDone={setHideDone}
                run={run}
              />
            </ReactFlowProvider>
            {panel}
          </div>
        )}

        {view === 'timeline' && (
          <div className={`work-layout ${panel ? 'with-panel' : ''}`}>
            <Timeline
              data={team}
              analysis={analysis}
              selectedId={selectedId}
              onOpen={openTask}
              hideDone={hideDone}
              onHideDone={setHideDone}
            />
            {panel}
          </div>
        )}

        {view === 'mine' && (
          <MyTasks data={team} analysis={analysis} profilesById={profilesById} me={me} onOpen={openTask} run={run} />
        )}

        {view === 'chat' && (
          <div className="page chat-page">
            <div className="page-inner">
              <h1>Team channel</h1>
              <p className="muted">For anything that isn't about one task. Task discussions live on each task.</p>
              <Discussion taskId={null} profilesById={profilesById} me={me} presence={presence} />
            </div>
          </div>
        )}

        {view === 'activity' && (
          <ActivityFeed
            activity={data.activity}
            data={team}
            allTasks={data.tasks}
            profilesById={profilesById}
            me={me}
            person={activityPerson}
            onPerson={setActivityPerson}
            onOpen={openTask}
            presence={presence}
          />
        )}

        {view === 'team' && (
          <Team
            profiles={data.profiles}
            data={team}
            analysis={analysis}
            presence={presence}
            me={me}
            onShowActivity={showPersonActivity}
            run={run}
          />
        )}
      </main>

      {isMobile && <BottomNav view={view} onView={setView} counts={counts} />}

      {newTaskContext && (
        <NewTaskDialog
          context={newTaskContext}
          data={team}
          onClose={() => setNewTaskContext(null)}
          onCreated={(task) => {
            setNewTaskContext(null);
            openTask(task.id);
          }}
          run={run}
        />
      )}

      {binOpen && (
        <BinDialog
          binned={team.binned}
          profilesById={profilesById}
          me={me}
          onClose={() => setBinOpen(false)}
          onRestored={(id) => openTask(id)}
          run={run}
        />
      )}
    </div>
  );
}
