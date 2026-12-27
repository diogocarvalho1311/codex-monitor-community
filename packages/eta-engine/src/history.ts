import { DatabaseSync } from 'node:sqlite';
import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  EtaHealth,
  EtaPrediction,
  TaskObservation,
} from '@codex-monitor/shared';
import { activeSeconds, validObservation } from './features.js';
import { predictionError } from './evaluation.js';
import { readExperiment } from './experiment.js';
import type { ShadowEstimates } from './experiment.js';

/** Local persistence boundary, injectable to simulate disk failures and optional operation. */
export interface HistoryStore {
  /** Load bounded retained statistics, without prompt or raw transcript content. */
  load(): TaskObservation[];
  /** Upsert a terminal run and evaluate only predictions actually recorded before its end. */
  save(task: TaskObservation): void;
  /** Record an online prediction, at most one per 30-second active-age bucket and 128 per task. */
  record(
    task: TaskObservation,
    prediction: EtaPrediction,
    activeAge: number,
    shadows?: ShadowEstimates | null,
  ): void;
  /** Return task-weighted evaluation globally, or isolate reliability by model and source. */
  metrics(cohort?: Pick<TaskObservation, 'model' | 'source'>): EtaHealth;
  /** Release storage resources. */
  close(): void;
}

/** Canonical persisted/comparable metadata; raw turn IDs, prompts, paths and payloads are omitted. */
export function statisticalRecord(task: TaskObservation): TaskObservation {
  return {
    ...(task.requestCount === undefined
      ? {}
      : { requestCount: task.requestCount }),
    id: task.id,
    turnId: '',
    projectId: task.projectId,
    model: task.model,
    source: task.source,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    lastEventAt: task.lastEventAt,
    outcome: task.outcome,
    reliable: task.reliable,
    eventCount: task.eventCount,
    operations: { ...task.operations },
    errors: task.errors,
    plan: task.plan ? { ...task.plan } : null,
    waitSeconds: task.waitSeconds,
    waitingSince: task.waitingSince,
    checkpoints: task.checkpoints.map((point) => ({
      ...(point.requestCount === undefined
        ? {}
        : { requestCount: point.requestCount }),
      activeSeconds: point.activeSeconds,
      operations: { ...point.operations },
      errors: point.errors,
      plan: point.plan ? { ...point.plan } : null,
    })),
  };
}

/** SQLite statistics, bounded retention, private file permissions, no dependency downloads. */
export class SqliteHistory implements HistoryStore {
  private readonly database: DatabaseSync;

  /** Open an owned local file, or :memory: for synthetic tests; reject file symlinks. */
  constructor(path: string) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const existing = lstatSync(path, { throwIfNoEntry: false });
      if (existing && (!existing.isFile() || existing.isSymbolicLink()))
        throw new Error('Unsafe history file');
    }
    this.database = new DatabaseSync(path);
    try {
      if (path !== ':memory:') chmodSync(path, 0o600);
      this.database.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 50;
        CREATE TABLE IF NOT EXISTS executions (
          id TEXT PRIMARY KEY, ended_at TEXT NOT NULL, payload TEXT NOT NULL, eligible INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS predictions (
          task_id TEXT NOT NULL, bucket INTEGER NOT NULL, at TEXT NOT NULL,
          elapsed REAL NOT NULL, min REAL NOT NULL, max REAL NOT NULL,
          method TEXT NOT NULL, actual REAL, absolute_error REAL, relative_error REAL, covered INTEGER,
          PRIMARY KEY (task_id, bucket)
        );
        CREATE INDEX IF NOT EXISTS executions_end ON executions(ended_at);
      `);
      // Add only numeric evaluation fields; legacy predictions stay explicitly unmeasured.
      this.database.exec('BEGIN IMMEDIATE');
      try {
        const columns = new Set(
          this.database
            .prepare('PRAGMA table_info(predictions)')
            .all()
            .map((row) => String(row.name)),
        );
        for (const name of [
          'median',
          'median_absolute_error',
          'median_relative_error',
        ])
          if (!columns.has(name))
            this.database.exec(
              `ALTER TABLE predictions ADD COLUMN ${name} REAL`,
            );
        if (!columns.has('shadows'))
          this.database.exec('ALTER TABLE predictions ADD COLUMN shadows TEXT');
        this.database.exec('COMMIT');
      } catch (error) {
        this.database.exec('ROLLBACK');
        throw error;
      }
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  /** Read no more than the newest 5,000 terminal runs, validating stored numeric metadata. */
  load(): TaskObservation[] {
    return this.database
      .prepare(
        'SELECT payload FROM executions ORDER BY ended_at DESC LIMIT 5000',
      )
      .all()
      .flatMap((row) => {
        const task = JSON.parse(String(row.payload)) as TaskObservation;
        return validObservation(task) ? [task] : [];
      });
  }

  /** Transactionally persist statistics and score prior online predictions; replay is idempotent. */
  save(task: TaskObservation): void {
    if (!task.endedAt || !validObservation(task)) return;
    const payload = JSON.stringify(statisticalRecord(task));
    this.database.exec('BEGIN IMMEDIATE');
    try {
      this.database
        .prepare(
          'INSERT INTO executions VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET ended_at=excluded.ended_at, payload=excluded.payload, eligible=excluded.eligible',
        )
        .run(
          task.id,
          task.endedAt,
          payload,
          Number(task.reliable && task.outcome === 'completed'),
        );
      if (task.reliable && task.outcome === 'completed') {
        const duration = activeSeconds(task, 0);
        const rows = this.database
          .prepare(
            'SELECT bucket, elapsed, min, max, median FROM predictions WHERE task_id=? AND at < ? AND actual IS NULL',
          )
          .all(task.id, task.endedAt);
        const update = this.database.prepare(
          'UPDATE predictions SET actual=?, absolute_error=?, relative_error=?, covered=?, median_absolute_error=?, median_relative_error=? WHERE task_id=? AND bucket=?',
        );
        for (const row of rows) {
          const actual = duration - Number(row.elapsed);
          if (actual < 0) continue;
          const error = predictionError(
            Number(row.min),
            Number(row.max),
            actual,
            row.median === null ? null : Number(row.median),
          );
          update.run(
            actual,
            error.absoluteSeconds,
            error.relativeError,
            Number(error.covered),
            error.medianAbsoluteSeconds,
            error.medianRelativeError,
            task.id,
            Number(row.bucket),
          );
        }
      } else {
        this.database
          .prepare('DELETE FROM predictions WHERE task_id=?')
          .run(task.id);
      }
      this.database
        .prepare(
          'DELETE FROM executions WHERE id IN (SELECT id FROM executions ORDER BY ended_at DESC LIMIT -1 OFFSET 5000)',
        )
        .run();
      this.database
        .prepare(
          "DELETE FROM predictions WHERE task_id NOT IN (SELECT id FROM executions) AND at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')",
        )
        .run();
      this.database
        .prepare(
          'DELETE FROM predictions WHERE rowid IN (SELECT rowid FROM predictions ORDER BY at DESC LIMIT -1 OFFSET 640000)',
        )
        .run();
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  /** Save only supported predictions issued online before the observed execution ends. */
  record(
    task: TaskObservation,
    prediction: EtaPrediction,
    activeAge: number,
    shadows: ShadowEstimates | null = null,
  ): void {
    if (
      prediction.state !== 'available' ||
      prediction.minRemainingSeconds === null ||
      prediction.maxRemainingSeconds === null ||
      !prediction.method ||
      !Number.isFinite(activeAge) ||
      (prediction.medianRemainingSeconds != null &&
        (!Number.isFinite(prediction.medianRemainingSeconds) ||
          prediction.medianRemainingSeconds < prediction.minRemainingSeconds ||
          prediction.medianRemainingSeconds > prediction.maxRemainingSeconds))
    )
      return;
    this.database
      .prepare(
        'INSERT OR IGNORE INTO predictions (task_id,bucket,at,elapsed,min,max,method,median,shadows) SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM predictions WHERE task_id=?) < 128',
      )
      .run(
        task.id,
        Math.floor(activeAge / 30),
        prediction.estimatedAt,
        activeAge,
        prediction.minRemainingSeconds,
        prediction.maxRemainingSeconds,
        prediction.method,
        prediction.medianRemainingSeconds ?? null,
        shadows &&
          ['p35', 'p65', 'recent32'].every(
            (key) =>
              Number.isFinite(shadows[key as keyof ShadowEstimates]) &&
              shadows[key as keyof ShadowEstimates] >= 0,
          )
          ? JSON.stringify({
              p35: shadows.p35,
              p65: shadows.p65,
              recent32: shadows.recent32,
            })
          : null,
        task.id,
      );
  }

  /** Report task-weighted errors/coverage to avoid overweighting long, noisy tasks. */
  metrics(cohort?: Pick<TaskObservation, 'model' | 'source'>): EtaHealth {
    const counts = this.database
      .prepare(
        'SELECT COUNT(*) AS count, SUM(eligible) AS eligible FROM executions',
      )
      .get()!;
    const filter = cohort
      ? " AND json_extract(e.payload, '$.model') IS ? AND json_extract(e.payload, '$.source') = ?"
      : '';
    const evaluation = this.database.prepare(
      `SELECT COUNT(*) AS tasks, SUM(n) AS predictions, AVG(mae) AS mae, AVG(coverage) AS coverage, AVG(relative_error) AS relative_error, COUNT(median_mae) AS median_tasks, AVG(median_mae) AS median_mae, AVG(median_relative_error) AS median_relative_error FROM (SELECT p.task_id, COUNT(*) AS n, AVG(p.absolute_error) AS mae, AVG(p.covered) AS coverage, AVG(p.relative_error) AS relative_error, AVG(p.median_absolute_error) AS median_mae, AVG(p.median_relative_error) AS median_relative_error FROM predictions p JOIN executions e ON e.id=p.task_id WHERE p.actual IS NOT NULL${filter} GROUP BY p.task_id)`,
    );
    const evaluations = cohort
      ? evaluation.get(cohort.model, cohort.source)!
      : evaluation.get()!;
    const eligible = Number(counts.eligible ?? 0);
    return {
      experiment: readExperiment(this.database, cohort),
      state: 'ready',
      executions: Number(counts.count),
      eligible,
      evaluatedTasks: Number(evaluations.tasks),
      evaluatedPredictions: Number(evaluations.predictions ?? 0),
      meanAbsoluteErrorSeconds:
        evaluations.mae === null ? null : Number(evaluations.mae),
      coverage:
        evaluations.coverage === null ? null : Number(evaluations.coverage),
      meanRelativeError:
        evaluations.relative_error === null
          ? null
          : Number(evaluations.relative_error),
      median: {
        evaluatedTasks: Number(evaluations.median_tasks),
        meanAbsoluteErrorSeconds:
          evaluations.median_mae === null
            ? null
            : Number(evaluations.median_mae),
        meanRelativeError:
          evaluations.median_relative_error === null
            ? null
            : Number(evaluations.median_relative_error),
      },
    };
  }

  /** Close this engine's own database only. */
  close(): void {
    this.database.close();
  }
}
