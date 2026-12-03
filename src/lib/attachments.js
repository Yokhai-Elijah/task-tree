// Uploading and showing chat attachments (Supabase Storage, private bucket).

import { supabase } from './supabase.js';

export const BUCKET = 'chat-uploads';
export const MAX_FILES = 10;
export const MAX_BYTES = 20 * 1024 * 1024; // must match the bucket's limit

const RESIZE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_DIMENSION = 2400; // px on the long side; plenty for phone photos of hardware
const LINK_LIFETIME = 60 * 60; // signed links stop working after 1 hour

export const isImage = (type = '') => type.startsWith('image/') && !/hei[cf]/.test(type);
export const isVideo = (type = '') => type.startsWith('video/');

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Folder for a thread: "team" for the team channel, "task-<id>" for a task. */
export const scopeFor = (taskId) => (taskId == null ? 'team' : `task-${taskId}`);

function safeName(name) {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[^\w.\- ]+/g, '')
    .trim()
    .replace(/\s+/g, '-');
  return (cleaned || 'file').slice(-80);
}

/**
 * Shrinks big photos before upload so phone pictures don't eat the storage
 * quota. Small images, GIFs and non-images are left untouched.
 * Returns { blob, name, type, width?, height? }.
 */
export async function prepareFile(file) {
  const base = { blob: file, name: file.name || 'pasted-image.png', type: file.type || 'application/octet-stream' };
  if (!RESIZE_TYPES.has(file.type)) return base;

  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return base; // can't decode: upload as-is
  }
  const { width, height } = bitmap;
  const longSide = Math.max(width, height);
  const tooBig = file.size > 1.5 * 1024 * 1024 || longSide > MAX_DIMENSION;
  if (!tooBig) {
    bitmap.close?.();
    return { ...base, width, height };
  }

  const scale = Math.min(1, MAX_DIMENSION / longSide);
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();

  // Screenshots (PNG) stay PNG unless they're huge; photos become JPEG.
  const keepPng = file.type === 'image/png' && file.size < 3 * 1024 * 1024;
  const type = keepPng ? 'image/png' : 'image/jpeg';
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.85));
  if (!blob || blob.size >= file.size) return { ...base, width, height };
  const name = keepPng ? base.name : base.name.replace(/\.(png|webp|jpe?g)$/i, '') + '.jpg';
  return { blob, name, type, width: w, height: h };
}

/**
 * Uploads files into the thread's folder. Calls onProgress(done, total).
 * Returns attachment records to store on the message. If any upload fails,
 * the ones that succeeded are removed again and the error is thrown.
 */
export async function uploadAttachments(files, { taskId, userId, onProgress }) {
  const uploaded = [];
  try {
    for (let i = 0; i < files.length; i++) {
      onProgress?.(i, files.length);
      const prepared = await prepareFile(files[i]);
      if (prepared.blob.size > MAX_BYTES) {
        throw new Error(`"${prepared.name}" is ${formatBytes(prepared.blob.size)}. The limit is ${formatBytes(MAX_BYTES)}.`);
      }
      const path = `${scopeFor(taskId)}/${userId}/${crypto.randomUUID()}-${safeName(prepared.name)}`;
      const { error } = await supabase.storage.from(BUCKET).upload(path, prepared.blob, {
        contentType: prepared.type,
        cacheControl: '31536000',
        upsert: false,
      });
      if (error) throw new Error(friendlyStorageError(error, prepared.name));
      uploaded.push({
        path,
        name: prepared.name,
        type: prepared.type,
        size: prepared.blob.size,
        ...(prepared.width ? { width: prepared.width, height: prepared.height } : {}),
      });
    }
    onProgress?.(files.length, files.length);
    return uploaded;
  } catch (err) {
    if (uploaded.length) await removeFiles(uploaded.map((u) => u.path));
    throw err;
  }
}

function friendlyStorageError(error, name) {
  const msg = error.message || '';
  if (/mime|type/i.test(msg)) return `"${name}" is a file type that can't be shared here.`;
  if (/size|large|exceed/i.test(msg)) return `"${name}" is too large. The limit is ${formatBytes(MAX_BYTES)}.`;
  if (/row-level|security|unauthor/i.test(msg)) return "You don't have permission to upload here.";
  return `Couldn't upload "${name}". ${msg}`;
}

export async function removeFiles(paths) {
  if (!paths.length) return;
  await supabase.storage.from(BUCKET).remove(paths);
}

// Signed links are cached so re-renders don't ask Supabase again.
const linkCache = new Map(); // path -> { url, expires }

/** Returns a Map of path -> viewable URL for the given paths. */
export async function signedLinks(paths) {
  const now = Date.now();
  const missing = [...new Set(paths)].filter((p) => !(linkCache.get(p)?.expires > now + 60_000));
  if (missing.length) {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(missing, LINK_LIFETIME);
    if (!error) {
      for (const item of data ?? []) {
        if (item.signedUrl) linkCache.set(item.path, { url: item.signedUrl, expires: now + LINK_LIFETIME * 1000 });
      }
    }
  }
  return new Map(paths.filter((p) => linkCache.has(p)).map((p) => [p, linkCache.get(p).url]));
}

/** A short-lived link that downloads the file under its original name. */
export async function downloadLink(attachment) {
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(attachment.path, 120, { download: attachment.name });
  if (error) throw new Error(`Couldn't get "${attachment.name}". ${error.message}`);
  return data.signedUrl;
}
