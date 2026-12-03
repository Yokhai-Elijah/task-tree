// Every write to the database goes through here, so error handling is in one place.
// Each function throws an Error with a message that's safe to show the user.

import { supabase } from './supabase.js';
import { removeFiles } from './attachments.js';

function friendly(error) {
  if (!error) return 'Something went wrong.';
  if (error.code === '23505') return 'That already exists.';
  if (error.code === '42501') return "You don't have permission to do that.";
  if (error.code === '23514') return 'That value is not allowed (check its length or format).';
  // Messages raised by our own database triggers are already written for people.
  return error.message || 'Something went wrong.';
}

function check({ data, error }) {
  if (error) throw new Error(friendly(error));
  return data;
}

// RLS makes a forbidden update/delete affect zero rows rather than error, so we
// ask for the affected rows back and complain if there are none.
function expectRows(result, message) {
  const rows = check(result);
  if (!rows || rows.length === 0) throw new Error(message);
  return rows;
}

export async function createTask({ title, type, position, prerequisiteOf = null, dependentOf = null }) {
  return check(
    await supabase.rpc('create_task', {
      p_title: title,
      p_type: type,
      p_x: position.x,
      p_y: position.y,
      p_prerequisite_of: prerequisiteOf,
      p_dependent_of: dependentOf,
    }),
  );
}

export async function insertTaskBetween({ prerequisiteId, dependentId, title, type, position }) {
  return check(
    await supabase.rpc('insert_task_between', {
      p_prerequisite_id: prerequisiteId,
      p_dependent_id: dependentId,
      p_title: title,
      p_type: type,
      p_x: position.x,
      p_y: position.y,
    }),
  );
}

export async function updateTask(id, fields) {
  return expectRows(
    await supabase.from('tasks').update(fields).eq('id', id).select(),
    'That task could not be updated. It may have been deleted.',
  );
}

export async function moveTasks(moves) {
  await Promise.all(
    moves.map(async (m) =>
      check(await supabase.from('tasks').update({ x: Math.round(m.x), y: Math.round(m.y) }).eq('id', m.id)),
    ),
  );
}

export async function setCompleted(id, done) {
  // The server replaces this timestamp with its own and records who did it.
  return updateTask(id, { completed_at: done ? new Date().toISOString() : null });
}

/** Move a task to the recycle bin (its creator or a lead). */
export async function binTask(id) {
  return expectRows(
    await supabase.from('tasks').update({ deleted_at: new Date().toISOString() }).eq('id', id).select('id'),
    'Only the person who created this task, or a lead, can move it to the bin.',
  );
}

export async function restoreTask(id) {
  return expectRows(
    await supabase.from('tasks').update({ deleted_at: null }).eq('id', id).select('id'),
    'Only the person who created this task, or a lead, can restore it.',
  );
}

/** Permanently delete a binned task and its chat files (leads only). */
export async function purgeTask(id) {
  // Note the task's chat files first: deleting the task removes its messages.
  const { data: withFiles } = await supabase.from('messages').select('attachments').eq('task_id', id);
  const rows = expectRows(
    await supabase.from('tasks').delete().eq('id', id).select('id'),
    'Only leads can permanently delete tasks, and only from the bin.',
  );
  const paths = (withFiles ?? []).flatMap((m) => (m.attachments ?? []).map((a) => a.path));
  if (paths.length) await removeFiles(paths).catch(() => {});
  return rows;
}

/** Undo your latest complete/reopen on these tasks (restores who completed them). */
export async function revertCompletion(ids) {
  return check(await supabase.rpc('revert_completion', { p_ids: ids }));
}

export async function setDates(id, start, due) {
  return updateTask(id, { start_date: start || null, due_date: due || null });
}

export async function touchLastSeen() {
  return check(await supabase.rpc('touch_last_seen'));
}

export async function setStatusText(userId, text) {
  return expectRows(
    await supabase.from('profiles').update({ status_text: text }).eq('id', userId).select('id'),
    'Could not update your status.',
  );
}

export async function inviteMember(email, role) {
  return check(await supabase.rpc('invite_member', { p_email: email, p_role: role }));
}

export async function revokeInvite(email) {
  return check(await supabase.rpc('revoke_invite', { p_email: email }));
}

export async function setMemberRole(userId, role) {
  return check(await supabase.rpc('set_member_role', { p_user: userId, p_role: role }));
}

export async function transferOwnership(userId) {
  return check(await supabase.rpc('transfer_ownership', { p_user: userId }));
}

/** Flag or unflag a key task (admins only; the database checks). */
export async function setFlag(id, flagged) {
  return updateTask(id, { flagged });
}

export async function removeMember(userId) {
  return check(await supabase.rpc('remove_member', { p_user: userId }));
}

export async function listInvites() {
  return check(await supabase.from('allowed_emails').select('*').order('added_at', { ascending: false }));
}

export async function addDependency(prerequisiteId, dependentId) {
  return check(
    await supabase.from('dependencies').insert({ prerequisite_id: prerequisiteId, dependent_id: dependentId }),
  );
}

export async function removeDependency(prerequisiteId, dependentId) {
  return expectRows(
    await supabase
      .from('dependencies')
      .delete()
      .match({ prerequisite_id: prerequisiteId, dependent_id: dependentId })
      .select(),
    'That dependency no longer exists.',
  );
}

export async function assign(taskId, userId) {
  return check(await supabase.from('task_assignees').insert({ task_id: taskId, user_id: userId }));
}

export async function unassign(taskId, userId) {
  return expectRows(
    await supabase.from('task_assignees').delete().match({ task_id: taskId, user_id: userId }).select(),
    'Only leads can remove other people from a task.',
  );
}

export async function addLink(taskId, label, url) {
  return check(await supabase.from('task_links').insert({ task_id: taskId, label, url }).select().single());
}

export async function removeLink(id) {
  return expectRows(
    await supabase.from('task_links').delete().eq('id', id).select('id'),
    'You can only remove links you added (leads can remove any).',
  );
}

export async function postMessage(taskId, body, attachments = []) {
  return check(await supabase.from('messages').insert({ task_id: taskId, body, attachments }).select().single());
}

/** Deletes a message, then the files attached to it. */
export async function deleteMessage(message) {
  expectRows(
    await supabase.from('messages').delete().eq('id', message.id).select('id'),
    'You can only delete your own messages (leads can delete any).',
  );
  const paths = (message.attachments ?? []).map((a) => a.path);
  if (paths.length) await removeFiles(paths).catch(() => {});
}

export async function renameSelf(userId, name) {
  return expectRows(
    await supabase.from('profiles').update({ name }).eq('id', userId).select(),
    'Could not update your name.',
  );
}
