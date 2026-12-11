import { useEffect, useState } from 'react';

/** Themes supported by both the reference palette and browser color-scheme. */
export type Theme = 'light' | 'dark';
const storageKey = 'codex-monitor.theme';

/** Apply a saved preference, using the reference dark palette when no preference exists. */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      /* Storage restrictions do not prevent an in-memory theme choice. */
    }
    return 'dark';
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  /** Store only an explicit theme choice; session data is never persisted here. */
  function chooseTheme(next: Theme) {
    setTheme(next);
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      /* Keep the current in-memory choice. */
    }
  }
  return { theme, chooseTheme };
}
