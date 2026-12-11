import type { CodexSession } from '@codex-monitor/shared';

/** Recent completion lasts 30 minutes from the explicit end of the latest task. */
export function isRecentlyCompleted(
  session: CodexSession,
  now: number,
): boolean {
  const ended = Date.parse(session.latestTurn?.endedAt ?? '');
  return (
    session.historyComplete &&
    session.status === 'completed' &&
    session.statusReason !== 'monitor-unavailable' &&
    Number.isFinite(ended) &&
    ended <= now &&
    now - ended < 30 * 60 * 1000
  );
}
