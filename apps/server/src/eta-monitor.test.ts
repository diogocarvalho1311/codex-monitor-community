import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { MonitorSnapshot } from '@codex-monitor/shared';
import { SessionMonitor } from '@codex-monitor/codex-reader';
import { EtaEngine, SqliteHistory } from '@codex-monitor/eta-engine';
import { EtaMonitor } from './eta-monitor.js';
import { createApp } from './app.js';
import { AgentStatusReader } from './agent-status.js';

/** Synthetic JSONL records with task-scoped timestamps, never original chat data. */
const record = (type: string, payload: object, at: number) =>
  JSON.stringify({ type, payload, timestamp: new Date(at).toISOString() }) +
  '\n';

test(
  'reader → SQLite → ETA → API/SSE: live updates, waiting, completion, restart and read-only originals',
  { timeout: 15000 },
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'eta-integration-'));
    const path = join(directory, 'synthetic.jsonl'),
      database = join(directory, 'eta.sqlite');
    const now = Date.now();
    let content = record(
      'session_meta',
      { id: 'synthetic-session', cwd: '/synthetic/project', source: 'vscode' },
      now - 10000000,
    );
    for (let i = 0; i < 10; i++) {
      const at = now - 10000000 + i * 700000,
        turn_id = `old-${i}`;
      content +=
        record('event_msg', { type: 'task_started', turn_id }, at) +
        record('turn_context', { turn_id, model: 'synthetic-model' }, at + 1) +
        record('event_msg', { type: 'task_complete', turn_id }, at + 600000);
    }
    content +=
      record(
        'event_msg',
        { type: 'task_started', turn_id: 'current' },
        now - 60000,
      ) +
      record(
        'turn_context',
        { turn_id: 'current', model: 'synthetic-model' },
        now - 59000,
      ) +
      record(
        'event_msg',
        {
          type: 'user_message',
          turn_id: 'current',
          message: 'Synthetic initial task',
        },
        now - 58000,
      );
    await writeFile(path, content);
    const reader = new SessionMonitor({
      sessionsDir: directory,
      watch: false,
      pollIntervalMs: 60000,
    });
    const reportPath = join(directory, 'synthetic-session.json');
    await writeFile(
      reportPath,
      JSON.stringify({
        session: 'synthetic-session',
        state: 'working',
        updated: new Date(now).toISOString(),
        task: 'Synthetic reported work',
        items: ['Review synthetic result'],
        items_left: 1,
      }),
    );
    const monitor = new EtaMonitor(
      reader,
      new EtaEngine(new SqliteHistory(database)),
      new AgentStatusReader(directory),
    );
    await reader.start();
    const server = createApp(monitor);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const abort = new AbortController();
    context.after(async () => {
      abort.abort();
      server.closeAllConnections();
      server.close();
      monitor.stop();
      await reader.stop();
      await rm(directory, { recursive: true, force: true });
    });
    const response = await fetch(`${base}/api/events`, {
      signal: abort.signal,
    });
    const stream = response.body!.getReader(),
      decoder = new TextDecoder();
    let pending = '';
    const next = async () => {
      for (;;) {
        const end = pending.indexOf('\n\n');
        if (end >= 0) {
          const frame = pending.slice(0, end);
          pending = pending.slice(end + 2);
          const line = frame
            .split('\n')
            .find((line) => line.startsWith('data: '));
          if (line) return JSON.parse(line.slice(6)) as MonitorSnapshot;
        }
        const chunk = await stream.read();
        assert(!chunk.done);
        pending += decoder.decode(chunk.value, { stream: true });
      }
    };
    const first = await next();
    assert.equal(first.sessions[0]?.eta?.state, 'available');
    assert.equal(
      typeof first.sessions[0]?.eta?.medianRemainingSeconds,
      'number',
    );
    assert.equal(
      first.sessions[0]?.eta?.diagnostics?.median?.evaluatedTasks,
      0,
    );
    assert.equal(first.eta?.executions, 10);
    assert.equal(first.eta?.evaluatedTasks, 0);
    assert.equal(first.sessions[0]?.activity?.task, 'Synthetic reported work');
    assert.equal(first.sessions[0]?.status, 'running');
    const health = (await (await fetch(`${base}/api/health`)).json()) as {
      eta: { state: string };
    };
    assert.equal(health.eta.state, 'ready');
    await writeFile(
      reportPath,
      JSON.stringify({
        session: 'synthetic-session',
        state: 'waiting',
        updated: new Date(now + 1000).toISOString(),
        task: 'Synthetic updated report',
        items: ['Final synthetic check'],
        items_left: 1,
      }),
    );
    monitor.refresh(now + 6000);
    const reportUpdate = await next();
    assert.equal(
      reportUpdate.sessions[0]?.activity?.task,
      'Synthetic updated report',
    );
    assert.equal(reportUpdate.sessions[0]?.status, 'running');
    const reportedDetail = (await (
      await fetch(`${base}/api/sessions/synthetic-session`)
    ).json()) as { activity: { task: string } };
    assert.equal(reportedDetail.activity.task, 'Synthetic updated report');
    monitor.refresh(now + 20000);
    const aged = await next();
    assert(
      aged.sessions[0]!.eta!.maxRemainingSeconds! <
        first.sessions[0]!.eta!.maxRemainingSeconds!,
    );
    const additional = record(
      'event_msg',
      {
        type: 'user_message',
        turn_id: 'current',
        message: 'Synthetic additional work',
      },
      now + 20010,
    );
    await appendFile(path, additional);
    content += additional;
    await reader.refresh();
    monitor.refresh(now + 20010);
    let expanded = await next();
    while (expanded.sessions[0]?.latestTurn?.requestCount !== 2)
      expanded = await next();
    assert.equal(expanded.sessions[0]!.status, 'running');
    assert.equal(
      expanded.sessions[0]!.latestTurn!.startedAt,
      new Date(now - 60000).toISOString(),
    );
    assert.equal(expanded.sessions[0]!.eta!.state, 'unavailable');
    assert.equal(expanded.sessions[0]!.eta!.reason, 'scope-changed');
    assert.equal(expanded.sessions[0]!.eta!.medianRemainingSeconds, null);
    const wait = record(
      'response_item',
      {
        type: 'function_call',
        name: 'request_user_input',
        call_id: 'approval',
      },
      now + 21000,
    );
    await appendFile(path, wait);
    content += wait;
    await reader.refresh();
    let waiting = await next();
    while (waiting.sessions[0]?.status !== 'waiting') waiting = await next();
    assert.equal(waiting.sessions[0]!.eta!.state, 'waiting');
    assert.equal(waiting.sessions[0]!.eta!.minRemainingSeconds, null);
    assert.equal(waiting.sessions[0]!.eta!.medianRemainingSeconds, null);
    const finish =
      record(
        'response_item',
        { type: 'function_call_output', call_id: 'approval' },
        now + 31000,
      ) +
      record(
        'event_msg',
        { type: 'task_complete', turn_id: 'current' },
        now + 40000,
      );
    await appendFile(path, finish);
    content += finish;
    await reader.refresh();
    let complete = await next();
    while (complete.sessions[0]?.status !== 'completed')
      complete = await next();
    assert.equal(complete.sessions[0]!.eta!.state, 'completed');
    assert.equal(complete.eta!.executions, 11);
    assert.equal(complete.eta!.evaluatedTasks, 1);
    assert.equal(complete.eta!.median!.evaluatedTasks, 1);
    const detail = (await (
      await fetch(`${base}/api/sessions/synthetic-session`)
    ).json()) as { eta: { state: string } };
    assert.equal(detail.eta.state, 'completed');
    assert.equal(await readFile(path, 'utf8'), content);
    monitor.stop();
    await reader.stop();
    const restartedReader = new SessionMonitor({
      sessionsDir: directory,
      watch: false,
    });
    const restarted = new EtaMonitor(
      restartedReader,
      new EtaEngine(new SqliteHistory(database)),
    );
    await restartedReader.start();
    assert.equal(restarted.snapshot().eta!.executions, 11);
    assert.equal(restarted.snapshot().eta!.evaluatedTasks, 1);
    restarted.stop();
    await restartedReader.stop();
  },
);

test('an unavailable or disabled estimator leaves real session monitoring functional', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'eta-disabled-'));
  const at = Date.now();
  await writeFile(
    join(directory, 'synthetic.jsonl'),
    record('session_meta', { id: 'synthetic-session', source: 'vscode' }, at) +
      record('event_msg', { type: 'task_started', turn_id: 'current' }, at),
  );
  const reader = new SessionMonitor({ sessionsDir: directory, watch: false });
  const monitor = new EtaMonitor(reader, new EtaEngine(null, true));
  context.after(async () => {
    monitor.stop();
    await reader.stop();
    await rm(directory, { recursive: true, force: true });
  });
  await reader.start();
  assert.equal(monitor.snapshot().sessions[0]!.status, 'running');
  assert.equal(monitor.snapshot().eta!.state, 'unavailable');
  assert.equal(
    monitor.snapshot().sessions[0]!.eta!.reason,
    'history-unavailable',
  );
});

test('statistics configuration refuses writes inside synthetic original Codex data', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eta-root-guard-'));
  const saved = {
    home: process.env.CODEX_HOME,
    data: process.env.CODEX_MONITOR_DATA_DIR,
    enabled: process.env.CODEX_MONITOR_ETA,
  };
  try {
    process.env.CODEX_HOME = join(directory, 'synthetic-originals');
    process.env.CODEX_MONITOR_DATA_DIR = join(
      directory,
      'synthetic-originals',
      'statistics',
    );
    delete process.env.CODEX_MONITOR_ETA;
    const { createEtaEngine } = await import('./eta-monitor.js');
    const estimator = createEtaEngine();
    assert.equal(estimator.status().state, 'unavailable');
    estimator.close();
  } finally {
    for (const [key, value] of [
      ['CODEX_HOME', saved.home],
      ['CODEX_MONITOR_DATA_DIR', saved.data],
      ['CODEX_MONITOR_ETA', saved.enabled],
    ]) {
      if (value === undefined) delete process.env[key!];
      else process.env[key!] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
