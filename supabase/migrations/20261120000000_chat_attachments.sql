-- Chat attachments: pictures, videos and files in task threads and the team channel.
-- Run once in the Supabase SQL editor, after the init migration.
--
-- Files live in a private Storage bucket. Each file's path is
--   <scope>/<uploader's user id>/<random id>-<file name>
-- where <scope> is "team" or "task-<id>". The uploader's id in the path is what
-- the rules below use to decide who may delete a file.

-- ============================================================================
-- Messages can carry attachments, and may have no text if they do
-- ============================================================================

alter table public.messages
  add column attachments jsonb not null default '[]'::jsonb;

alter table public.messages drop constraint messages_body_check;
alter table public.messages
  add constraint messages_body_length check (char_length(body) <= 4000),
  add constraint messages_attachments_list check (
    jsonb_typeof(attachments) = 'array' and jsonb_array_length(attachments) <= 10
  ),
  add constraint messages_has_content check (
    char_length(btrim(body)) > 0 or jsonb_array_length(attachments) > 0
  );

-- Each attachment must be a file the sender uploaded themselves.
create or replace function public.validate_message_attachments()
returns trigger language plpgsql
as $$
declare
  a jsonb;
begin
  for a in select value from jsonb_array_elements(new.attachments) loop
    if jsonb_typeof(a) <> 'object'
       or coalesce(a ->> 'path', '') = ''
       or coalesce(a ->> 'name', '') = '' then
      raise exception 'Each attachment needs a path and a name';
    end if;
    if auth.uid() is not null and split_part(a ->> 'path', '/', 2) <> auth.uid()::text then
      raise exception 'You can only attach files you uploaded';
    end if;
  end loop;
  return new;
end;
$$;

create trigger messages_validate_attachments
  before insert or update on public.messages
  for each row execute function public.validate_message_attachments();

-- ============================================================================
-- Storage bucket
-- ============================================================================

-- Private (files need a signed link), 20 MB per file. The type list blocks web
-- pages and SVGs, which can carry scripts; everything a team normally shares is
-- allowed, including CAD and data files that browsers report as octet-stream.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chat-uploads',
  'chat-uploads',
  false,
  20971520,
  array[
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif',
    'video/mp4', 'video/quicktime', 'video/webm',
    'application/pdf', 'text/plain', 'text/csv', 'application/json',
    'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip', 'application/x-zip-compressed',
    'application/octet-stream'
  ]
)
on conflict (id) do nothing;

-- Members can see every file; upload only into their own folder; delete their
-- own files (leads can delete any).
create policy "members read chat uploads" on storage.objects
  for select to authenticated
  using (bucket_id = 'chat-uploads' and public.is_member());

create policy "members upload to own folder" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'chat-uploads'
    and public.is_member()
    and (storage.foldername(name))[2] = auth.uid()::text
  );

create policy "delete own uploads or lead" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'chat-uploads'
    and public.is_member()
    and ((storage.foldername(name))[2] = auth.uid()::text or public.is_lead())
  );
