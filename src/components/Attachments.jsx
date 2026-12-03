import { useEffect, useRef } from 'react';
import { downloadLink, formatBytes, isImage, isVideo } from '../lib/attachments.js';

export function PaperclipIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21.44 11.05 12.25 20.24a6 6 0 0 1-8.49-8.49l9.2-9.19a4 4 0 0 1 5.65 5.66l-9.2 9.19a2 2 0 0 1-2.82-2.83l8.49-8.48" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 3v4a1 1 0 0 0 1 1h4" />
      <path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z" />
    </svg>
  );
}

async function download(attachment, onError) {
  try {
    const url = await downloadLink(attachment);
    const a = document.createElement('a');
    a.href = url;
    a.download = attachment.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch (err) {
    onError?.(err.message);
  }
}

/** Pictures, videos and files on a sent message. */
export function MessageAttachments({ attachments, links, onOpenImage, onError }) {
  if (!attachments?.length) return null;
  const images = attachments.filter((a) => isImage(a.type));
  const videos = attachments.filter((a) => isVideo(a.type));
  const files = attachments.filter((a) => !isImage(a.type) && !isVideo(a.type));

  return (
    <div className="attachments">
      {images.length > 0 && (
        <div className={`att-images count-${Math.min(images.length, 4)}`}>
          {images.map((a) => {
            const url = links.get(a.path);
            return (
              <button
                key={a.path}
                type="button"
                className="att-image"
                onClick={() => url && onOpenImage({ attachment: a, url })}
                aria-label={`Open ${a.name}`}
                style={a.width && images.length === 1 ? { aspectRatio: `${a.width} / ${a.height}` } : undefined}
              >
                {url ? <img src={url} alt={a.name} loading="lazy" /> : <span className="att-loading" />}
              </button>
            );
          })}
        </div>
      )}

      {videos.map((a) => {
        const url = links.get(a.path);
        return url ? (
          <video key={a.path} className="att-video" src={url} controls preload="metadata" aria-label={a.name} />
        ) : (
          <span key={a.path} className="att-loading video" />
        );
      })}

      {files.map((a) => (
        <button
          key={a.path}
          type="button"
          className="att-file"
          onClick={() => download(a, onError)}
          title="Download (uses a private link that expires after 2 minutes)"
        >
          <FileIcon />
          <span className="att-file-name">{a.name}</span>
          <span className="att-file-size">{formatBytes(a.size ?? 0)}</span>
        </button>
      ))}
    </div>
  );
}

/** Files chosen but not sent yet. */
export function PendingFiles({ items, onRemove, disabled }) {
  if (!items.length) return null;
  return (
    <ul className="pending-files" aria-label="Files to send">
      {items.map((item) => (
        <li key={item.id} className="pending-file">
          {item.previewUrl ? (
            <img src={item.previewUrl} alt="" />
          ) : (
            <span className="pending-icon">
              <FileIcon />
            </span>
          )}
          <span className="pending-name" title={item.file.name}>
            {item.file.name || 'Pasted image'}
          </span>
          <span className="pending-size">{formatBytes(item.file.size)}</span>
          <button
            type="button"
            className="pending-remove"
            onClick={() => onRemove(item.id)}
            disabled={disabled}
            aria-label={`Remove ${item.file.name}`}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Full-size picture viewer. */
export function Lightbox({ item, onClose, onError }) {
  const dialog = useRef(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="lightbox"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current.close();
      }}
      aria-label={item.attachment.name}
    >
      <img src={item.url} alt={item.attachment.name} />
      <div className="lightbox-bar">
        <span className="lightbox-name">
          {item.attachment.name}
          <span className="lightbox-note">Private link · expires 1 hour after opening</span>
        </span>
        <button type="button" onClick={() => download(item.attachment, onError)}>
          Download
        </button>
        <button type="button" onClick={() => dialog.current.close()} autoFocus>
          Close
        </button>
      </div>
    </dialog>
  );
}
