-- Security hardening. Run once in the Supabase SQL editor, after the earlier
-- migrations.

-- ============================================================================
-- 1. Only a confirmed email gets a profile (and therefore any access)
-- ============================================================================
-- Before: an account was given its profile, and its role, the moment it was
-- created. If "Confirm email" were ever switched off in Supabase, someone could
-- sign up with an invited email they don't own (using a password, through the
-- API) and inherit that invite's role. Now the profile is only created once the
-- email is confirmed: Google confirms it at sign-in, a magic link confirms it
-- when clicked. Unconfirmed accounts have no profile and see nothing.

create or replace function public.create_profile_for_auth_user(p_id uuid, p_email text, p_meta jsonb)
returns void language plpgsql security definer set search_path = public
as $$
declare
  allowed_role text;
begin
  select role into allowed_role from public.allowed_emails where email = lower(p_email);
  if allowed_role is null then
    return; -- invite was cancelled in the meantime
  end if;
  insert into public.profiles (id, email, name, role)
  values (
    p_id,
    lower(p_email),
    left(coalesce(
      nullif(p_meta ->> 'full_name', ''),
      nullif(p_meta ->> 'name', ''),
      split_part(p_email, '@', 1)
    ), 80),
    allowed_role
  )
  on conflict (id) do nothing;
end;
$$;

revoke execute on function public.create_profile_for_auth_user(uuid, text, jsonb) from public, anon, authenticated;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if not exists (select 1 from public.allowed_emails where email = lower(new.email)) then
    raise exception 'This email is not on the team access list';
  end if;
  if new.email_confirmed_at is not null then
    perform public.create_profile_for_auth_user(new.id, new.email, new.raw_user_meta_data);
  end if;
  return new;
end;
$$;

create or replace function public.handle_user_confirmed()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null then
    perform public.create_profile_for_auth_user(new.id, new.email, new.raw_user_meta_data);
  end if;
  return new;
end;
$$;

create trigger on_auth_user_confirmed
  after update of email_confirmed_at on auth.users
  for each row execute function public.handle_user_confirmed();

-- ============================================================================
-- 2. Live updates and "who's online" are for team members only
-- ============================================================================
-- The app now opens every live channel as private. These rules decide who may
-- join (select) and who may publish their online status (insert). After running
-- this, turn off "Allow public access" in Supabase → Realtime → Settings so
-- public channels can't be used at all.

create policy "team members can join live channels" on realtime.messages
  for select to authenticated
  using (public.is_member());

create policy "team members can share online status" on realtime.messages
  for insert to authenticated
  with check (public.is_member() and realtime.messages.extension = 'presence');

-- ============================================================================
-- 3. Belt and braces for the public (signed-out) role
-- ============================================================================

revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
-- Tables added in future aren't opened to signed-out visitors automatically.
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
