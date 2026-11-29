// Colour themes. The choice is saved per browser; "auto" follows the device's
// light/dark setting (Night shift when dark, Daylight when light).

import { useEffect, useLayoutEffect, useState } from 'react';

export const THEMES = {
  night: { label: 'Night shift', mode: 'dark' },
  day: { label: 'Daylight', mode: 'light' },
  graphite: { label: 'Graphite', mode: 'dark' },
};

const KEY = 'task-tree-theme';

function readSaved() {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'auto' || THEMES[v] ? v : 'auto';
  } catch {
    return 'auto';
  }
}

const prefersDark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;

export function resolveTheme(choice) {
  return choice === 'auto' ? (prefersDark() ? 'night' : 'day') : choice;
}

/** Apply before React renders so there's no flash of the wrong theme. */
export function applyInitialTheme() {
  const t = resolveTheme(readSaved());
  document.documentElement.dataset.theme = t;
  document.documentElement.style.colorScheme = THEMES[t].mode;
}

export function useTheme() {
  const [choice, setChoice] = useState(readSaved);
  const [systemDark, setSystemDark] = useState(prefersDark);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return undefined;
    const on = (e) => setSystemDark(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  const theme = choice === 'auto' ? (systemDark ? 'night' : 'day') : choice;

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = THEMES[theme].mode;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColor('--surface'));
  }, [theme]);

  function choose(next) {
    setChoice(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* private mode: choice lasts for this visit */
    }
  }

  return { choice, theme, mode: THEMES[theme].mode, choose };
}

/** Read a colour variable from the current theme (for SVG bits that can't use CSS vars). */
export function themeColor(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
