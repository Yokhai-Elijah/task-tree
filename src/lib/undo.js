// A small undo stack for this browser session. Each entry knows how to reverse
// one action (move, create, connect, complete, bin...).

import { useSyncExternalStore } from 'react';

const LIMIT = 30;
let stack = [];
const listeners = new Set();
const emit = () => listeners.forEach((l) => l());

/** Remember how to undo something. label reads like "Undo move". */
export function pushUndo(label, undo) {
  stack = [...stack.slice(-(LIMIT - 1)), { label, undo, at: Date.now() }];
  emit();
}

/** Undo the most recent action. Returns its label, or null if there was nothing. */
export async function undoLast() {
  const entry = stack.at(-1);
  if (!entry) return null;
  stack = stack.slice(0, -1);
  emit();
  await entry.undo();
  return entry.label;
}

export function clearUndo() {
  stack = [];
  emit();
}

const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = () => stack;

/** { next: label of what Undo would do, or null } */
export function useUndoState() {
  const s = useSyncExternalStore(subscribe, snapshot);
  return { next: s.at(-1)?.label ?? null, count: s.length };
}
