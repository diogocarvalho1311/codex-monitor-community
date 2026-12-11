import { useState } from 'react';

/** Layout choices sharing the same monitored sessions and classifications. */
export type ViewMode = 'gallery' | 'list';
const storageKey = 'codex-monitor.view-mode';

/** Default to gallery; remember only a layout preference, never session data. */
export function useViewMode() {
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      return localStorage.getItem(storageKey) === 'list' ? 'list' : 'gallery';
    } catch {
      return 'gallery';
    }
  });
  /** Apply immediately even when browser storage is unavailable. */
  function chooseViewMode(mode: ViewMode) {
    setViewMode(mode);
    try {
      localStorage.setItem(storageKey, mode);
    } catch {
      /* In-memory choice remains usable. */
    }
  }
  return {
    viewMode: viewMode === 'list' ? ('list' as const) : ('gallery' as const),
    chooseViewMode,
  };
}
