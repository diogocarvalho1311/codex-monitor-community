import type { CodexSession } from '@codex-monitor/shared';

/** Attention is independent of execution: an async question can coexist with running work. */
export function needsInput(session: CodexSession): boolean {
  return (
    (session.historyComplete ||
      session.statusReason === 'live-user-action-request') &&
    session.statusReason !== 'monitor-unavailable' &&
    (Boolean(session.pendingInput?.count) || session.status === 'waiting')
  );
}

/** Give confirmed failures precedence over unanswered questions for the card outline. */
export function sessionAttention(
  session: CodexSession,
): 'error' | 'input' | undefined {
  return session.status === 'error'
    ? 'error'
    : needsInput(session)
      ? 'input'
      : undefined;
}
