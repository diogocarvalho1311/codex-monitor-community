import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type {
  CodexSession,
  TaskObservation,
  TaskPlan,
} from '@codex-monitor/shared';
import { EtaEngine, SqliteHistory, emptyHealth } from './index.js';
import type { HistoryStore } from './index.js';
import { activeSeconds, validObservation } from './features.js';
import { estimate } from './estimate.js';
import { assessConfidence } from './confidence.js';

const now = Date.parse('2026-09-01T12:00:00Z');
const iso = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const hash = (text: string) =>
  createHash('sha256').update(text).digest('hex').slice(0, 24);
let serial = 0;

/** Synthetic execution with an explicit per-turn start; no conversation text exists. */
function task(
  duration: number | null = null,
  overrides: Partial<TaskObservation> = {},
): TaskObservation {
  const id = hash(`synthetic-${serial++}`);
  const start = duration === null ? -60 : -86400 - duration;
  return {
    id,
    turnId: `turn-${id}`,
    projectId: hash('synthetic-project'),
    model: 'synthetic-model',
    source: 'vscode',
    startedAt: iso(start),
    endedAt: duration === null ? null : iso(-86400),
    lastEventAt: duration === null ? iso(0) : iso(-86400),
    outcome: duration === null ? 'running' : 'completed',
    reliable: true,
    eventCount: 2,
    operations: { command: 0, test: 0, edit: 0, search: 0, tool: 0 },
    errors: 0,
    plan: null,
    waitSeconds: 0,
    waitingSince: null,
    checkpoints: [
      {
        activeSeconds: 0,
        operations: { command: 0, test: 0, edit: 0, search: 0, tool: 0 },
        errors: 0,
        plan: null,
      },
    ],
    ...overrides,
  };
}

/** Session age intentionally differs from the current task age. */
function session(
  current: TaskObservation,
  status: CodexSession['status'] = 'running',
): CodexSession {
  return {
    id: 'synthetic-session',
    project: null,
    source: 'vscode',
    createdAt: iso(-36000),
    lastActivityAt: iso(0),
    latestTurn: {
      id: current.turnId,
      prompt: null,
      requestedAt: current.startedAt,
      startedAt: current.startedAt,
      endedAt: current.endedAt,
    },
    status,
    statusReason: 'explicit-start',
    historyComplete: true,
  };
}

/** Small owned in-memory database for each estimator test. */
function engine(durations: number[] = []) {
  const store = new SqliteHistory(':memory:');
  for (const duration of durations) store.save(task(duration));
  return { store, estimator: new EtaEngine(store) };
}

test('newly started task without history abstains and does not invent numbers', () => {
  const { estimator } = engine();
  const current = task();
  const result = estimator.predict(session(current), current, now);
  assert.equal(result.state, 'unavailable');
  assert.equal(result.confidence, 'none');
  assert.equal(result.minRemainingSeconds, null);
  assert.equal(result.sampleSize, 0);
  estimator.close();
});

test('sufficient historical tasks produce conditional remaining ranges and low unvalidated confidence', () => {
  const { estimator } = engine([300, 360, 420, 480, 540, 600, 660, 720]);
  const current = task();
  const prediction = estimator.predict(session(current), current, now);
  assert.equal(prediction.state, 'available');
  assert.equal(prediction.sampleSize, 8);
  assert.equal(prediction.confidence, 'low');
  assert(
    prediction.minRemainingSeconds! >= 240 &&
      prediction.maxRemainingSeconds! <= 660,
  );
  assert.match(prediction.method!, /conditional-empirical-v2-median/);
  estimator.close();
});

test('surviving the typical duration uses the empirical tail, then abstains beyond observed support', () => {
  const { estimator } = engine([
    ...Array<number>(20).fill(60),
    ...Array<number>(8).fill(600),
  ]);
  const current = task(null, { startedAt: iso(-200) });
  const prediction = estimator.predict(session(current), current, now);
  assert.equal(prediction.state, 'available');
  assert.equal(prediction.minRemainingSeconds, 400);
  assert.equal(prediction.maxRemainingSeconds, 400);
  const exhausted = estimator.predict(session(current), current, now + 500000);
  assert.equal(exhausted.state, 'unavailable');
  assert.equal(exhausted.reason, 'tail-without-support');
  estimator.close();
});

test('a long upper tail does not pull the conditional median toward the interval midpoint', () => {
  const { estimator } = engine([...Array<number>(7).fill(100), 3600]);
  const current = task();
  const prediction = estimator.predict(session(current), current, now);
  assert.equal(prediction.medianRemainingSeconds, 40);
  assert(prediction.maxRemainingSeconds! > 1000);
  assert(prediction.medianRemainingSeconds! >= prediction.minRemainingSeconds!);
  assert(prediction.medianRemainingSeconds! <= prediction.maxRemainingSeconds!);
  assert.equal(prediction.confidence, 'low');
  assert(
    prediction.diagnostics!.limitations.includes('few-median-evaluations'),
  );
  assert.equal(prediction.diagnostics!.median!.meanAbsoluteErrorSeconds, null);
  estimator.close();
});

for (const [status, state] of [
  ['completed', 'completed'],
  ['waiting', 'waiting'],
  ['error', 'unavailable'],
  ['idle', 'unavailable'],
  ['unknown', 'unavailable'],
] as const) {
  test(`status ${status} never displays a numeric active ETA`, () => {
    const { estimator } = engine(Array<number>(8).fill(600));
    const current = task();
    const prediction = estimator.predict(
      session(current, status),
      current,
      now,
    );
    assert.equal(prediction.state, state);
    assert.equal(prediction.minRemainingSeconds, null);
    estimator.close();
  });
}

test('interruptions and errors are stored for diagnosis but excluded from training', () => {
  const { estimator } = engine();
  estimator.ingest(task(60, { outcome: 'interrupted' }));
  estimator.ingest(task(60, { outcome: 'error' }));
  assert.equal(estimator.status().executions, 2);
  assert.equal(estimator.status().eligible, 0);
  estimator.close();
});

test('same conversation can contain multiple independently timed tasks and concurrent sessions', () => {
  const { estimator } = engine(Array<number>(8).fill(900));
  const first = task(null, { startedAt: iso(-300) }),
    second = task(null, { startedAt: iso(-60) });
  const a = estimator.predict(session(first), first, now),
    b = estimator.predict(session(second), second, now);
  assert.equal(a.minRemainingSeconds, 600);
  assert.equal(b.minRemainingSeconds, 840);
  assert.equal(
    estimator.predict(session(first), second, now).reason,
    'ambiguous-task',
  );
  estimator.close();
});

test('matched human waits are removed from the execution clock and cannot inflate training duration', () => {
  const { estimator } = engine(Array<number>(8).fill(600));
  const current = task(null, { startedAt: iso(-180), waitSeconds: 120 });
  assert.equal(activeSeconds(current, now), 60);
  assert.equal(
    estimator.predict(session(current), current, now).minRemainingSeconds,
    540,
  );
  estimator.close();
});

test('supported plan changes can increase ETA; steps are not assigned equal fixed durations', () => {
  const { estimator } = engine();
  const a: TaskPlan = {
    total: 2,
    completed: 1,
    inProgress: 1,
    pending: 0,
    revision: 1,
  };
  const b: TaskPlan = {
    total: 5,
    completed: 1,
    inProgress: 1,
    pending: 3,
    revision: 2,
  };
  for (const [plan, duration] of [
    [a, 600],
    [b, 1800],
  ] as const)
    for (let i = 0; i < 8; i++) {
      const run = task(duration, { plan });
      run.checkpoints[0]!.plan = plan;
      estimator.ingest(run);
    }
  const current = task(null, { plan: a });
  const before = estimator.predict(session(current), current, now);
  current.plan = b;
  const after = estimator.predict(session(current), current, now + 1000);
  assert.equal(before.minRemainingSeconds, 540);
  assert(after.minRemainingSeconds! > before.maxRemainingSeconds!);
  assert.match(after.method!, /plan-landmarks/);
  estimator.close();
});

test('remaining time can move from five to four to eight minutes when another request changes the supported workload', () => {
  const { estimator } = engine();
  for (const [requestCount, duration] of [
    [1, 360],
    [2, 600],
  ] as const) {
    for (let index = 0; index < 8; index++) {
      const run = task(duration, { requestCount });
      run.checkpoints[0]!.requestCount = 1;
      if (requestCount === 2)
        run.checkpoints.push({
          ...structuredClone(run.checkpoints[0]!),
          activeSeconds: 10,
          requestCount: 2,
        });
      estimator.ingest(run);
    }
  }
  const current = task(null, { requestCount: 1 });
  current.checkpoints[0]!.requestCount = 1;
  const initial = estimator.predict(session(current), current, now);
  assert.equal(initial.medianRemainingSeconds, 300);
  const before = estimator.predict(session(current), current, now + 60000);
  assert.equal(before.medianRemainingSeconds, 240);
  current.requestCount = 2;
  // Same clock tick and unchanged operation counts: the new request alone must invalidate the cache.
  const after = estimator.predict(session(current), current, now + 60000);
  assert.equal(after.medianRemainingSeconds, 480);
  assert.equal(current.startedAt, iso(-60));
  assert.equal(after.confidence, 'low');
  assert(after.diagnostics!.limitations.includes('scope-change-unvalidated'));
  assert.match(after.method!, /request-scope/);
  estimator.close();
});

test('a scope change discards a cached ETA when only legacy counts or future-message landmarks support it', () => {
  const { estimator } = engine(Array<number>(8).fill(360));
  const current = task(null, { requestCount: 1 });
  assert.equal(
    estimator.predict(session(current), current, now).state,
    'available',
  );
  for (let index = 0; index < 8; index++) {
    const run = task(900, { requestCount: 2 });
    run.checkpoints[0]!.requestCount = 1;
    run.checkpoints.push({
      ...structuredClone(run.checkpoints[0]!),
      activeSeconds: 300,
      requestCount: 2,
    });
    estimator.ingest(run);
  }
  // This historical task's final count is two, but that count was not known at the current age.
  current.requestCount = 2;
  const prediction = estimator.predict(session(current), current, now + 1000);
  assert.equal(prediction.state, 'unavailable');
  assert.equal(prediction.reason, 'scope-changed');
  assert.equal(prediction.medianRemainingSeconds, null);
  assert.equal(prediction.minRemainingSeconds, null);
  assert.equal(prediction.maxRemainingSeconds, null);
  assert.equal(prediction.sampleSize, 0);
  assert.equal(prediction.confidence, 'none');
  // Repeated refreshes finish without evidence; time alone must not imply a pending calculation.
  const unsupported = estimator.predict(
    session(current),
    current,
    now + 120000,
  );
  assert.equal(unsupported.state, 'unavailable');
  assert.equal(unsupported.reason, 'scope-changed');
  assert.equal(unsupported.sampleSize, 0);
  assert.equal(unsupported.medianRemainingSeconds, null);
  const later = estimator.predict(session(current), current, now + 301000);
  assert.equal(later.state, 'available');
  assert.equal(later.sampleSize, 8);
  estimator.close();
});

test('request counts and their past landmarks persist numerically, while legacy counts stay unknown', () => {
  const store = new SqliteHistory(':memory:');
  const legacy = task(360);
  const updated = task(600, { requestCount: 2 });
  updated.checkpoints[0]!.requestCount = 1;
  updated.checkpoints.push({
    ...structuredClone(updated.checkpoints[0]!),
    activeSeconds: 60,
    requestCount: 2,
  });
  store.save(legacy);
  store.save(updated);
  const loaded = store.load();
  assert.equal(
    loaded.find((item) => item.id === legacy.id)!.requestCount,
    undefined,
  );
  assert.equal(loaded.find((item) => item.id === updated.id)!.requestCount, 2);
  assert.deepEqual(
    loaded
      .find((item) => item.id === updated.id)!
      .checkpoints.map((point) => point.requestCount),
    [1, 2],
  );
  const invalid = structuredClone(updated);
  invalid.checkpoints[1]!.requestCount = 0;
  assert.equal(validObservation(invalid), false);
  store.close();
});

test('landmark matching never reads the final category or a future plan', () => {
  const current = task(null, {
    operations: { command: 0, test: 0, edit: 1, search: 0, tool: 0 },
  });
  const runs = Array.from({ length: 8 }, () =>
    task(600, {
      operations: { command: 0, test: 0, edit: 1, search: 0, tool: 0 },
    }),
  );
  for (const run of runs)
    run.checkpoints.push({
      activeSeconds: 300,
      operations: { command: 0, test: 0, edit: 1, search: 0, tool: 0 },
      errors: 0,
      plan: null,
    });
  const prediction = estimate(current, runs, emptyHealth('ready'), now);
  assert(!prediction.method?.includes('operations'));
});

test('history restart preserves IDs and avoids duplicate executions', () => {
  const directory = mkdtempSync(join(tmpdir(), 'eta-synthetic-'));
  try {
    const path = join(directory, 'eta.sqlite');
    const run = task(600);
    let store = new SqliteHistory(path);
    const first = new EtaEngine(store);
    first.ingest(run);
    first.ingest(run);
    first.close();
    store = new SqliteHistory(path);
    const restarted = new EtaEngine(store);
    restarted.ingest(run);
    assert.equal(restarted.status().executions, 1);
    assert.equal(restarted.status().eligible, 1);
    restarted.close();
    if (process.platform !== 'win32')
      assert.equal(statSync(path).mode & 0o777, 0o600);
    assert(!readFileSync(path).includes(Buffer.from(run.turnId)));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('failed reads or writes disable ETA without throwing into the main monitor', () => {
  const broken: HistoryStore = {
    load() {
      throw new Error('Synthetic disk failure');
    },
    save() {
      throw new Error('Synthetic disk failure');
    },
    record() {
      throw new Error('Synthetic disk failure');
    },
    metrics() {
      return emptyHealth('ready');
    },
    close() {},
  };
  const estimator = new EtaEngine(broken);
  const current = task();
  assert.doesNotThrow(() => estimator.ingest(task(600)));
  assert.equal(
    estimator.predict(session(current), current, now).reason,
    'history-unavailable',
  );
  const store = new SqliteHistory(':memory:');
  const healthy = new EtaEngine(store);
  store.close();
  healthy.ingest(task(600));
  assert.equal(healthy.status().state, 'unavailable');
});

test('disabled optional engine does not require a database or affect execution state', () => {
  const estimator = new EtaEngine(null),
    current = task();
  const summary = session(current);
  assert.equal(estimator.predict(summary, current, now).reason, 'disabled');
  assert.equal(summary.status, 'running');
});

test('ambiguous chronology, missing boundaries, future starts and malformed numeric values abstain', () => {
  const { estimator } = engine(Array<number>(8).fill(600));
  for (const changes of [
    { reliable: false },
    { waitSeconds: NaN },
    { startedAt: iso(10) },
    { operations: { command: Infinity, test: 0, edit: 0, search: 0, tool: 0 } },
  ]) {
    const current = task(null, changes);
    assert.equal(
      estimator.predict(session(current), current, now).state,
      'unavailable',
    );
  }
  assert.equal(validObservation(task(600, { waitSeconds: 800 })), false);
  estimator.close();
});

test('intervals remain finite, ordered and nonnegative over many ages and cohort durations', () => {
  const { estimator } = engine(
    Array.from({ length: 70 }, (_, i) => 60 + i * 60),
  );
  for (let age = 0; age < 4500; age += 37) {
    const current = task(null, { startedAt: iso(-age) });
    const result = estimator.predict(session(current), current, now);
    if (result.state === 'available') {
      assert(Number.isFinite(result.minRemainingSeconds));
      assert(Number.isFinite(result.maxRemainingSeconds));
      assert(
        result.minRemainingSeconds! >= 0 &&
          result.maxRemainingSeconds! >= result.minRemainingSeconds!,
      );
    } else assert.equal(result.minRemainingSeconds, null);
  }
  estimator.close();
});

test('only previously issued online predictions are evaluated; replay never fabricates backtests', () => {
  const { estimator, store } = engine(Array<number>(8).fill(600));
  assert.equal(estimator.status().evaluatedTasks, 0);
  const current = task();
  const result = estimator.predict(session(current), current, now);
  assert.equal(result.state, 'available');
  current.endedAt = iso(540);
  current.lastEventAt = iso(540);
  current.outcome = 'completed';
  estimator.ingest(current);
  const health = store.metrics();
  assert.equal(health.evaluatedTasks, 1);
  assert.equal(health.evaluatedPredictions, 1);
  assert.equal(health.coverage, 1);
  assert.equal(health.meanAbsoluteErrorSeconds, 0);
  assert.equal(health.median!.evaluatedTasks, 1);
  assert.equal(health.median!.meanAbsoluteErrorSeconds, 0);
  estimator.ingest(current);
  assert.equal(store.metrics().evaluatedPredictions, 1);
  estimator.close();
});

test('legacy SQLite predictions migrate idempotently without fabricating median evaluations', () => {
  const directory = mkdtempSync(join(tmpdir(), 'eta-migration-'));
  const path = join(directory, 'eta.sqlite');
  const old = task(600);
  try {
    const database = new DatabaseSync(path);
    database.exec(`CREATE TABLE predictions (
      task_id TEXT NOT NULL, bucket INTEGER NOT NULL, at TEXT NOT NULL,
      elapsed REAL NOT NULL, min REAL NOT NULL, max REAL NOT NULL,
      method TEXT NOT NULL, actual REAL, absolute_error REAL, relative_error REAL, covered INTEGER,
      PRIMARY KEY (task_id,bucket)
    )`);
    database
      .prepare(
        'INSERT INTO predictions (task_id,bucket,at,elapsed,min,max,method) VALUES (?,?,?,?,?,?,?)',
      )
      .run(old.id, 16, iso(-86500), 500, 10, 900, 'conditional-empirical-v1');
    database.close();
    let store = new SqliteHistory(path);
    store.save(old);
    assert.equal(store.metrics().evaluatedTasks, 1);
    assert.equal(store.metrics().median!.evaluatedTasks, 0);
    assert.equal(store.metrics().median!.meanAbsoluteErrorSeconds, null);
    store.close();
    store = new SqliteHistory(path);
    const fresh = task(600);
    store.record(
      { ...fresh, endedAt: null, outcome: 'running' },
      {
        state: 'available',
        confidence: 'low',
        minRemainingSeconds: 10,
        maxRemainingSeconds: 900,
        medianRemainingSeconds: 100,
        method: 'conditional-empirical-v2-median',
        estimatedAt: iso(-86500),
        sampleSize: 8,
        reason: null,
      },
      500,
    );
    store.save(fresh);
    assert.equal(store.metrics().evaluatedTasks, 2);
    assert.equal(store.metrics().meanAbsoluteErrorSeconds, 355);
    assert.equal(store.metrics().median!.evaluatedTasks, 1);
    assert.equal(store.metrics().median!.meanAbsoluteErrorSeconds, 0);
    assert.equal(
      store.metrics({ model: 'unrelated-model', source: 'vscode' }).median!
        .evaluatedTasks,
      0,
    );
    store.save(fresh);
    assert.equal(store.metrics().median!.evaluatedTasks, 1);
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('good legacy quality cannot promote an unvalidated median to medium or high confidence', () => {
  const quality = {
    ...emptyHealth('ready'),
    evaluatedTasks: 40,
    coverage: 0.8,
    meanRelativeError: 0.2,
  };
  const current = task();
  const history = Array.from({ length: 50 }, () => task(600));
  const first = estimate(current, history, quality, now);
  const second = estimate(current, history, quality, now + 10000, first);
  assert.equal(second.confidence, 'low');
  assert(second.diagnostics!.limitations.includes('few-median-evaluations'));
  const evaluated = {
    ...quality,
    median: {
      evaluatedTasks: 30,
      meanAbsoluteErrorSeconds: 20,
      meanRelativeError: 0.2,
    },
  };
  assert.equal(
    estimate(current, history, evaluated, now + 10000, first).confidence,
    'high',
  );
  assert.equal(
    estimate(
      current,
      history,
      { ...evaluated, median: { ...evaluated.median, meanRelativeError: 0.7 } },
      now + 10000,
      first,
    ).confidence,
    'low',
  );
});

test('confidence needs measured task-level quality, and poor coverage widens empirical intervals', () => {
  const raw = emptyHealth('ready');
  assert.equal(assessConfidence(1000, true, true, true, raw).level, 'low');
  const calibrated = {
    ...raw,
    evaluatedTasks: 40,
    coverage: 0.8,
    meanRelativeError: 0.2,
  };
  assert.equal(
    assessConfidence(100, true, true, true, calibrated).level,
    'high',
  );
  assert.equal(
    assessConfidence(100, true, true, false, calibrated).level,
    'low',
  );
  const current = task(),
    runs = Array.from({ length: 30 }, (_, i) => task(100 + i * 40));
  const normal = estimate(current, runs, raw, now),
    wide = estimate(current, runs, { ...calibrated, coverage: 0.4 }, now);
  assert(wide.minRemainingSeconds! < normal.minRemainingSeconds!);
  assert(wide.maxRemainingSeconds! > normal.maxRemainingSeconds!);
});

test('initial history reconstruction exposes an estimating state without a numerical ETA', () => {
  const { estimator } = engine(),
    current = task();
  const result = estimator.predict(
    { ...session(current), historyComplete: false, status: 'unknown' },
    current,
    now,
  );
  assert.equal(result.state, 'estimating');
  assert.equal(result.minRemainingSeconds, null);
  estimator.close();
});

test('good evaluations from another model cannot raise confidence of an unvalidated model', () => {
  const store = new SqliteHistory(':memory:');
  for (let i = 0; i < 20; i++) store.save(task(600));
  for (let i = 0; i < 12; i++) {
    const run = task(600, { model: 'synthetic-other-model' });
    store.record(
      { ...run, outcome: 'running', endedAt: null },
      {
        state: 'available',
        minRemainingSeconds: 100,
        maxRemainingSeconds: 100,
        confidence: 'low',
        method: 'synthetic-online',
        estimatedAt: iso(-86500),
        sampleSize: 8,
        reason: null,
      },
      500,
    );
    store.save(run);
  }
  const estimator = new EtaEngine(store),
    current = task();
  estimator.predict(session(current), current, now);
  assert.equal(estimator.status().evaluatedTasks, 12);
  assert.equal(
    estimator.predict(session(current), current, now + 10000).confidence,
    'low',
  );
  const diagnostics = estimator.predict(
    session(current),
    current,
    now + 10000,
  ).diagnostics!;
  assert.equal(diagnostics.evaluatedTasks, 0);
  assert.equal(diagnostics.coverage, null);
  assert.equal(diagnostics.meanAbsoluteErrorSeconds, null);
  assert(diagnostics.limitations.includes('few-evaluations'));
  assert(diagnostics.limitations.includes('unmeasured-quality'));
  estimator.close();
});

test('confidence diagnostics explain each failed medium gate while preserving medium and high thresholds', () => {
  const calibrated = {
    ...emptyHealth('ready'),
    evaluatedTasks: 10,
    coverage: 0.65,
    meanRelativeError: 0.6,
  };
  assert.deepEqual(assessConfidence(20, false, true, true, calibrated), {
    level: 'medium',
    limitations: [],
  });
  const limited = assessConfidence(19, false, false, false, {
    ...calibrated,
    evaluatedTasks: 9,
    coverage: 0.64,
    meanRelativeError: 0.61,
  });
  assert.equal(limited.level, 'low');
  assert.deepEqual(limited.limitations, [
    'few-survivors',
    'unknown-model',
    'unstable-estimate',
    'few-evaluations',
    'low-coverage',
    'high-error',
  ]);
  const high = {
    ...calibrated,
    evaluatedTasks: 30,
    coverage: 0.75,
    meanRelativeError: 0.3,
  };
  assert.equal(assessConfidence(50, true, true, true, high).level, 'high');
  assert.equal(assessConfidence(49, true, true, true, high).level, 'medium');
  assert.equal(assessConfidence(50, false, true, true, high).level, 'medium');
  assert.equal(assessConfidence(7, true, true, true, high).level, 'none');
});

test('prediction callers cannot mutate cached nested reliability diagnostics', () => {
  const { estimator } = engine(Array<number>(8).fill(600));
  const current = task();
  const first = estimator.predict(session(current), current, now);
  first.diagnostics!.evaluatedTasks = 1000;
  first.diagnostics!.limitations.length = 0;
  const cached = estimator.predict(session(current), current, now + 1000);
  assert.equal(cached.diagnostics!.evaluatedTasks, 0);
  assert(cached.diagnostics!.limitations.includes('few-evaluations'));
  estimator.close();
});

test('diagnostics distinguish comparable history from survivors and exclude not-yet-emitted completions', () => {
  const { store, estimator } = engine([
    ...Array<number>(20).fill(60),
    ...Array<number>(8).fill(600),
  ]);
  const current = task(null, { startedAt: iso(-200) });
  store.save(task(900, { lastEventAt: iso(30) }));
  store.save(task(900, { source: 'cli' }));
  // Reopen so the same bounded history used in production contains every fixture.
  const reloaded = new EtaEngine(store);
  const supported = reloaded.predict(session(current), current, now);
  assert.equal(supported.comparableTasks, 28);
  assert.equal(supported.sampleSize, 8);
  const exhausted = reloaded.predict(session(current), current, now + 1000000);
  assert.equal(exhausted.comparableTasks, 29);
  assert.equal(exhausted.sampleSize, 0);
  assert.equal(exhausted.reason, 'tail-without-support');
  estimator.close();
});

test('mismatched public and statistical task starts abstain rather than time another turn', () => {
  const { estimator } = engine(Array<number>(8).fill(600));
  const current = task();
  const summary = session(current);
  summary.latestTurn!.startedAt = iso(-120);
  assert.equal(
    estimator.predict(summary, current, now).reason,
    'ambiguous-task',
  );
  estimator.close();
});

test('restart replay skips identical persisted metadata and scoring but still ingests corrected or enriched observations', () => {
  const store = new SqliteHistory(':memory:');
  const completed = task(360, { requestCount: 1 });
  store.save(completed);
  let writes = 0;
  let scores = 0;
  const save = store.save.bind(store);
  const metrics = store.metrics.bind(store);
  store.save = (run) => {
    writes++;
    save(run);
  };
  store.metrics = (cohort) => {
    scores++;
    return metrics(cohort);
  };
  const estimator = new EtaEngine(store);
  assert.equal(scores, 1);
  // SQLite omits the raw turn ID; its absence cannot make an unchanged replay look new.
  estimator.ingest(structuredClone(completed));
  estimator.ingest({
    ...structuredClone(completed),
    turnId: 'synthetic-replayed-id',
  });
  assert.equal(writes, 0);
  assert.equal(scores, 1);
  const corrected = structuredClone(completed);
  corrected.errors++;
  estimator.ingest(corrected);
  assert.equal(writes, 1);
  assert.equal(scores, 2);
  estimator.ingest(corrected);
  assert.equal(writes, 1);
  assert.equal(store.load()[0]!.errors, corrected.errors);
  const enriched = { ...corrected, requestCount: 2 };
  estimator.ingest(enriched);
  assert.equal(writes, 2);
  assert.equal(store.load()[0]!.requestCount, 2);
  estimator.close();
});
