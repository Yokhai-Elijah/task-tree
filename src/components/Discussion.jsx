import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { deleteMessage, postMessage } from '../lib/actions.js';
import { useToast } from '../lib/toast.jsx';
import {
  MAX_BYTES,
  MAX_FILES,
  formatBytes,
  isImage,
  isVideo,
  removeFiles,
  signedLinks,
  uploadAttachments,
} from '../lib/attachments.js';
import { Lightbox, MessageAttachments, PaperclipIcon, PendingFiles } from './Attachments.jsx';
import { Avatar } from './Header.jsx';
import { useConfirm } from '../lib/confirm.jsx';
import { isLead } from '../lib/roles.js';
import Icon from './Icons.jsx';

const PAGE = 200;
// Images get shrunk before upload, so only other files are checked up front.
const RESIZABLE = new Set(['image/jpeg', 'image/png', 'image/webp']);

function when(iso) {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** A live message thread with attachments. taskId = null is the team channel. */
export default function Discussion({ taskId, profilesById, me, presence }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [messages, setMessages] = useState(null);
  const [text, setText] = useState('');
  const [pending, setPending] = useState([]); // { id, file, previewUrl }
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState(null); // { done, total }
  const [links, setLinks] = useState(() => new Map());
  const [viewing, setViewing] = useState(null);
  const [dragging, setDragging] = useState(false);
  const listRef = useRef(null);
  const fileInput = useRef(null);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  // ---- Load and subscribe ----
  useEffect(() => {
    let cancelled = false;
    setMessages(null);

    let query = supabase.from('messages').select('*');
    query = taskId == null ? query.is('task_id', null) : query.eq('task_id', taskId);
    query
      .order('created_at', { ascending: false })
      .limit(PAGE)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) toast(error.message, 'error');
        setMessages((data ?? []).reverse());
      });

    // Realtime can't filter on "task_id is null", so filter here.
    const belongs = (m) => (m.task_id ?? null) === (taskId ?? null);
    const channel = supabase
      .channel(`messages-${taskId ?? 'team'}-${Math.random().toString(36).slice(2)}`, { config: { private: true } })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, ({ new: m }) => {
        if (!belongs(m)) return;
        setMessages((prev) => (prev && !prev.some((p) => p.id === m.id) ? [...prev, m] : prev));
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, ({ old }) => {
        setMessages((prev) => prev?.filter((p) => p.id !== old.id) ?? prev);
      })
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [taskId, toast]);

  // ---- Viewable links for pictures and videos ----
  // Links are private and stop working after an hour, so they're renewed every
  // few minutes while the thread is open. The files themselves don't expire.
  useEffect(() => {
    if (!messages) return undefined;
    const paths = messages.flatMap((m) =>
      (m.attachments ?? []).filter((a) => isImage(a.type) || isVideo(a.type)).map((a) => a.path),
    );
    if (paths.length === 0) return undefined;
    let cancelled = false;
    const refreshLinks = () =>
      signedLinks(paths).then((map) => {
        if (!cancelled) setLinks(map);
      });
    refreshLinks();
    const timer = setInterval(refreshLinks, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [messages]);

  // Keep the newest message in view.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages?.length, links.size]);

  // Free preview images when leaving the thread.
  useEffect(
    () => () => {
      for (const p of pendingRef.current) if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
    },
    [],
  );

  // ---- Choosing files ----
  const addFiles = useCallback(
    (fileList) => {
      const incoming = [...fileList];
      if (!incoming.length) return;
      const room = MAX_FILES - pendingRef.current.length;
      if (room <= 0) {
        toast(`You can attach up to ${MAX_FILES} files per message.`, 'error');
        return;
      }
      const accepted = [];
      for (const file of incoming.slice(0, room)) {
        if (file.size > MAX_BYTES && !RESIZABLE.has(file.type)) {
          toast(`"${file.name}" is ${formatBytes(file.size)}. The limit is ${formatBytes(MAX_BYTES)}.`, 'error');
          continue;
        }
        accepted.push({
          id: crypto.randomUUID(),
          file,
          previewUrl: isImage(file.type) ? URL.createObjectURL(file) : null,
        });
      }
      if (incoming.length > room) toast(`Only the first ${room} files were added (limit ${MAX_FILES}).`, 'error');
      setPending((prev) => [...prev, ...accepted]);
    },
    [toast],
  );

  function removePending(id) {
    setPending((prev) => {
      const item = prev.find((p) => p.id === id);
      if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  }

  function clearPending() {
    for (const p of pending) if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
    setPending([]);
  }

  function onPaste(e) {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  }

  const dragHandlers = {
    onDragEnter: (e) => {
      if ([...e.dataTransfer.types].includes('Files')) {
        e.preventDefault();
        setDragging(true);
      }
    },
    onDragOver: (e) => {
      if ([...e.dataTransfer.types].includes('Files')) e.preventDefault();
    },
    onDragLeave: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false);
    },
    onDrop: (e) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      setDragging(false);
      addFiles(e.dataTransfer.files);
    },
  };

  // ---- Sending and deleting ----
  async function send(e) {
    e?.preventDefault();
    const body = text.trim();
    if ((!body && pending.length === 0) || sending) return;
    setSending(true);
    let attachments = [];
    try {
      if (pending.length) {
        attachments = await uploadAttachments(
          pending.map((p) => p.file),
          { taskId, userId: me.id, onProgress: (done, total) => setProgress({ done, total }) },
        );
      }
      const m = await postMessage(taskId, body, attachments);
      setText('');
      clearPending();
      setMessages((prev) => (prev && !prev.some((p) => p.id === m.id) ? [...prev, m] : prev));
    } catch (err) {
      if (attachments.length) await removeFiles(attachments.map((a) => a.path)).catch(() => {});
      toast(err.message, 'error');
    } finally {
      setSending(false);
      setProgress(null);
    }
  }

  async function remove(m) {
    const n = m.attachments?.length ?? 0;
    const extra = n ? ` and its ${n === 1 ? 'attachment' : `${n} attachments`}` : '';
    const ok = await confirm({
      title: 'Delete message?',
      message: `This message${extra} will be deleted for everyone.`,
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await deleteMessage(m);
      setMessages((prev) => prev.filter((p) => p.id !== m.id));
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  const canDelete = (m) => m.author_id === me.id || isLead(me);
  const sendLabel = progress
    ? `Uploading ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`
    : sending
      ? 'Sending…'
      : 'Send';

  return (
    <div className={`discussion ${dragging ? 'is-dragging' : ''}`} {...dragHandlers}>
      <div className="messages" ref={listRef}>
        {messages === null && <p className="muted small">Loading…</p>}
        {messages?.length === 0 && (
          <p className="empty-note">No messages yet. Ask a question, share a photo, or record a decision.</p>
        )}
        {messages?.map((m) => {
          const author = profilesById.get(m.author_id);
          return (
            <article key={m.id} className={`message ${m.author_id === me.id ? 'mine' : ''}`}>
              <Avatar person={author ?? { name: '?' }} presence={presence} />
              <div className="message-body">
                <div className="message-meta">
                  <strong>{author?.name ?? 'Former member'}</strong>
                  <span className="muted">{when(m.created_at)}</span>
                  {canDelete(m) && (
                    <button className="icon-button" title="Delete message" onClick={() => remove(m)}>
                      ×
                    </button>
                  )}
                </div>
                {m.body && <div className="message-text">{m.body}</div>}
                <MessageAttachments
                  attachments={m.attachments}
                  links={links}
                  onOpenImage={setViewing}
                  onError={(msg) => toast(msg, 'error')}
                />
              </div>
            </article>
          );
        })}
      </div>

      <form className="compose" onSubmit={send}>
        <PendingFiles items={pending} onRemove={removePending} disabled={sending} />
        {pending.length > 0 && (
          <p className="attach-note">
            <Icon name="lock" size={13} />
            <span>
              Files are private to the team and stay until the message is deleted. Links to them only work inside the app
              and expire after 1 hour, so share the task, not a file link.
            </span>
          </p>
        )}
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          maxLength={4000}
          placeholder="Write a message, or paste a screenshot"
          aria-label="New message"
        />
        <div className="compose-bar">
          <button
            type="button"
            className="attach-button"
            onClick={() => fileInput.current.click()}
            disabled={sending}
            title="Attach pictures or files"
          >
            <PaperclipIcon /> Attach
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <span className="compose-hint">Enter to send · Shift+Enter for a new line</span>
          <button type="submit" className="primary" disabled={sending || (!text.trim() && pending.length === 0)}>
            {sendLabel}
          </button>
        </div>
      </form>

      {dragging && <div className="drop-overlay">Drop files to attach</div>}
      {viewing && <Lightbox item={viewing} onClose={() => setViewing(null)} onError={(msg) => toast(msg, 'error')} />}
    </div>
  );
}
