# Task Tree

A shared dependency tree for team tasks. Members sign in, see what's assigned to
them and what's ready to start, set dates, mark tasks complete, attach links,
and discuss each task in its own thread (with pictures and videos). There's a
timeline, an activity feed, a team-wide channel, a recycle bin, undo, three
colour themes, and a phone layout.

**Stack:** React + Vite front end, [React Flow](https://reactflow.dev) for the
canvas, [Supabase](https://supabase.com) for the database, sign-in and live
updates. There's no server of your own to run: the site is static files, and
every rule is enforced in the database.

---

## Setup (about 30 minutes, once)

### 1. Create the Supabase project
1. Sign up at supabase.com and create a new project (the free tier is enough).
2. Open **SQL Editor** and run, in order:
   - `supabase/migrations/20261118000000_init.sql` (tables, rules, realtime)
   - `supabase/migrations/20261120000000_chat_attachments.sql` (pictures and files in chat)
   - `supabase/migrations/20261128000000_dates_activity_bin_team.sql` (dates, history,
     recycle bin, undo, team management, last seen)
   - `supabase/migrations/20261129000000_security_hardening.sql` (security fixes)
   - `supabase/migrations/20261202000000_owner_and_key_tasks.sql` (owner role, key tasks)
   - `supabase/seed.sql` (optional: the hydrotest tasks from the prototype)
3. Still in the SQL editor, put yourself on the access list as an admin.
   **Do this before signing in**, or sign-in will be refused:
   ```sql
   insert into allowed_emails (email, role) values ('you@example.com', 'owner');
   ```
   Emails must be lowercase.

### 2. Turn on Google sign-in
1. In Google Cloud Console, create an OAuth client ID of type **Web application**.
2. Under **Authorized redirect URIs**, paste the callback URL shown on
   Supabase → **Authentication → Sign In / Providers → Google**
   (it looks like `https://<project-ref>.supabase.co/auth/v1/callback`).
3. Paste the Google client ID and secret into that Supabase page and enable it.
4. In Supabase → **Authentication → URL Configuration**, set **Site URL** to your
   live site, and add `http://localhost:5173` to **Redirect URLs** for local work.

Email sign-in links work out of the box as a fallback, but Supabase's built-in
email sender is heavily rate-limited, so treat Google as the main way in.
Set up custom SMTP later if you need email links for many people.

### 3. Run it locally
```bash
cp .env.example .env.local     # then fill in URL + publishable key
npm install
npm run dev                    # http://localhost:5173
```

### 4. Deploy
1. Push this folder to a GitHub repo.
2. Import it on Vercel, Netlify or Cloudflare Pages (framework: Vite, build:
   `npm run build`, output: `dist`).
3. Add the two `VITE_SUPABASE_*` environment variables in the host's settings.
4. Add the live URL to Supabase **Site URL** / **Redirect URLs** and to Google's
   **Authorized JavaScript origins**.

Every push to `main` then redeploys automatically.

---

## Managing the team

Use the **Team** page in the app. Admins invite people (as member, lead or
admin), change roles and remove people; leads can invite members. Invited
people sign in with Google using that email. **Copy invite** gives you a
message to send them.

The very first admin still has to be added in the SQL editor (setup step 1.3).

## Who can do what

All enforced in the database, so they hold even if someone bypasses the site.

| Action | Member | Lead | Admin | Owner |
|---|---|---|---|---|
| See tasks, links, discussions, activity | ✓ | ✓ | ✓ | ✓ |
| Create, edit, date, move and connect tasks | ✓ | ✓ | ✓ | ✓ |
| Assign / unassign **themselves** | ✓ | ✓ | ✓ | ✓ |
| Assign / unassign **anyone** | | ✓ | ✓ | ✓ |
| Mark complete / reopen | If assigned, or nobody is | ✓ | ✓ | ✓ |
| Move a task to the bin / restore it | Tasks they created | ✓ | ✓ | ✓ |
| Delete a task for good (from the bin) | | ✓ | ✓ | ✓ |
| Remove a link, message or uploaded file | Their own | Any | Any | Any |
| Invite people | | Members | Members, leads, admins | Members, leads, admins |
| Flag key tasks | | | ✓ | ✓ |
| Change roles, remove people | | | ✓ (not the owner) | ✓ |
| Hand over ownership | | | | ✓ |

There is always exactly one **owner**. Nobody, not even an admin, can remove
the owner or change their role. The owner can hand ownership to someone else
(Team page → **Make owner**), which turns the old owner into an admin.

Other guarantees:
- Only emails on `allowed_emails` can create an account. Anyone else can't
  read anything, even with the site's key.
- Loops in the tree are refused (a task can't end up waiting on itself).
- Who completed a task, and when, is stamped by the server and can't be faked.
- Task numbers are never reused after a delete.
- Inserting a task on a line is one transaction: it can't half-happen.
- Chat files are private: viewing one needs a signed link that expires, and
  people can only attach files they uploaded themselves.
- Reopening a task also reopens the completed tasks that depend on it, all the
  way up, and the history notes why. Undo restores them, including who
  originally completed each one.
- Undo for complete/reopen only works on your own change, within 30 minutes,
  and only if nobody changed the task since.
- History can't be edited by anyone: only the database writes it.

---

## Security

**The short version:** the website's code is public by nature. Anyone can open
the browser's developer tools and change what runs on their screen. That's fine,
because none of the rules live in the website. Every permission is checked by
the database on every request, so a modified website can only do what that
person's role already allows.

What protects what:
- **Who gets in:** only emails on the invite list, and only after the email is
  confirmed (Google confirms it at sign-in). An account that isn't confirmed
  has no profile and can't see anything.
- **Roles:** stored in the database and changeable only through admin-only
  functions. Nobody can edit their own role, and the last admin can't demote
  themselves.
- **Records:** who created, completed or binned a task, who wrote a message and
  who uploaded a file are all stamped by the database and can't be faked.
  History can't be edited or deleted, even by admins.
- **Files:** in a private bucket. The files themselves stay until their message
  is deleted; only the private *links* to them expire, after an hour (the app
  renews them automatically while you're looking). Web pages and SVGs can't be
  uploaded.
- **Live updates and "who's online":** private channels, members only.
- **The site itself:** security headers in `vercel.json` stop it being embedded
  in other sites and stop it loading scripts from anywhere else.
- **Tests:** `npm run test:db` runs 154 checks, including attempts to promote
  yourself, forge records, read data as an outsider and abuse every admin
  function.

### Run the self-check

Paste `supabase/security_check.sql` into the Supabase SQL editor and run it.
A healthy project returns **one row**: `OK. Owner: … · Admins: …`. Any row starting with
`PROBLEM` names what to fix. Run it again after any database change.

### Settings to check once

| Where | Setting | Should be |
|---|---|---|
| Supabase → Authentication → Sign In / Providers → Email | Confirm email | **On** |
| Supabase → Realtime → Settings | Allow public access | **Off** |
| Supabase → Storage → chat-uploads | Public bucket | **Off** |
| GitHub → your repo → Settings | Visibility | **Private** |
| Google, GitHub, Supabase and Vercel accounts | Two-factor sign-in | **On** for everyone with access |

### The real risks are accounts, not code

- Anyone who can sign in to the **Supabase dashboard** can read and change
  everything. Keep that to one or two people, with two-factor on.
- Anyone who can **push to the GitHub repo** or edit the **Vercel project** can
  change the site everyone loads. They still can't bypass the database rules,
  but they could change what people see. Keep collaborators to people you trust.
- The **secret key** (`sb_secret_…`) and Google **client secret** must never go
  in the code, a chat or a screenshot. Only the publishable key belongs in
  `.env.local` and Vercel. If one leaks, rotate it in its dashboard.
- **Admin Google accounts** are the keys to the team. Turn on two-factor.

---

## How to use it

**Tree**
- **Click a task** to open its panel: Overview (status, dates, assignees, what
  it waits on and unlocks, links, details), Discussion and History.
- **↑ Next task / ↓ Prerequisite** next to the selected task add a connected task.
- **Drag from a task's top dot to another task's bottom dot** to say "the first
  must be done before the second". The arrow points to the task it unlocks.
- **Click a line** (or select a task) to show **+** (insert a task in the middle)
  and **×** (remove the dependency).
- **Tidy up** arranges the whole tree: separate groups side by side, each task
  under what it unlocks, as few crossing lines as possible, and room left for
  lines that skip a row. It can be undone.
- **Hide done** removes completed tasks (and their lines) from the tree and the
  timeline. It remembers your choice.
- **Key** filter highlights tasks an admin has flagged as key. Admins flag a task
  from its panel (**Flag as key task**); everyone sees the gold **Key** badge.
- **Bin** opens the recycle bin. The ⛶ button bottom-left re-centres the view.
- **Ready / Blocked / Done** filters highlight tasks by status. Due dates show on
  each card; red means overdue.

**Everything else**
- **Undo** (top bar, or Ctrl+Z / Cmd+Z, or the Undo button on a notification)
  reverses your last change: moves, tidy, new tasks, lines, completing,
  reopening, dates, edits, assignments, links and binning.
- **Timeline** shows every task with dates on one timeline, in date order,
  with a line for today. Arrows run from each task to the tasks that depend on
  it; a **dashed red** arrow means a task is scheduled to start before what it
  waits on is due. Hover or select a task to highlight its arrows. Switch
  between Days and Weeks, or turn on **Group by workstream**.
- **My tasks** lists your work soonest-due first, plus unassigned tasks that are
  ready for someone to pick up.
- **Activity** is the team's history. Filter it by person or to your own tasks;
  the badge counts what's new since you last looked.
- **Team** shows who's online (green), away (yellow) or when they were last seen,
  and each person's status line. Set yours from the menu under your name.
- **Pictures and videos in chat:** click **Attach**, drag files onto a
  discussion, or paste a screenshot. Up to 10 files per message, 20 MB each.
  Big photos are shrunk before upload. Click a picture to see it full size.
  Files stay until the message is deleted. For privacy, links to them only work
  inside the app and expire after an hour, so share the task, not a file link.
- **Themes:** Night shift, Daylight or Graphite, from the menu under your name.
  "Match device" follows your phone or computer's light/dark setting.
- **On phones** the views move to a bar along the bottom, and a task opens full
  screen with a Back button.

---

## Project layout

```
supabase/
  migrations/             Tables, row-level security, triggers, functions, realtime
  seed.sql                Hydrotest starter tasks
  security_check.sql      Self-check to run in the Supabase SQL editor
  tests/schema.test.mjs   154 tests of every rule (npm run test:db)
src/
  App.jsx                 Sign-in gate, views, undo, shared state
  styles.css              All styling; the three themes are at the top
  lib/
    supabase.js           Supabase client
    actions.js            Every database write, with readable errors
    attachments.js        Upload, shrink, sign and download chat files
    graph.js              Status, cycle check, placement, tidy layout, cascade
    dates.js              Calendar dates, due labels, "3h ago"
    activity.js           Turns history rows into sentences
    undo.js               Undo stack
    confirm.jsx           In-app confirmation dialogs
    roles.js              Member / lead / admin / owner helpers
    theme.js              Theme choice
    toast.jsx             Notifications (with Undo button)
  hooks/
    useSession.js         Signed-in user
    useTeamData.js        Loads all data and keeps it live via Realtime
    usePresence.js        Who's online, and "last seen"
    useMediaQuery.js      Phone vs desktop layout
  components/
    Header.jsx, BottomNav.jsx  Navigation, online people, account menu
    TaskTree.jsx          React Flow canvas
    TaskNode.jsx          A task card
    DependencyEdge.jsx    A line with + / × buttons
    TaskPanel.jsx         Task panel (Overview, Discussion, History)
    Timeline.jsx          Timeline view
    MyTasks.jsx           Personal view
    ActivityFeed.jsx      Team history
    Team.jsx              Members, invites, roles
    BinDialog.jsx         Recycle bin
    Discussion.jsx        Live message thread (per task or team-wide)
    Attachments.jsx       Pictures, file chips, upload previews, full-size viewer
    NewTaskDialog.jsx     Create / insert task
    Icons.jsx, Login.jsx
```

## Changing the database

Write a new file in `supabase/migrations/` (never edit one that's already been
run), add a test to `supabase/tests/schema.test.mjs`, run `npm run test:db`,
then run the migration in the SQL editor.

Any new table must have row-level security turned on with policies, or it will
either be wide open or invisible. Copy the pattern from the existing tables,
then run `supabase/security_check.sql` to confirm nothing is exposed.

## Ideas for next

- Notifications (email or push) when a task you're assigned to becomes ready
- Drag timeline bars to reschedule
- "Critical path" highlight on the chain that decides the final date
- Auto-empty the bin after 30 days (Supabase's pg_cron extension)
- Multiple trees (one per test campaign), each with its own canvas
- Link the "Test-readiness authorization" gate to the future SOP/checklist tool
