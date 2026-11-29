-- Dates, activity history, cascading reopen, undo, recycle bin, team management
-- and "last seen". Run once in the Supabase SQL editor, after the earlier two
-- migrations.

-- ============================================================================
-- Columns
-- ============================================================================

alter table public.tasks
  add column start_date date,
  add column due_date   date,
  add column deleted_at timestamptz,                                         -- set = in the recycle bin
  add column deleted_by uuid references public.profiles (id) on delete set null,
  add constraint tasks_dates_order check (start_date is null or due_date is null or start_date <= due_date);

create index tasks_due_idx on public.tasks (due_date) where deleted_at is null;

alter table public.profiles
  add column last_seen_at timestamptz,
  add column status_text  text not null default '' check (char_length(status_text) <= 80);

-- People can edit their own name and status line; roles change through admin functions.
grant update (name, status_text) on public.profiles to authenticated;

-- ============================================================================
-- Activity history (written only by the triggers below)
-- ============================================================================

create table public.activity (
  id          bigint generated always as identity primary key,
  actor_id    uuid references public.profiles (id) on delete set null,
  verb        text not null,
  task_id     bigint references public.tasks (id) on delete set null,
  task_title  text,                                   -- kept so history survives deletes
  subject_id  uuid references public.profiles (id) on delete set null,  -- e.g. who was assigned
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index activity_recent_idx on public.activity (created_at desc);
create index activity_task_idx   on public.activity (task_id, id desc);
create index activity_actor_idx  on public.activity (actor_id, created_at desc);

alter table public.activity enable row level security;
create policy "members read activity" on public.activity
  for select to authenticated using (public.is_member());
revoke all on public.activity from anon, authenticated;
grant select on public.activity to authenticated;

create or replace function public.log_activity(
  p_verb text, p_task_id bigint, p_task_title text,
  p_subject uuid default null, p_detail jsonb default '{}'::jsonb
)
returns void language sql security definer set search_path = public
as $$
  insert into public.activity (actor_id, verb, task_id, task_title, subject_id, detail)
  values (auth.uid(), p_verb, p_task_id, p_task_title, p_subject, coalesce(p_detail, '{}'::jsonb));
$$;
revoke execute on function public.log_activity(text, bigint, text, uuid, jsonb) from public, anon, authenticated;

-- ============================================================================
-- Task rules (replaces the earlier update trigger)
-- ============================================================================
-- Two transaction-local switches are used by the functions below:
--   app.completion_bypass = 'cascade'  reopening because a prerequisite was reopened
--                         = 'restore'  undo is putting back exact earlier values
--   app.cascade_root      = id of the task whose reopening started a cascade

create or replace function public.tasks_before_update()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  bypass text := coalesce(current_setting('app.completion_bypass', true), '');
begin
  new.updated_at := now();
  new.created_by := old.created_by;
  new.created_at := old.created_at;

  -- Recycle bin: only the task's creator or a lead may bin or restore it.
  if (new.deleted_at is null) is distinct from (old.deleted_at is null) then
    if auth.uid() is not null and not public.is_lead() and old.created_by is distinct from auth.uid() then
      raise exception 'Only the person who created this task, or a lead, can move it to the bin or restore it';
    end if;
    if new.deleted_at is not null then
      new.deleted_at := now();
      new.deleted_by := auth.uid();
    else
      new.deleted_by := null;
    end if;
  else
    new.deleted_at := old.deleted_at;
    new.deleted_by := old.deleted_by;
  end if;

  -- Completion: a lead, an assignee, or anyone if nobody is assigned.
  if (new.completed_at is null) is distinct from (old.completed_at is null) then
    if bypass = 'restore' then
      return new;
    end if;
    if bypass <> 'cascade'
       and auth.uid() is not null
       and not public.is_lead()
       and exists (select 1 from public.task_assignees where task_id = new.id)
       and not exists (select 1 from public.task_assignees where task_id = new.id and user_id = auth.uid())
    then
      raise exception 'Only people assigned to this task, or a lead, can change whether it is complete';
    end if;
    if new.completed_at is not null then
      new.completed_at := now();
      new.completed_by := auth.uid();
    else
      new.completed_by := null;
    end if;
  else
    new.completed_at := old.completed_at;
    new.completed_by := old.completed_by;
  end if;

  return new;
end;
$$;

create or replace function public.tasks_after_insert()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  perform public.log_activity('created', new.id, new.title);
  return new;
end;
$$;

create trigger tasks_after_insert
  after insert on public.tasks
  for each row execute function public.tasks_after_insert();

create or replace function public.tasks_after_update()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  bypass  text := coalesce(current_setting('app.completion_bypass', true), '');
  root    text := coalesce(current_setting('app.cascade_root', true), '');
  started boolean := false;
begin
  if (new.completed_at is null) is distinct from (old.completed_at is null) then
    perform public.log_activity(
      case when new.completed_at is null then 'reopened' else 'completed' end,
      new.id, new.title, null,
      jsonb_strip_nulls(jsonb_build_object(
        'previous_completed_at', old.completed_at,
        'previous_completed_by', old.completed_by,
        'because_of', nullif(root, '')::bigint,
        'undo', case when bypass = 'restore' then true end
      ))
    );
  end if;

  if (new.deleted_at is null) is distinct from (old.deleted_at is null) then
    perform public.log_activity(case when new.deleted_at is null then 'restored' else 'binned' end, new.id, new.title);
  end if;

  if new.title is distinct from old.title then
    perform public.log_activity('renamed', new.id, new.title, null, jsonb_build_object('from', old.title));
  end if;

  if new.start_date is distinct from old.start_date or new.due_date is distinct from old.due_date then
    perform public.log_activity('dates_changed', new.id, new.title, null,
      jsonb_build_object('start_date', new.start_date, 'due_date', new.due_date));
  end if;

  -- Reopening a task reopens the completed tasks that depend on it. Each of
  -- those fires this trigger in turn, so the cascade runs all the way up.
  if old.completed_at is not null and new.completed_at is null and bypass <> 'restore' then
    if root = '' then
      perform set_config('app.cascade_root', new.id::text, true);
      started := true;
    end if;
    perform set_config('app.completion_bypass', 'cascade', true);

    update public.tasks t
    set completed_at = null
    from public.dependencies d
    where d.prerequisite_id = new.id
      and t.id = d.dependent_id
      and t.completed_at is not null
      and t.deleted_at is null;

    if started then
      perform set_config('app.cascade_root', '', true);
      perform set_config('app.completion_bypass', '', true);
    end if;
  end if;

  return new;
end;
$$;

create trigger tasks_after_update
  after update on public.tasks
  for each row execute function public.tasks_after_update();

create or replace function public.tasks_before_delete()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  perform public.log_activity('deleted', old.id, old.title);
  return old;
end;
$$;

create trigger tasks_before_delete
  before delete on public.tasks
  for each row execute function public.tasks_before_delete();

-- Permanent deletes: leads only, and only from the bin.
drop policy "leads delete tasks" on public.tasks;
create policy "leads delete binned tasks" on public.tasks
  for delete to authenticated using (public.is_lead() and deleted_at is not null);

-- ============================================================================
-- History for assignments, comments, links and the team
-- ============================================================================

create or replace function public.assignees_activity()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  row_  public.task_assignees;
  title text;
begin
  if tg_op = 'INSERT' then row_ := new; else row_ := old; end if;
  select t.title into title from public.tasks t where t.id = row_.task_id;
  -- Skip rows removed because the whole task or person was deleted.
  if title is null or not exists (select 1 from public.profiles where id = row_.user_id) then
    return null;
  end if;
  perform public.log_activity(case when tg_op = 'INSERT' then 'assigned' else 'unassigned' end,
                              row_.task_id, title, row_.user_id);
  return null;
end;
$$;

create trigger task_assignees_activity
  after insert or delete on public.task_assignees
  for each row execute function public.assignees_activity();

create or replace function public.messages_activity()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if new.task_id is not null then
    perform public.log_activity('commented', new.task_id,
      (select title from public.tasks where id = new.task_id), null,
      jsonb_build_object('excerpt', left(new.body, 120),
                         'attachments', jsonb_array_length(coalesce(new.attachments, '[]'::jsonb))));
  end if;
  return null;
end;
$$;

create trigger messages_activity
  after insert on public.messages
  for each row execute function public.messages_activity();

create or replace function public.links_activity()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  perform public.log_activity('linked', new.task_id,
    (select title from public.tasks where id = new.task_id), null,
    jsonb_build_object('label', new.label));
  return null;
end;
$$;

create trigger task_links_activity
  after insert on public.task_links
  for each row execute function public.links_activity();

create or replace function public.profiles_activity()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    perform public.log_activity('joined', null, null, new.id);
  elsif new.role is distinct from old.role then
    perform public.log_activity('role_changed', null, null, new.id,
      jsonb_build_object('from', old.role, 'to', new.role));
  end if;
  return null;
end;
$$;

create trigger profiles_activity
  after insert or update of role on public.profiles
  for each row execute function public.profiles_activity();

-- ============================================================================
-- Undo for complete / reopen
-- ============================================================================
-- Puts tasks back the way they were before your most recent complete/reopen,
-- including who originally completed them. Only works on your own change,
-- within 30 minutes, and only if nobody has changed the task since.

create or replace function public.revert_completion(p_ids bigint[])
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_id bigint;
  a    public.activity;
  t    public.tasks;
begin
  perform set_config('app.completion_bypass', 'restore', true);
  foreach v_id in array p_ids loop
    select * into a from public.activity
    where task_id = v_id and verb in ('completed', 'reopened')
    order by id desc limit 1;
    select * into t from public.tasks where id = v_id;

    if a.id is null or t.id is null
       or a.actor_id is distinct from auth.uid()
       or a.created_at < now() - interval '30 minutes' then
      raise exception 'That change can''t be undone any more';
    end if;

    if a.verb = 'completed' then
      if t.completed_at is null then raise exception 'That task has changed since, so it can''t be undone'; end if;
      update public.tasks set completed_at = null, completed_by = null where id = v_id;
    else
      if t.completed_at is not null then raise exception 'That task has changed since, so it can''t be undone'; end if;
      update public.tasks
      set completed_at = (a.detail ->> 'previous_completed_at')::timestamptz,
          completed_by = (a.detail ->> 'previous_completed_by')::uuid
      where id = v_id;
    end if;
  end loop;
  perform set_config('app.completion_bypass', '', true);
end;
$$;

-- ============================================================================
-- Team management (no more SQL needed to add people)
-- ============================================================================

create policy "leads read access list" on public.allowed_emails
  for select to authenticated using (public.is_lead());

-- Admins can invite anyone; leads can invite members.
create or replace function public.invite_member(p_email text, p_role text default 'member')
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_email    text := lower(btrim(p_email));
  v_existing text;
  v_user     uuid;
begin
  if p_role not in ('member', 'lead', 'admin') then
    raise exception 'Unknown role';
  end if;
  if not (public.is_admin() or (public.is_lead() and p_role = 'member')) then
    raise exception 'Only admins can invite leads or admins. Leads can invite members.';
  end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'That doesn''t look like an email address';
  end if;
  if exists (select 1 from public.profiles where email = v_email) then
    raise exception 'That person is already on the team';
  end if;

  select role into v_existing from public.allowed_emails where email = v_email;
  if v_existing is not null and v_existing <> p_role and not public.is_admin() then
    raise exception 'That email already has an invite. Ask an admin to change it.';
  end if;

  insert into public.allowed_emails (email, role) values (v_email, p_role)
  on conflict (email) do update set role = excluded.role;

  -- Someone removed earlier still has a login: give them their profile back.
  select id into v_user from auth.users where lower(email) = v_email;
  if v_user is not null then
    insert into public.profiles (id, email, name, role)
    values (v_user, v_email, split_part(v_email, '@', 1), p_role)
    on conflict (id) do nothing;
  end if;
end;
$$;

create or replace function public.revoke_invite(p_email text)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_email text := lower(btrim(p_email));
  v_role  text;
begin
  select role into v_role from public.allowed_emails where email = v_email;
  if v_role is null then raise exception 'There''s no invite for that email'; end if;
  if exists (select 1 from public.profiles where email = v_email) then
    raise exception 'That person has already joined. Remove them from the team instead.';
  end if;
  if not (public.is_admin() or (public.is_lead() and v_role = 'member')) then
    raise exception 'Only admins can cancel that invite';
  end if;
  delete from public.allowed_emails where email = v_email;
end;
$$;

create or replace function public.set_member_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_email text;
begin
  if not public.is_admin() then raise exception 'Only admins can change roles'; end if;
  if p_role not in ('member', 'lead', 'admin') then raise exception 'Unknown role'; end if;
  select email into v_email from public.profiles where id = p_user;
  if v_email is null then raise exception 'That person isn''t on the team'; end if;
  if p_user = auth.uid() and p_role <> 'admin'
     and (select count(*) from public.profiles where role = 'admin') <= 1 then
    raise exception 'You''re the only admin. Make someone else an admin first.';
  end if;
  update public.profiles set role = p_role where id = p_user;
  update public.allowed_emails set role = p_role where email = v_email;
end;
$$;

create or replace function public.remove_member(p_user uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_email text;
begin
  if not public.is_admin() then raise exception 'Only admins can remove people'; end if;
  if p_user = auth.uid() then raise exception 'You can''t remove yourself'; end if;
  select email into v_email from public.profiles where id = p_user;
  if v_email is null then raise exception 'That person isn''t on the team'; end if;

  delete from public.allowed_emails where email = v_email;
  -- Remove their login too if allowed; otherwise removing the profile is enough
  -- to lock them out. Their tasks, messages and history stay.
  begin
    delete from auth.users where id = p_user;
  exception when others then
    null;
  end;
  delete from public.profiles where id = p_user;
end;
$$;

create or replace function public.touch_last_seen()
returns void language sql security definer set search_path = public
as $$ update public.profiles set last_seen_at = now() where id = auth.uid(); $$;

revoke execute on function public.revert_completion(bigint[]) from public, anon;
revoke execute on function public.invite_member(text, text) from public, anon;
revoke execute on function public.revoke_invite(text) from public, anon;
revoke execute on function public.set_member_role(uuid, text) from public, anon;
revoke execute on function public.remove_member(uuid) from public, anon;
revoke execute on function public.touch_last_seen() from public, anon;
grant execute on function public.revert_completion(bigint[]) to authenticated;
grant execute on function public.invite_member(text, text) to authenticated;
grant execute on function public.revoke_invite(text) to authenticated;
grant execute on function public.set_member_role(uuid, text) to authenticated;
grant execute on function public.remove_member(uuid) to authenticated;
grant execute on function public.touch_last_seen() to authenticated;

-- ============================================================================
-- Realtime
-- ============================================================================

alter publication supabase_realtime add table public.activity;
