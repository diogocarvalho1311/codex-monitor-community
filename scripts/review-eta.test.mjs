import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

test('ETA review rejects aggregate improvement when supported long tasks regress and omits task IDs', () => {
  const directory = mkdtempSync(join(tmpdir(), 'synthetic-eta-review-'));
  try {
    const database = new DatabaseSync(join(directory, 'eta.sqlite'));
    database.exec(
      'CREATE TABLE executions(id TEXT, ended_at TEXT); CREATE TABLE predictions(task_id TEXT,elapsed REAL,actual REAL,median REAL,shadows TEXT,at TEXT)',
    );
    for (let i = 0; i < 30; i++) {
      const id = `synthetic-private-task-${i}`;
      const actual = i < 10 ? 60 : i < 20 ? 300 : 900;
      const predicted = actual + 100;
      const p35 = i < 20 ? actual : actual - 150;
      database
        .prepare('INSERT INTO executions VALUES(?,?)')
        .run(id, '2026-01-01T00:01:00.000Z');
      database
        .prepare('INSERT INTO predictions VALUES(?,?,?,?,?,?)')
        .run(
          id,
          0,
          actual,
          predicted,
          JSON.stringify({ p35, p65: actual + 200, recent32: actual + 150 }),
          '2026-01-01T00:00:00.000Z',
        );
    }
    database.close();
    const text = execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./review-eta.mjs', import.meta.url))],
      {
        encoding: 'utf8',
        env: { ...process.env, CODEX_MONITOR_DATA_DIR: directory },
      },
    );
    const result = JSON.parse(text);
    assert.equal(result.all.trials[0].evaluatedTasks, 30);
    assert(
      result.all.trials[0].candidateMaeSeconds <
        result.all.trials[0].baselineMaeSeconds,
    );
    assert.equal(
      result.decisions[0].decision,
      'keep-baseline-duration-regression',
    );
    assert(!text.includes('synthetic-private-task'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
