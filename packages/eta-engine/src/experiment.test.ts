import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import type { TaskObservation } from '@codex-monitor/shared';
import { shadowEstimates, summarizeExperiment } from './experiment.js';
import { SqliteHistory } from './history.js';
import { EtaEngine } from './index.js';

const now = Date.parse('2026-01-01T12:00:00Z');
const iso = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const id = (value: string) =>
  createHash('sha256').update(value).digest('hex').slice(0, 24);
/** Independent synthetic runs; no local IDs, paths, prompts or plans. */
function run(serial: number, duration: number | null): TaskObservation {
  const operations = { command: 0, test: 0, edit: 0, search: 0, tool: 0 };
  return {
    id: id(`synthetic-${serial}`),
    turnId: `turn-${serial}`,
    projectId: null,
    model: 'synthetic-model',
    source: 'vscode',
    startedAt: duration === null ? iso(-60) : iso(-86400 - duration),
    endedAt: duration === null ? null : iso(-86400),
    lastEventAt: duration === null ? iso(0) : iso(-86400),
    outcome: duration === null ? 'running' : 'completed',
    reliable: true,
    eventCount: 2,
    operations,
    errors: 0,
    plan: null,
    waitSeconds: 0,
    waitingSince: null,
    checkpoints: [{ activeSeconds: 0, operations, errors: 0, plan: null }],
  };
}

test('shadow candidates cannot use future completions, another model or the running task as training', () => {
  const history = Array.from({ length: 16 }, (_, i) => run(i, 300 + i * 30));
  const task = run(100, null);
  const before = shadowEstimates(task, history, 60, now);
  assert(before);
  const future = {
    ...run(200, 10000),
    endedAt: iso(100),
    lastEventAt: iso(100),
  };
  assert.deepEqual(
    shadowEstimates(
      task,
      [
        ...history,
        future,
        { ...run(201, 90000), model: 'another-model' },
        task,
      ],
      60,
      now,
    ),
    before,
  );
  assert.equal(shadowEstimates(task, history.slice(0, 7), 60, now), null);
});

test('paired trials give equal weight to tasks and exclude legacy or pending outcomes', () => {
  const a = {
    task: 'synthetic-a',
    elapsed: 1,
    actual: 100,
    predicted: 110,
    shadows: { p35: 100, p65: 100, recent32: 100 },
  };
  const b = {
    ...a,
    task: 'synthetic-b',
    shadows: { p35: 120, p65: 120, recent32: 120 },
  };
  const legacy = {
    ...a,
    task: 'synthetic-legacy',
    predicted: 1000,
    shadows: null,
  };
  const result = summarizeExperiment([
    ...Array.from({ length: 100 }, (_, i) => ({ ...a, elapsed: i })),
    b,
    legacy,
  ]);
  assert.equal(result.evaluatedTasks, 3);
  for (const trial of result.trials) {
    assert.equal(trial.evaluatedTasks, 2);
    assert.equal(trial.baselineMaeSeconds, 10);
    assert.equal(trial.candidateMaeSeconds, 10);
    assert.equal(trial.taskWinRate, 0.5);
  }
});

test('real online recording scores challengers only after completion and remains idempotent on replay', () => {
  const store = new SqliteHistory(':memory:');
  for (let i = 0; i < 16; i++) store.save(run(i, 300 + i * 30));
  const engine = new EtaEngine(store);
  const current = run(100, null);
  const session = {
    id: 'synthetic',
    project: null,
    source: 'vscode' as const,
    createdAt: null,
    lastActivityAt: iso(0),
    latestTurn: {
      id: current.turnId,
      prompt: null,
      requestedAt: current.startedAt,
      startedAt: current.startedAt,
      endedAt: null,
    },
    status: 'running' as const,
    statusReason: 'explicit-start',
    historyComplete: true,
  };
  const prediction = engine.predict(session, current, now);
  assert.equal(prediction.state, 'available');
  assert.equal(store.metrics().experiment!.trials[0]!.evaluatedTasks, 0);
  const completed = {
    ...current,
    outcome: 'completed' as const,
    endedAt: iso(300),
    lastEventAt: iso(300),
  };
  engine.ingest(completed);
  assert.equal(store.metrics().experiment!.evaluatedTasks, 1);
  assert.equal(store.metrics().experiment!.trials[0]!.evaluatedTasks, 1);
  const before = store.metrics().experiment;
  engine.ingest(completed);
  assert.deepEqual(store.metrics().experiment, before);
  engine.close();
});
