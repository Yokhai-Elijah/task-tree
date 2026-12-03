-- Owner role and key-task flags. Run once in the Supabase SQL editor, after the
-- earlier migrations.
--
-- Owner: exactly one person, with full access. Nobody (not even an admin) can
-- remove the owner or change their role. The owner can hand ownership to
-- someone else, which makes the old owner an admin. The first admin who joined
-- becomes the owner when this runs.
--
-- Key tasks: admins (and the owner) can flag important tasks. Everyone sees the
-- flag; only admins can set or clear it.

-- ============================================================================
-- Owner role
-- ============================================================================

alter table public.profiles drop constraint profiles_role_check;
alter table public.profiles
  add constraint profiles_role_check check (role in ('member', 'lead', 'admin', 'owner'));
alter table public.allowed_emails drop constraint allowed_emails_role_check;
alter table public.allowed_emails
  add constraint allowed_emails_role_check check (role in ('member', 'lead', 'admin', 'owner'));

-- There can only ever be one owner.
create unique index profiles_one_owner on public.profiles ((role)) where role = 'owner';

-- The owner counts as an admin and a lead everywhere.
create or replace function public.is_lead()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.profiles where id = auth.uid() and role in ('lead', 'admin', 'owner')) $$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.profiles where id = auth.uid() and role in ('admin', 'owner')) $$;

create or replace function public.is_owner()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'owner') $$;

revoke execute on function public.is_owner() from public, anon;
grant execute on function public.is_owner() to authenticated;

-- Make the earliest admin the owner (once).
update public.profiles set role = 'owner'
where id = (select id from public.profiles where role = 'admin' order by created_at, id limit 1)
  and not exists (select 1 from public.profiles where role = 'owner');
update public.allowed_emails a set role = 'owner'
from public.profiles p
where p.role = 'owner' and a.email = p.email;

-- Admins manage invites, but never the owner's row, and can't create owners.
drop policy "admins manage access list" on public.allowed_emails;
create policy "admins add invites" on public.allowed_emails
  for insert to authenticated with check (public.is_admin() and role <> 'owner');
create policy "admins edit invites" on public.allowed_emails
  for update to authenticated
  using (public.is_admin() and role <> 'owner')
  with check (public.is_admin() and role <> 'owner');
create policy "admins delete invites" on public.allowed_emails
  for delete to authenticated using (public.is_admin() and role <> 'owner');

create or replace function public.set_member_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_email text;
  v_role  text;
begin
  if not public.is_admin() then raise exception 'Only admins can change roles'; end if;
  if p_role = 'owner' then
    raise exception 'Only the owner can hand over ownership, from the Team page';
  end if;
  if p_role not in ('member', 'lead', 'admin') then raise exception 'Unknown role'; end if;
  select email, role into v_email, v_role from public.profiles where id = p_user;
  if v_email is null then raise exception 'That person isn''t on the team'; end if;
  if v_role = 'owner' then
    raise exception 'The owner''s role can''t be changed. The owner can hand over ownership instead.';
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
  v_role  text;
begin
  if not public.is_admin() then raise exception 'Only admins can remove people'; end if;
  if p_user = auth.uid() then raise exception 'You can''t remove yourself'; end if;
  select email, role into v_email, v_role from public.profiles where id = p_user;
  if v_email is null then raise exception 'That person isn''t on the team'; end if;
  if v_role = 'owner' then raise exception 'The owner can''t be removed'; end if;

  delete from public.allowed_emails where email = v_email;
  begin
    delete from auth.users where id = p_user;
  exception when others then
    null;
  end;
  delete from public.profiles where id = p_user;
end;
$$;

create or replace function public.transfer_ownership(p_user uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_email text;
  v_me    text;
begin
  if not public.is_owner() then raise exception 'Only the owner can hand over ownership'; end if;
  if p_user = auth.uid() then raise exception 'You''re already the owner'; end if;
  select email into v_email from public.profiles where id = p_user;
  if v_email is null then raise exception 'That person isn''t on the team'; end if;
  select email into v_me from public.profiles where id = auth.uid();

  update public.profiles set role = 'admin' where id = auth.uid();
  update public.profiles set role = 'owner' where id = p_user;
  update public.allowed_emails set role = 'admin' where email = v_me;
  update public.allowed_emails set role = 'owner' where email = v_email;
end;
$$;

revoke execute on function public.transfer_ownership(uuid) from public, anon;
grant execute on function public.transfer_ownership(uuid) to authenticated;

-- ============================================================================
-- Key tasks
-- ============================================================================

alter table public.tasks
  add column flagged    boolean not null default false,
  add column flagged_by uuid references public.profiles (id) on delete set null,
  add column flagged_at timestamptz;

create or replace function public.tasks_before_insert()
returns trigger language plpgsql
as $$
begin
  new.created_by   := auth.uid();
  new.created_at   := now();
  new.updated_at   := now();
  new.completed_at := null;
  new.completed_by := null;
  new.flagged      := false;
  new.flagged_by   := null;
  new.flagged_at   := null;
  return new;
end;
$$;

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

  -- Key-task flag: admins only; the server records who and when.
  if new.flagged is distinct from old.flagged then
    if auth.uid() is not null and not public.is_admin() then
      raise exception 'Only admins can flag key tasks';
    end if;
    new.flagged_by := case when new.flagged then auth.uid() end;
    new.flagged_at := case when new.flagged then now() end;
  else
    new.flagged_by := old.flagged_by;
    new.flagged_at := old.flagged_at;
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

-- History for flags (added to the existing after-update trigger).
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

  if new.flagged is distinct from old.flagged then
    perform public.log_activity(case when new.flagged then 'flagged' else 'unflagged' end, new.id, new.title);
  end if;

  if new.title is distinct from old.title then
    perform public.log_activity('renamed', new.id, new.title, null, jsonb_build_object('from', old.title));
  end if;

  if new.start_date is distinct from old.start_date or new.due_date is distinct from old.due_date then
    perform public.log_activity('dates_changed', new.id, new.title, null,
      jsonb_build_object('start_date', new.start_date, 'due_date', new.due_date));
  end if;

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
