import { useEffect, useRef } from 'react';
import { binTask, purgeTask, restoreTask } from '../lib/actions.js';
import { TYPE_LABEL } from '../lib/graph.js';
import { timeAgo } from '../lib/dates.js';
import Icon from './Icons.jsx';
import { useConfirm } from '../lib/confirm.jsx';
import { isLead as isLeadRole } from '../lib/roles.js';

export default function BinDialog({ binned, profilesById, me, onClose, onRestored, run }) {
  const dialog = useRef(null);
  const isLead = isLeadRole(me);
  const confirm = useConfirm();

  useEffect(() => {
    dialog.current.showModal();
  }, []);

  const canRestore = (t) => isLead || t.created_by === me.id;

  function restore(t) {
    run(() => restoreTask(t.id), `Restored "${t.title}".`, {
      undoLabel: `restore "${t.title}"`,
      undo: () => binTask(t.id),
    }).then((r) => {
      if (r) {
        dialog.current?.close();
        onRestored(t.id);
      }
    });
  }

  async function purge(t) {
    const ok = await confirm({
      title: 'Delete for good?',
      message: `"${t.title}", its discussion and its files will be permanently deleted. This can't be undone.`,
      confirmLabel: 'Delete for good',
      tone: 'danger',
    });
    if (!ok) return;
    run(() => purgeTask(t.id), 'Deleted for good.');
  }

  async function emptyBin() {
    const ok = await confirm({
      title: 'Empty the bin?',
      message: `All ${binned.length} tasks in the bin, with their discussions and files, will be permanently deleted. This can't be undone.`,
      confirmLabel: 'Empty bin',
      tone: 'danger',
    });
    if (!ok) return;
    run(async () => {
      for (const t of binned) await purgeTask(t.id);
    }, 'Bin emptied.');
  }

  return (
    <dialog ref={dialog} className="dialog bin-dialog" onClose={onClose} aria-labelledby="bin-heading">
      <div className="dialog-head">
        <h2 id="bin-heading">
          <Icon name="bin" /> Recycle bin
        </h2>
        <button className="icon-button" onClick={() => dialog.current.close()} aria-label="Close">
          <Icon name="close" />
        </button>
      </div>
      <p className="muted small">
        Binned tasks are hidden from the tree, along with their lines. Restore puts them back exactly as they were.
        {isLead ? ' Leads can delete them for good.' : ''}
      </p>

      {binned.length === 0 ? (
        <p className="empty-note">The bin is empty.</p>
      ) : (
        <ul className="bin-list">
          {binned.map((t) => (
            <li key={t.id} className="bin-item">
              <div className="bin-main">
                <strong>{t.title}</strong>
                <span className="muted small">
                  #{t.id} · {TYPE_LABEL[t.type]} · binned by {profilesById.get(t.deleted_by)?.name ?? 'someone'}{' '}
                  {timeAgo(t.deleted_at)}
                </span>
              </div>
              <div className="bin-actions">
                {canRestore(t) && (
                  <button className="small-button" onClick={() => restore(t)}>
                    Restore
                  </button>
                )}
                {isLead && (
                  <button className="small-button danger-text" onClick={() => purge(t)}>
                    Delete
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {isLead && binned.length > 1 && (
        <div className="row end">
          <button className="danger" onClick={emptyBin}>
            Empty bin
          </button>
        </div>
      )}
    </dialog>
  );
}
