import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CodexSession, SessionStatus } from '@codex-monitor/shared';
import { SessionGallery } from './components/SessionGallery';
import { AgentActivity } from './components/AgentActivity';
import { searchAndSort } from './session-presentation';

const now = Date.parse('2026-11-17T12:00:00Z');
const session: CodexSession = {
  id: 'synthetic',
  title: 'Synthetic chat name',
  project: {
    id: 'project',
    name: 'Synthetic project',
    directory: '…/synthetic',
  },
  source: 'vscode',
  createdAt: null,
  lastActivityAt: new Date(now).toISOString(),
  latestTurn: null,
  status: 'running',
  statusReason: 'explicit-start',
  historyComplete: true,
  activity: {
    source: 'agent-status',
    updatedAt: new Date(now - 1000).toISOString(),
    freshness: 'current',
    reportedState: 'working',
    task: 'Synthetic reported task',
    items: ['Check result', 'Review example', 'Run checks', 'Finish review'],
    itemsLeft: 4,
    eta: '5–10 min',
    blocker: null,
    notes: [],
  },
};

test('gallery preserves shared status ordering and shows each session once without columns', () => {
  const statuses: SessionStatus[] = [
    'completed',
    'idle',
    'unknown',
    'running',
    'error',
    'waiting',
  ];
  const sessions = searchAndSort(
    statuses.map((status) => ({ ...session, id: status, status })),
    '',
    { key: 'status', direction: 'asc' },
  );
  assert.deepEqual(
    sessions.map((s) => s.status),
    ['running', 'waiting', 'error', 'completed', 'idle', 'unknown'],
  );
  const markup = renderToStaticMarkup(
    <SessionGallery
      sessions={sessions}
      now={now}
      selectedId="waiting"
      onOpen={() => {}}
    />,
  );
  assert.equal(markup.match(/class="session-card"/g)?.length, 6);
  assert(!markup.includes('kanban-column'));
  assert(markup.includes('data-selected="true"'));
  assert(markup.includes('Synthetic chat name'));
  let previous = -1;
  for (const item of sessions) {
    const index = markup.indexOf(`sessão ${item.id}`);
    assert(index > previous);
    previous = index;
  }
});

test('activity preview is attributed and bounded, old reports are never called current execution', () => {
  const compact = renderToStaticMarkup(
    <AgentActivity session={session} now={now} compact />,
  );
  assert(compact.includes('Agent Status'));
  assert(compact.includes('Finish review'));
  assert(compact.includes('Run checks'));
  const details = renderToStaticMarkup(
    <AgentActivity session={session} now={now} />,
  );
  assert(details.includes('Finish review'));
  assert(details.includes('Tempo de espera informado pelo agente'));
  const stale = renderToStaticMarkup(
    <AgentActivity session={session} now={now + 301000} compact />,
  );
  assert(stale.includes('Desatualizado'));
  assert(stale.includes('Último relato do agente'));
  const previous = renderToStaticMarkup(
    <AgentActivity
      session={{
        ...session,
        activity: { ...session.activity!, freshness: 'previous-task' },
      }}
      now={now}
    />,
  );
  assert(previous.includes('tarefa anterior'));
  assert(previous.includes('Synthetic reported task'));
  const combined = renderToStaticMarkup(
    <AgentActivity
      session={{
        ...session,
        observedActivity: {
          kind: 'reading',
          phase: 'started',
          at: new Date(now).toISOString(),
        },
      }}
      now={now}
      compact
    />,
  );
  assert(combined.includes('Revisando arquivos'));
  assert(combined.includes('Finish review'));
  assert.equal(
    searchAndSort([session], 'synthetic chat name', {
      key: 'status',
      direction: 'asc',
    }).length,
    1,
  );
  assert.equal(
    searchAndSort([session], 'review example', {
      key: 'activity',
      direction: 'desc',
    }).length,
    1,
  );
});

test('input attention and errors are distinct from execution and old activity is attributed', async () => {
  const { InputNotice } = await import('./components/InputNotice');
  const { sessionAttention } = await import('./session-attention');
  const { ObservedActivity } = await import('./components/ObservedActivity');
  const pending = {
    ...session,
    pendingInput: {
      kind: 'question' as const,
      count: 1,
      requestedAt: new Date(now).toISOString(),
    },
  };
  assert.equal(sessionAttention(pending), 'input');
  assert.equal(sessionAttention({ ...pending, status: 'error' }), 'error');
  assert(
    renderToStaticMarkup(<InputNotice session={pending} />).includes(
      'Precisa da sua resposta',
    ),
  );
  assert.equal(
    renderToStaticMarkup(
      <InputNotice
        session={{ ...pending, statusReason: 'monitor-unavailable' }}
      />,
    ),
    '',
  );
  const old = {
    ...pending,
    latestTurn: {
      id: 'new',
      prompt: 'Synthetic task',
      requestedAt: new Date(now).toISOString(),
      startedAt: new Date(now).toISOString(),
      endedAt: null,
    },
    observedActivity: {
      kind: 'reading' as const,
      at: new Date(now - 60000).toISOString(),
      phase: 'started' as const,
    },
  };
  const markup = renderToStaticMarkup(
    <ObservedActivity session={old} now={now} compact />,
  );
  assert(markup.includes('Tarefa anterior'));
  assert(markup.includes('Revisão de arquivos'));
  assert(!markup.includes('Revisando arquivos'));
});

test('a native input confirmation stays visible while historical files are loading', async () => {
  const { InputNotice } = await import('./components/InputNotice');
  const { sessionAttention } = await import('./session-attention');
  const live: CodexSession = {
    ...session,
    historyComplete: false,
    status: 'waiting',
    statusReason: 'live-user-action-request',
  };
  assert.equal(sessionAttention(live), 'input');
  const html = renderToStaticMarkup(<InputNotice session={live} />);
  assert(html.includes('Precisa da sua resposta'));
  assert(html.includes('resposta ou aprovação pendente'));
  assert.equal(
    renderToStaticMarkup(
      <InputNotice session={{ ...live, statusReason: 'reading-history' }} />,
    ),
    '',
  );
});
