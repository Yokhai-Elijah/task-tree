-- Security self-check. Paste into the Supabase SQL editor and run any time.
-- Healthy result: exactly ONE row, naming the owner and admins. Any other row is a
-- problem to fix (or to ask about).

select 'PROBLEM: table without row-level security: ' || tablename as finding
from pg_tables
where schemaname = 'public' and not rowsecurity

union all
select distinct 'PROBLEM: signed-out visitors can access table: ' || table_name
from information_schema.role_table_grants
where grantee = 'anon' and table_schema = 'public'

union all
select 'PROBLEM: privileged function open to signed-out visitors: ' || p.proname
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.prosecdef
  and p.prorettype <> 'trigger'::regtype
  and p.proname not in ('is_member', 'is_lead', 'is_admin')
  and has_function_privilege('anon', p.oid, 'execute')

union all
select 'PROBLEM: privileged function without a fixed search_path: ' || p.proname
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.prosecdef
  and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')

union all
select 'PROBLEM: signed-in users can write history directly'
where has_table_privilege('authenticated', 'public.activity', 'insert')
   or has_table_privilege('authenticated', 'public.activity', 'update')
   or has_table_privilege('authenticated', 'public.activity', 'delete')

union all
select 'PROBLEM: signed-in users can change roles directly'
where has_column_privilege('authenticated', 'public.profiles', 'role', 'update')

union all
select 'PROBLEM: chat-uploads bucket is public'
where exists (select 1 from storage.buckets where id = 'chat-uploads' and public)

union all
select 'PROBLEM: there is no owner. Make one with: update profiles set role = ''owner'' where email = ''you@example.com'';'
where not exists (select 1 from public.profiles where role = 'owner')

union all
select 'OK. Owner: ' || coalesce((select email from public.profiles where role = 'owner'), 'none')
    || ' · Admins: ' || coalesce(string_agg(email, ', ' order by email), 'none')
from public.profiles
where role = 'admin';
