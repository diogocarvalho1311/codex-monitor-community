import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CodexSession } from '@codex-monitor/shared';
import { isRecentlyCompleted } from './session-recent';
import { StatusBadge } from './components/StatusBadge';

test('recent completion requires a trustworthy latest task end, expires at 30 minutes and clears on a new task', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const session: CodexSession = {
    id: 'synthetic',
    project: null,
    source: 'vscode',
    createdAt: null,
    lastActivityAt: new Date(now).toISOString(),
    status: 'completed',
    statusReason: 'explicit-completion',
    historyComplete: true,
    latestTurn: {
      id: 'turn',
      prompt: null,
      requestedAt: null,
      startedAt: new Date(now - 600000).toISOString(),
      endedAt: new Date(now - 60000).toISOString(),
    },
  };
  assert(isRecentlyCompleted(session, now));
  assert(isRecentlyCompleted(session, now + 29 * 60000 - 1));
  assert(!isRecentlyCompleted(session, now + 29 * 60000));
  assert(!isRecentlyCompleted(session, now - 60001));
  assert(!isRecentlyCompleted({ ...session, status: 'running' }, now));
  assert(!isRecentlyCompleted({ ...session, historyComplete: false }, now));
  assert(
    !isRecentlyCompleted(
      { ...session, statusReason: 'monitor-unavailable' },
      now,
    ),
  );
  assert(
    !isRecentlyCompleted(
      { ...session, latestTurn: { ...session.latestTurn!, endedAt: null } },
      now,
    ),
  );
  assert(
    renderToStaticMarkup(<StatusBadge status="completed" recent />).includes(
      'Concluída recentemente',
    ),
  );
  assert(
    !renderToStaticMarkup(<StatusBadge status="running" recent />).includes(
      'Concluída recentemente',
    ),
  );
});
