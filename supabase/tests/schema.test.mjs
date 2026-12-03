// Database tests: runs the migration + seed in an in-memory Postgres (PGlite) with
// Supabase's auth pieces stubbed, then checks every access rule.
// Run with: npm run test:db
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../..', import.meta.url));
const migration = readFileSync(`${root}/supabase/migrations/20261118000000_init.sql`, 'utf8');
const attachmentsMigration = readFileSync(`${root}/supabase/migrations/20261120000000_chat_attachments.sql`, 'utf8');
const teamMigration = readFileSync(`${root}/supabase/migrations/20261128000000_dates_activity_bin_team.sql`, 'utf8');
const hardening = readFileSync(`${root}/supabase/migrations/20261129000000_security_hardening.sql`, 'utf8');
const ownerMigration = readFileSync(`${root}/supabase/migrations/20261202000000_owner_and_key_tasks.sql`, 'utf8');
const securityCheck = readFileSync(`${root}/supabase/security_check.sql`, 'utf8');
const seed = readFileSync(`${root}/supabase/seed.sql`, 'utf8');

const db = new PGlite();

// Minimal stand-ins for what Supabase provides.
await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}', email_confirmed_at timestamptz default now());
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to authenticated, anon;
  grant execute on function auth.uid() to authenticated, anon;
  create publication supabase_realtime;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner_id text default auth.uid()::text);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  grant usage on schema storage to authenticated, anon;
  grant all on storage.objects to authenticated;
  grant select on storage.buckets to authenticated;
  create schema realtime;
  create table realtime.messages (id bigint generated always as identity primary key, topic text, extension text, payload jsonb);
  alter table realtime.messages enable row level security;
  create function realtime.topic() returns text language sql stable as $$ select current_setting('realtime.topic', true) $$;
  grant usage on schema realtime to authenticated, anon;
  grant select, insert on realtime.messages to authenticated, anon;
  grant usage on schema public to authenticated, anon;
  alter default privileges in schema public grant all on tables to authenticated, anon;
  alter default privileges in schema public grant all on sequences to authenticated, anon;
`);

await db.exec(migration);
await db.exec(attachmentsMigration);
await db.exec(teamMigration);
await db.exec(hardening);
await db.exec(seed);

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };

async function expectError(name, fn, match) {
  try { await fn(); ok(name, false, '(no error raised)'); }
  catch (e) { ok(name, !match || e.message.includes(match), e.message); }
}

// Run SQL as a signed-in user, inside a transaction, like PostgREST does.
async function as(userId, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId ?? '']);
    await tx.query('set local role authenticated');
    return tx.query(sql, params);
  });
}

// --- seed ---
const counts = (await db.query(`select (select count(*) from tasks) t, (select count(*) from dependencies) d`)).rows[0];
ok('seed: 12 tasks, 11 dependencies', Number(counts.t) === 12 && Number(counts.d) === 11, JSON.stringify(counts));

// --- sign-up gate ---
await db.exec(`insert into allowed_emails (email, role) values ('lead@example.com','lead'), ('a@example.com','member'), ('b@example.com','member'), ('admin@example.com','admin')`);
await expectError('sign-up rejected when not on access list',
  () => db.query(`insert into auth.users (email) values ('stranger@gmail.com')`), 'access list');
const mk = async (email, name) => (await db.query(
  `insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [email, { full_name: name }])).rows[0].id;
const lead = await mk('Lead@Example.com', 'Lena Lead');
const a = await mk('a@example.com', 'Alex');
const b = await mk('b@example.com', 'Bo');
const prof = (await db.query(`select name, role, email from profiles where id = $1`, [lead])).rows[0];
ok('profile created with role, name, lowercased email', prof.role === 'lead' && prof.name === 'Lena Lead' && prof.email === 'lead@example.com', JSON.stringify(prof));

// --- read access ---
ok('member can read tasks', (await as(a, 'select * from tasks')).rows.length === 12);
ok('signed-out user sees nothing', (await as(null, 'select * from tasks')).rows.length === 0);
const outsiderId = '00000000-0000-0000-0000-000000000001';
ok('authenticated non-member sees nothing', (await as(outsiderId, 'select * from tasks')).rows.length === 0);
await expectError('anon role has no table access', () => db.transaction(async (tx) => {
  await tx.query('set local role anon'); await tx.query('select * from tasks');
}), 'permission denied');

// --- create_task RPC ---
const id = (title) => db.query(`select id from tasks where title = $1`, [title]).then(r => Number(r.rows[0].id));
const tank = await id('Tank assembled');
const created = (await as(a, `select * from create_task('Leak check tank', 'task', 1000, 800, $1, null)`, [tank])).rows[0];
ok('create_task stamps creator', created.created_by === a);
const dep = await db.query(`select 1 from dependencies where prerequisite_id = $1 and dependent_id = $2`, [created.id, tank]);
ok('create_task wires prerequisite', dep.rows.length === 1);
await expectError('create_task rejects blank title', () => as(a, `select * from create_task('   ')`));

// --- cycles ---
const top = await id('Verification evidence accepted');
const bottom = await id('Waterloo pump suitability?');
await expectError('cycle refused (top -> bottom)',
  () => as(a, `insert into dependencies (prerequisite_id, dependent_id) values ($1, $2)`, [top, bottom]), 'loop');
await expectError('self dependency refused',
  () => as(a, `insert into dependencies (prerequisite_id, dependent_id) values ($1, $1)`, [top]), 'itself');
await expectError('duplicate dependency refused',
  () => as(a, `insert into dependencies (prerequisite_id, dependent_id) values ($1, $2)`, [created.id, tank]), 'duplicate');

// --- insert_task_between ---
const conduct = await id('Conduct hydrostatic test');
const mid = (await as(a, `select * from insert_task_between($1, $2, 'Fill and bleed', 'task', 570, 165)`, [conduct, top])).rows[0];
const chain = await db.query(`select prerequisite_id, dependent_id from dependencies where $1 in (prerequisite_id, dependent_id) or (prerequisite_id = $2 and dependent_id = $3)`, [mid.id, conduct, top]);
ok('insert_task_between rewires A -> new -> B', chain.rows.length === 2 && !chain.rows.some(r => Number(r.prerequisite_id) === conduct && Number(r.dependent_id) === top));
await expectError('insert_task_between on missing edge fails cleanly',
  () => as(a, `select * from insert_task_between($1, $2, 'X')`, [conduct, top]), 'no longer exists');
const orphan = await db.query(`select 1 from tasks where title = 'X'`);
ok('failed insert leaves no orphan task', orphan.rows.length === 0);

// --- completion rules ---
const software = await id('Software operational');
await as(a, `update tasks set completed_at = '2000-01-01' where id = $1`, [software]); // unassigned: anyone
const s1 = (await db.query(`select completed_at, completed_by from tasks where id = $1`, [software])).rows[0];
ok('unassigned task: any member can complete; server stamps time and person',
  s1.completed_by === a && new Date(s1.completed_at).getFullYear() > 2020, JSON.stringify(s1));

await as(b, `insert into task_assignees (task_id, user_id) values ($1, $2)`, [tank, b]);
await expectError('non-assignee cannot complete assigned task',
  () => as(a, `update tasks set completed_at = now() where id = $1`, [tank]), 'Only people assigned');
await as(b, `update tasks set completed_at = now() where id = $1`, [tank]);
ok('assignee can complete', (await db.query(`select completed_by from tasks where id = $1`, [tank])).rows[0].completed_by === b);
await as(lead, `update tasks set completed_at = null where id = $1`, [tank]);
ok('lead can reopen', (await db.query(`select completed_at, completed_by from tasks where id = $1`, [tank])).rows[0].completed_by === null);
await as(a, `update tasks set x = 1234, title = 'Tank assembled (welded)' where id = $1`, [tank]);
ok('non-assignee can still move/rename', Number((await db.query(`select x from tasks where id = $1`, [tank])).rows[0].x) === 1234);
await as(a, `update tasks set completed_by = $2 where id = $1`, [software, b]);
ok('completed_by cannot be forged', (await db.query(`select completed_by from tasks where id = $1`, [software])).rows[0].completed_by === a);

// --- assignment rules ---
await expectError('member cannot assign someone else',
  () => as(a, `insert into task_assignees (task_id, user_id) values ($1, $2)`, [software, b]), 'row-level security');
await as(lead, `insert into task_assignees (task_id, user_id) values ($1, $2)`, [software, a]);
ok('lead can assign anyone', (await db.query(`select 1 from task_assignees where task_id = $1 and user_id = $2`, [software, a])).rows.length === 1);
const r1 = await as(a, `delete from task_assignees where task_id = $1 and user_id = $2 returning *`, [tank, b]);
ok('member cannot unassign someone else', r1.rows.length === 0);

// --- deletes ---
const d1 = await as(a, `delete from tasks where id = $1 returning id`, [mid.id]);
ok('member cannot delete tasks', d1.rows.length === 0);
const d0 = await as(lead, `delete from tasks where id = $1 returning id`, [mid.id]);
ok('even a lead cannot permanently delete a task that is not in the bin', d0.rows.length === 0);
await as(lead, `update tasks set deleted_at = now() where id = $1`, [mid.id]);
const d2 = await as(lead, `delete from tasks where id = $1 returning id`, [mid.id]);
ok('lead can permanently delete a binned task; edges cascade', d2.rows.length === 1 &&
  (await db.query(`select 1 from dependencies where $1 in (prerequisite_id, dependent_id)`, [mid.id])).rows.length === 0);

// --- links ---
await expectError('link must be http(s)',
  () => as(a, `insert into task_links (task_id, url) values ($1, 'javascript:alert(1)')`, [tank]), 'check constraint');
const link = (await as(a, `insert into task_links (task_id, label, url, added_by) values ($1, 'Drive', 'https://drive.google.com/x', $2) returning *`, [tank, b])).rows[0];
ok('link author forced to signed-in user', link.added_by === a);
ok('other member cannot delete your link', (await as(b, `delete from task_links where id = $1 returning id`, [link.id])).rows.length === 0);
ok('you can delete your link', (await as(a, `delete from task_links where id = $1 returning id`, [link.id])).rows.length === 1);

// --- messages ---
const msg = (await as(a, `insert into messages (task_id, body, author_id) values (null, 'hello team', $1) returning *`, [b])).rows[0];
ok('message author forced to signed-in user', msg.author_id === a);
await expectError('outsider cannot post', () => as(outsiderId, `insert into messages (body) values ('hi')`), 'row-level security');
ok('lead can delete any message', (await as(lead, `delete from messages where id = $1 returning id`, [msg.id])).rows.length === 1);

// --- profiles ---
await as(a, `update profiles set name = 'Alex K' where id = $1`, [a]);
ok('can rename self', (await db.query(`select name from profiles where id = $1`, [a])).rows[0].name === 'Alex K');
await expectError('cannot change own role', () => as(a, `update profiles set role = 'admin' where id = $1`, [a]), 'permission denied');
ok('cannot rename others', (await as(a, `update profiles set name = 'hacked' where id = $1 returning id`, [b])).rows.length === 0);
ok('member cannot read access list', (await as(a, `select * from allowed_emails`)).rows.length === 0);


// --- attachments: storage rules ---
const bucket = (await db.query(`select public, file_size_limit, 'image/svg+xml' = any(allowed_mime_types) svg, 'text/html' = any(allowed_mime_types) html from storage.buckets where id = 'chat-uploads'`)).rows[0];
ok('bucket is private, 20 MB, blocks svg and html', bucket && bucket.public === false && Number(bucket.file_size_limit) === 20971520 && !bucket.svg && !bucket.html, JSON.stringify(bucket));
const upload = (user, path) => as(user, `insert into storage.objects (bucket_id, name) values ('chat-uploads', $1) returning name`, [path]);
await upload(a, `team/${a}/1-photo.jpg`);
ok('member can upload to own folder', (await db.query(`select 1 from storage.objects where name = $1`, [`team/${a}/1-photo.jpg`])).rows.length === 1);
await expectError('member cannot upload into someone else\'s folder', () => upload(a, `team/${b}/2-sneaky.jpg`), 'row-level security');
await expectError('outsider cannot upload', () => upload(outsiderId, `team/${outsiderId}/3.jpg`), 'row-level security');
ok('member can see team files', (await as(b, `select name from storage.objects`)).rows.length === 1);
ok('outsider cannot see files', (await as(outsiderId, `select name from storage.objects`)).rows.length === 0);
ok('member cannot delete others\' files', (await as(b, `delete from storage.objects where name = $1 returning name`, [`team/${a}/1-photo.jpg`])).rows.length === 0);
await upload(b, `task-1/${b}/4-plot.png`);
ok('lead can delete anyone\'s file', (await as(lead, `delete from storage.objects where name = $1 returning name`, [`task-1/${b}/4-plot.png`])).rows.length === 1);

// --- attachments: messages ---
const att = (path) => JSON.stringify([{ path, name: 'photo.jpg', type: 'image/jpeg', size: 1000 }]);
const withPic = (await as(a, `insert into messages (task_id, body, attachments) values (null, '', $1) returning *`, [att(`team/${a}/1-photo.jpg`)])).rows[0];
ok('picture-only message allowed', withPic && withPic.attachments.length === 1);
await expectError('empty message without attachments refused', () => as(a, `insert into messages (body) values ('  ')`), 'messages_has_content');
await expectError('cannot attach someone else\'s file', () => as(a, `insert into messages (body, attachments) values ('x', $1)`, [att(`team/${b}/9-x.jpg`)]), 'files you uploaded');
await expectError('attachment needs a name', () => as(a, `insert into messages (body, attachments) values ('x', $1)`, [JSON.stringify([{ path: `team/${a}/1.jpg` }])]), 'path and a name');
const eleven = JSON.stringify(Array.from({ length: 11 }, (_, i) => ({ path: `team/${a}/${i}.jpg`, name: `${i}.jpg` })));
await expectError('more than 10 attachments refused', () => as(a, `insert into messages (body, attachments) values ('x', $1)`, [eleven]), 'messages_attachments_list');
await expectError('messages still capped at 4000 characters', () => as(a, `insert into messages (body) values ($1)`, ['x'.repeat(4001)]), 'messages_body_length');


// ===================== dates, activity, cascade, undo, bin, team =====================
const admin = await mk('admin@example.com', 'Ada Admin');
const lastActivity = async (taskId) => (await db.query(`select * from activity where task_id = $1 order by id desc limit 1`, [taskId])).rows[0];

// --- dates ---
const pump = await id('Waterloo pump suitability?');
await as(a, `update tasks set start_date = '2026-12-01', due_date = '2026-12-05' where id = $1`, [pump]);
ok('dates can be set', (await db.query(`select due_date::text d from tasks where id = $1`, [pump])).rows[0].d === '2026-12-05');
await expectError('start date after due date refused',
  () => as(a, `update tasks set start_date = '2026-12-09' where id = $1`, [pump]), 'tasks_dates_order');
ok('date change is logged', (await lastActivity(pump)).verb === 'dates_changed');

// --- activity for creating, assigning, commenting, linking ---
const t1 = (await as(a, `select * from create_task('Activity probe')`)).rows[0];
ok('creating a task is logged with who did it', (await lastActivity(t1.id)).verb === 'created' && (await lastActivity(t1.id)).actor_id === a);
await as(a, `insert into task_assignees (task_id, user_id) values ($1, $2)`, [t1.id, a]);
ok('assigning is logged with the person', (await lastActivity(t1.id)).verb === 'assigned' && (await lastActivity(t1.id)).subject_id === a);
await as(b, `insert into messages (task_id, body) values ($1, 'looks good')`, [t1.id]);
ok('task comments are logged', (await lastActivity(t1.id)).verb === 'commented');
await as(b, `insert into task_links (task_id, label, url) values ($1, 'Spec', 'https://example.com/spec')`, [t1.id]);
ok('links are logged', (await lastActivity(t1.id)).verb === 'linked');
ok('joining the team is logged', (await db.query(`select 1 from activity where verb = 'joined' and subject_id = $1`, [admin])).rows.length === 1);
ok('members can read activity', (await as(b, `select * from activity`)).rows.length > 0);
ok('outsiders cannot read activity', (await as(outsiderId, `select * from activity`)).rows.length === 0);
await expectError('nobody can write activity directly',
  () => as(a, `insert into activity (verb) values ('fake')`), 'permission denied');
await expectError('log_activity cannot be called directly',
  () => as(a, `select log_activity('fake', null, null)`), 'permission denied');

// --- cascade reopen ---
const ca = (await as(a, `select * from create_task('Cascade A')`)).rows[0];
const cb = (await as(a, `select * from create_task('Cascade B', 'task', 0, 0, null, $1)`, [ca.id])).rows[0];
const cc = (await as(a, `select * from create_task('Cascade C', 'task', 0, 0, null, $1)`, [cb.id])).rows[0];
await as(lead, `insert into task_assignees (task_id, user_id) values ($1, $2)`, [cb.id, lead]);
for (const t of [ca, cb]) await as(lead, `update tasks set completed_at = now() where id = $1`, [t.id]);
await as(b, `update tasks set completed_at = now() where id = $1`, [cc.id]);
await as(a, `update tasks set completed_at = null where id = $1`, [ca.id]);
const states = (await db.query(`select title, completed_at from tasks where id = any($1) order by id`, [[ca.id, cb.id, cc.id]])).rows;
ok('reopening a task reopens completed tasks above it, all the way up', states.every(r => r.completed_at === null), JSON.stringify(states));
ok('cascade works even through tasks assigned to someone else', states[1].completed_at === null);
const cbAct = await lastActivity(cb.id);
ok('cascaded reopen is logged with the cause', cbAct.verb === 'reopened' && Number(cbAct.detail.because_of) === ca.id && cbAct.actor_id === a, JSON.stringify(cbAct.detail));
const unrelated = await id('Test plumbing mounted');
await as(a, `update tasks set completed_at = now() where id = $1`, [unrelated]);
await as(a, `update tasks set completed_at = null where id = $1`, [ca.id]).catch(() => {});
ok('cascade does not touch unrelated tasks', (await db.query(`select completed_at from tasks where id = $1`, [unrelated])).rows[0].completed_at !== null);

// --- undo complete / reopen ---
await expectError('someone else cannot undo your change',
  () => as(b, `select revert_completion($1)`, [[ca.id, cb.id, cc.id]]), "can't be undone");
await as(a, `select revert_completion($1)`, [[ca.id, cb.id, cc.id]]);
const restored = (await db.query(`select id, completed_by from tasks where id = any($1) order by id`, [[ca.id, cb.id, cc.id]])).rows;
ok('undo puts the whole cascade back, including who originally completed each task',
  restored[0].completed_by === lead && restored[1].completed_by === lead && restored[2].completed_by === b, JSON.stringify(restored));
await as(a, `update tasks set completed_at = now() where id = $1`, [t1.id]);
await as(a, `select revert_completion($1)`, [[t1.id]]);
ok('undo of completing a task reopens it', (await db.query(`select completed_at from tasks where id = $1`, [t1.id])).rows[0].completed_at === null);
await as(lead, `update tasks set completed_at = now() where id = $1`, [ca.id]).catch(() => {});

// --- recycle bin ---
await as(a, `update tasks set deleted_at = now() where id = $1`, [t1.id]);
const binned = (await db.query(`select deleted_at, deleted_by from tasks where id = $1`, [t1.id])).rows[0];
ok('creator can move their own task to the bin', binned.deleted_at !== null && binned.deleted_by === a);
ok('binning is logged', (await lastActivity(t1.id)).verb === 'binned');
await expectError('member cannot bin a task someone else created',
  () => as(b, `update tasks set deleted_at = now() where id = $1`, [ca.id]), 'Only the person who created');
await as(a, `update tasks set deleted_at = null where id = $1`, [t1.id]);
ok('creator can restore it', (await db.query(`select deleted_at from tasks where id = $1`, [t1.id])).rows[0].deleted_at === null);
ok('restoring is logged', (await lastActivity(t1.id)).verb === 'restored');
await as(lead, `update tasks set deleted_at = now() where id = $1`, [t1.id]);
ok('member cannot permanently delete from the bin', (await as(a, `delete from tasks where id = $1 returning id`, [t1.id])).rows.length === 0);
await as(lead, `delete from tasks where id = $1`, [t1.id]);
const del = (await db.query(`select task_id, task_title from activity where verb = 'deleted' order by id desc limit 1`)).rows[0];
ok('permanent delete is logged and history keeps the title', del.task_title === 'Activity probe' && del.task_id === null);

// --- team management ---
await as(admin, `select invite_member('New.Lead@Example.com', 'lead')`);
ok('admin can invite a lead (email lowercased)', (await db.query(`select role from allowed_emails where email = 'new.lead@example.com'`)).rows[0]?.role === 'lead');
await as(lead, `select invite_member('member1@example.com')`);
ok('lead can invite a member', (await db.query(`select 1 from allowed_emails where email = 'member1@example.com'`)).rows.length === 1);
await expectError('lead cannot invite a lead', () => as(lead, `select invite_member('x@example.com', 'lead')`), 'Only admins');
await expectError('member cannot invite', () => as(a, `select invite_member('y@example.com')`), 'Only admins');
await expectError('bad email refused', () => as(admin, `select invite_member('not-an-email')`), "doesn't look like");
await expectError('existing member refused', () => as(admin, `select invite_member('a@example.com')`), 'already on the team');
ok('leads can see pending invites', (await as(lead, `select * from allowed_emails`)).rows.length > 0);
ok('members cannot see invites', (await as(a, `select * from allowed_emails`)).rows.length === 0);
await expectError('lead cannot cancel a lead invite', () => as(lead, `select revoke_invite('new.lead@example.com')`), 'Only admins');
await as(lead, `select revoke_invite('member1@example.com')`);
ok('lead can cancel a member invite', (await db.query(`select 1 from allowed_emails where email = 'member1@example.com'`)).rows.length === 0);
await expectError('cannot cancel the invite of someone who joined', () => as(admin, `select revoke_invite('a@example.com')`), 'already joined');

await as(admin, `select set_member_role($1, 'lead')`, [b]);
ok('admin can change a role (profile and access list)',
  (await db.query(`select role from profiles where id = $1`, [b])).rows[0].role === 'lead' &&
  (await db.query(`select role from allowed_emails where email = 'b@example.com'`)).rows[0].role === 'lead');
ok('role change is logged', (await db.query(`select detail from activity where verb = 'role_changed' and subject_id = $1`, [b])).rows[0]?.detail.to === 'lead');
await expectError('lead cannot change roles', () => as(lead, `select set_member_role($1, 'admin')`, [a]), 'Only admins');
await expectError('the only admin cannot demote themselves', () => as(admin, `select set_member_role($1, 'member')`, [admin]), 'only admin');
await expectError('admin cannot remove themselves', () => as(admin, `select remove_member($1)`, [admin]), "can't remove yourself");
await expectError('lead cannot remove people', () => as(lead, `select remove_member($1)`, [a]), 'Only admins');

const gone = await mk('gone@example.com', 'Gone Soon').catch(async () => {
  await db.exec(`insert into allowed_emails (email) values ('gone@example.com')`);
  return mk('gone@example.com', 'Gone Soon');
});
await as(admin, `select remove_member($1)`, [gone]);
ok('admin can remove a member: profile and invite gone',
  (await db.query(`select 1 from profiles where id = $1`, [gone])).rows.length === 0 &&
  (await db.query(`select 1 from allowed_emails where email = 'gone@example.com'`)).rows.length === 0);
ok('removed member loses all access', (await as(gone, `select * from tasks`)).rows.length === 0);

// --- last seen and status ---
await as(a, `select touch_last_seen()`);
ok('last seen is recorded', (await db.query(`select last_seen_at from profiles where id = $1`, [a])).rows[0].last_seen_at !== null);
await as(a, `update profiles set status_text = 'At the test site' where id = $1`, [a]);
ok('you can set your status line', (await db.query(`select status_text from profiles where id = $1`, [a])).rows[0].status_text === 'At the test site');
ok('you cannot set someone else\'s status', (await as(a, `update profiles set status_text = 'hacked' where id = $1 returning id`, [b])).rows.length === 0);
await expectError('you cannot set your own last-seen time directly', () => as(a, `update profiles set last_seen_at = now() where id = $1`, [a]), 'permission denied');



// ===================== OWNER ROLE AND KEY TASKS (upgrading a live project) =====================
await db.exec(ownerMigration);
ok('upgrade makes the earliest admin the owner',
  (await db.query(`select role from profiles where id = $1`, [admin])).rows[0].role === 'owner' &&
  (await db.query(`select role from allowed_emails where email = 'admin@example.com'`)).rows[0].role === 'owner');
const owner = admin;
await as(owner, `select invite_member('second.admin@example.com', 'admin')`);
const admin2 = await mk('second.admin@example.com', 'Sam Second');
ok('owner has admin powers (invited an admin)', (await db.query(`select role from profiles where id = $1`, [admin2])).rows[0].role === 'admin');

await expectError('admin cannot demote the owner', () => as(admin2, `select set_member_role($1, 'member')`, [owner]), "owner's role can't be changed");
await expectError('admin cannot remove the owner', () => as(admin2, `select remove_member($1)`, [owner]), "owner can't be removed");
await expectError('admin cannot make someone owner', () => as(admin2, `select set_member_role($1, 'owner')`, [a]), 'Only the owner');
await expectError('admin cannot invite an owner', () => as(admin2, `select invite_member('x2@example.com', 'owner')`), 'Unknown role');
ok("admin cannot edit the owner's invite row", (await as(admin2, `update allowed_emails set role = 'member' where email = 'admin@example.com' returning email`)).rows.length === 0);
ok("admin cannot delete the owner's invite row", (await as(admin2, `delete from allowed_emails where email = 'admin@example.com' returning email`)).rows.length === 0);
await expectError('admin cannot add an owner invite directly', () => as(admin2, `insert into allowed_emails (email, role) values ('x3@example.com', 'owner')`), 'row-level security');
await expectError('nobody can call transfer_ownership except the owner', () => as(admin2, `select transfer_ownership($1)`, [admin2]), 'Only the owner');
await expectError('there can only be one owner', () => db.query(`update profiles set role = 'owner' where id = $1`, [admin2]), 'profiles_one_owner');

await as(owner, `select set_member_role($1, 'admin')`, [b]);
await as(admin2, `select set_member_role($1, 'lead')`, [b]);
ok('admins can still demote other admins', (await db.query(`select role from profiles where id = $1`, [b])).rows[0].role === 'lead');
await as(admin2, `select set_member_role($1, 'member')`, [admin2]);
ok('an admin can step down (the owner always remains)', (await db.query(`select role from profiles where id = $1`, [admin2])).rows[0].role === 'member');
await as(owner, `select set_member_role($1, 'admin')`, [admin2]);

// key tasks
const keyTask = (await as(a, `select * from create_task('Key probe')`)).rows[0];
await expectError('member cannot flag a key task', () => as(a, `update tasks set flagged = true where id = $1`, [keyTask.id]), 'Only admins');
await expectError('lead cannot flag a key task', () => as(lead, `update tasks set flagged = true where id = $1`, [keyTask.id]), 'Only admins');
await as(admin2, `update tasks set flagged = true, flagged_by = $2 where id = $1`, [keyTask.id, a]);
const flaggedRow = (await db.query(`select flagged, flagged_by, flagged_at from tasks where id = $1`, [keyTask.id])).rows[0];
ok('admin can flag; who flagged it is stamped by the server', flaggedRow.flagged && flaggedRow.flagged_by === admin2 && flaggedRow.flagged_at !== null, JSON.stringify(flaggedRow));
ok('flagging is logged', (await lastActivity(keyTask.id)).verb === 'flagged');
await as(a, `update tasks set title = 'Key probe renamed' where id = $1`, [keyTask.id]);
ok('members can still edit a flagged task without losing the flag', (await db.query(`select flagged from tasks where id = $1`, [keyTask.id])).rows[0].flagged);
await as(owner, `update tasks set flagged = false where id = $1`, [keyTask.id]);
ok('owner can clear a flag', (await db.query(`select flagged, flagged_by from tasks where id = $1`, [keyTask.id])).rows[0].flagged === false);
const sneaky = (await as(admin2, `insert into tasks (title, flagged, flagged_by) values ('Sneaky', true, $1) returning flagged`, [a])).rows[0];
ok('new tasks always start unflagged', sneaky.flagged === false);
ok('owner has full access: can bin and delete any task', await (async () => {
  await as(owner, `update tasks set deleted_at = now() where id = $1`, [keyTask.id]);
  return (await as(owner, `delete from tasks where id = $1 returning id`, [keyTask.id])).rows.length === 1;
})());

// hand over ownership
await as(owner, `select transfer_ownership($1)`, [admin2]);
ok('owner can hand over ownership: new owner, old owner becomes admin',
  (await db.query(`select role from profiles where id = $1`, [admin2])).rows[0].role === 'owner' &&
  (await db.query(`select role from profiles where id = $1`, [owner])).rows[0].role === 'admin' &&
  (await db.query(`select role from allowed_emails where email = 'second.admin@example.com'`)).rows[0].role === 'owner');
await as(admin2, `select transfer_ownership($1)`, [owner]);

// ===================== SECURITY: trying to break in =====================
// --- sign-up: only confirmed emails get in ---
await db.exec(`insert into allowed_emails (email, role) values ('invited.admin@example.com', 'admin')`);
const squatter = (await db.query(
  `insert into auth.users (email, email_confirmed_at) values ('invited.admin@example.com', null) returning id`)).rows[0].id;
ok('unconfirmed sign-up with an invited email gets NO profile or role',
  (await db.query(`select 1 from profiles where id = $1`, [squatter])).rows.length === 0);
ok('unconfirmed account can read nothing', (await as(squatter, `select * from tasks`)).rows.length === 0);
await expectError('unconfirmed account cannot create its own profile',
  () => as(squatter, `insert into profiles (id, email, name, role) values ($1, 'invited.admin@example.com', 'x', 'admin')`, [squatter]),
  'row-level security');
await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [squatter]);
ok('profile appears only once the email is confirmed (with the invited role)',
  (await db.query(`select role from profiles where id = $1`, [squatter])).rows[0]?.role === 'admin');
await db.exec(`insert into allowed_emails (email) values ('cancelled@example.com')`);
const late = (await db.query(`insert into auth.users (email, email_confirmed_at) values ('cancelled@example.com', null) returning id`)).rows[0].id;
await db.exec(`delete from allowed_emails where email = 'cancelled@example.com'`);
await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [late]);
ok('invite cancelled before confirming: no profile', (await db.query(`select 1 from profiles where id = $1`, [late])).rows.length === 0);
await expectError('metadata cannot smuggle in a role',
  () => db.query(`insert into auth.users (email, raw_user_meta_data) values ('evil@example.com', '{"role":"admin"}')`), 'access list');

// --- promoting yourself ---
await expectError('member cannot add an admin invite directly',
  () => as(a, `insert into allowed_emails (email, role) values ('mine2@example.com', 'admin')`), 'row-level security');
await expectError('lead cannot add invites directly (must use the checked function)',
  () => as(lead, `insert into allowed_emails (email, role) values ('mine3@example.com', 'admin')`), 'row-level security');
ok('lead cannot edit an invite\'s role directly',
  (await as(lead, `update allowed_emails set role = 'admin' where email = 'new.lead@example.com' returning email`)).rows.length === 0);
await expectError('member cannot change anyone\'s role column', () => as(a, `update profiles set role = 'admin' where id = $1`, [b]), 'permission denied');
await expectError('member cannot change their email on the profile', () => as(a, `update profiles set email = 'x@example.com' where id = $1`, [a]), 'permission denied');
ok('member cannot delete profiles', (await as(a, `delete from profiles where id = $1 returning id`, [b])).rows.length === 0);
for (const [fn, args] of [['set_member_role', `'${a}', 'admin'`], ['remove_member', `'${b}'`], ['invite_member', `'z@example.com', 'admin'`]]) {
  await expectError(`member cannot call ${fn}`, () => as(a, `select ${fn}(${args})`), 'Only admins');
}
await expectError('member cannot call the internal profile-maker',
  () => as(a, `select create_profile_for_auth_user($1, 'x@example.com', '{}')`, [a]), 'permission denied');

// --- forging records ---
const forge = (await as(a, `select * from create_task('Forge test')`)).rows[0];
await as(a, `update tasks set created_by = $2, deleted_by = $2, completed_by = $2 where id = $1`, [forge.id, lead]);
const forged = (await db.query(`select created_by, deleted_by, completed_by from tasks where id = $1`, [forge.id])).rows[0];
ok('creator, binned-by and completed-by cannot be forged', forged.created_by === a && forged.deleted_by === null && forged.completed_by === null, JSON.stringify(forged));
ok('history cannot be deleted', (await as(lead, `delete from activity returning id`).catch(() => ({ rows: [] }))).rows.length === 0);
await expectError('history cannot be edited', () => as(lead, `update activity set verb = 'x'`), 'permission denied');

// --- live channels (realtime) ---
await db.exec(`insert into realtime.messages (topic, extension) values ('presence-team', 'presence')`);
ok('members can join live channels', (await as(a, `select * from realtime.messages`)).rows.length === 1);
ok('outsiders cannot join live channels', (await as(outsiderId, `select * from realtime.messages`)).rows.length === 0);
ok('signed-out visitors cannot join live channels', (await db.transaction(async (tx) => {
  await tx.query('set local role anon'); return tx.query('select * from realtime.messages');
})).rows.length === 0);
await as(a, `insert into realtime.messages (topic, extension) values ('presence-team', 'presence')`);
ok('members can share online status', true);
await expectError('outsiders cannot fake being online',
  () => as(outsiderId, `insert into realtime.messages (topic, extension) values ('presence-team', 'presence')`), 'row-level security');
await expectError('members cannot use broadcast messages (not part of the app)',
  () => as(a, `insert into realtime.messages (topic, extension) values ('presence-team', 'broadcast')`), 'row-level security');

// --- catalog-wide checks (same query you can run in Supabase) ---
const findings = (await db.query(securityCheck)).rows.map((r) => r.finding);
ok('security self-check: no problems, only the owner/admin line', findings.length === 1 && findings[0].startsWith('OK. Owner: admin@example.com'), JSON.stringify(findings));
// Prove the self-check isn't just always "OK": break things on purpose, then undo.
const broken = await db.transaction(async (tx) => {
  await tx.query(`alter table public.tasks disable row level security`);
  await tx.query(`grant select on public.messages to anon`);
  await tx.query(`grant execute on function public.invite_member(text, text) to anon`);
  await tx.query(`grant update (role) on public.profiles to authenticated`);
  await tx.query(`update storage.buckets set public = true where id = 'chat-uploads'`);
  await tx.query(`update profiles set role = 'admin' where role = 'owner'`);
  const r = (await tx.query(securityCheck)).rows.map((x) => x.finding);
  await tx.rollback();
  return r;
});
ok('self-check catches each kind of mistake', ['without row-level security: tasks', 'access table: messages', 'signed-out visitors: invite_member',
  'change roles directly', 'bucket is public', 'no owner'].every((needle) => broken.some((f) => f.includes(needle))), JSON.stringify(broken));
ok('…and the deliberate breakage was rolled back', (await db.query(securityCheck)).rows.length === 1);
const rpcs = ['transfer_ownership(uuid)', 'invite_member(text,text)', 'revoke_invite(text)', 'set_member_role(uuid,text)', 'remove_member(uuid)',
  'revert_completion(bigint[])', 'touch_last_seen()', 'log_activity(text,bigint,text,uuid,jsonb)', 'create_profile_for_auth_user(uuid,text,jsonb)'];
const openToAnon = [];
for (const f of rpcs) if ((await db.query(`select has_function_privilege('anon', 'public.${f}', 'execute') x`)).rows[0].x) openToAnon.push(f);
ok('no privileged function is callable by signed-out visitors', openToAnon.length === 0, openToAnon.join(', '));

// --- realtime publication ---
const pub = await db.query(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1`);
ok('realtime publishes 7 tables', pub.rows.length === 7, JSON.stringify(pub.rows));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
