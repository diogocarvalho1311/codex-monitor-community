import type {
  EtaExperiment,
  EtaTrial,
  TaskObservation,
} from '@codex-monitor/shared';
import { comparableHistory } from './similarity.js';
import { quantile } from './estimate.js';
import type { DatabaseSync } from 'node:sqlite';

/** Fixed candidates are scored prospectively; none changes the displayed ETA or confidence. */
export type ShadowEstimates = Record<'p35' | 'p65' | 'recent32', number>;

/** Derive bounded challengers from completed history available strictly at prediction time. */
export function shadowEstimates(
  task: TaskObservation,
  history: TaskObservation[],
  age: number,
  now: number,
): ShadowEstimates | null {
  const full = comparableHistory(task, history, age, now).residuals;
  if (full.length < 8) return null;
  const recent = history
    .filter(
      (run) =>
        run.id !== task.id &&
        run.reliable &&
        run.outcome === 'completed' &&
        run.endedAt &&
        Date.parse(run.endedAt) <= now &&
        Date.parse(run.lastEventAt) <= now &&
        run.model === task.model &&
        run.source === task.source,
    )
    .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))
    .slice(0, 32);
  const sample = comparableHistory(task, recent, age, now).residuals;
  return {
    p35: quantile(full, 0.35),
    p65: quantile(full, 0.65),
    recent32: quantile(sample.length >= 8 ? sample : full, 0.5),
  };
}

/** One anonymous numeric pair; rows come only from predictions made before a confirmed conclusion. */
export interface ScoredPoint {
  /** Hashed task identity, used internally only to assign equal weight to each task. */
  task: string;
  /** Active seconds already elapsed when the prediction was saved. */
  elapsed: number;
  /** Remaining seconds actually observed after completion. */
  actual: number;
  /** Central estimate actually shown then, never reconstructed. */
  predicted: number;
  /** Predetermined numeric challengers saved at the same instant, or null for legacy rows. */
  shadows: ShadowEstimates | null;
}

/** Task-weighted, paired evaluation; old baseline-only rows cannot count as challenger evidence. */
export function summarizeExperiment(points: ScoredPoint[]): EtaExperiment {
  const groups = new Map<string, ScoredPoint[]>();
  for (const point of points) {
    const rows = groups.get(point.task) ?? [];
    rows.push(point);
    groups.set(point.task, rows);
  }
  const tasks = [...groups.values()].map((rows) =>
    rows.sort((a, b) => a.elapsed - b.elapsed),
  );
  const mean = (values: number[]) =>
    values.length
      ? values.reduce((sum, n) => sum + n, 0) / values.length
      : null;
  const error = (p: ScoredPoint) => Math.abs(p.predicted - p.actual);
  const trials: EtaTrial[] = (['p35', 'p65', 'recent32'] as const).map(
    (method) => {
      const paired = tasks.flatMap((rows) => {
        const pairs = rows.filter(
          (p) =>
            p.shadows !== null &&
            Number.isFinite(p.shadows[method]) &&
            p.shadows[method] >= 0,
        );
        return pairs.length
          ? [
              {
                baseline: mean(pairs.map(error))!,
                candidate: mean(
                  pairs.map((p) => Math.abs(p.shadows![method] - p.actual)),
                )!,
              },
            ]
          : [];
      });
      return {
        method,
        evaluatedTasks: paired.length,
        baselineMaeSeconds: mean(paired.map((p) => p.baseline)),
        candidateMaeSeconds: mean(paired.map((p) => p.candidate)),
        taskWinRate: mean(paired.map((p) => Number(p.candidate < p.baseline))),
      };
    },
  );
  return {
    evaluatedTasks: tasks.length,
    firstPredictionMaeSeconds: mean(tasks.map((rows) => error(rows[0]!))),
    lastPredictionMaeSeconds: mean(tasks.map((rows) => error(rows.at(-1)!))),
    withinTwoMinutes: mean(
      tasks.map((rows) => mean(rows.map((p) => Number(error(p) <= 120)))!),
    ),
    trials,
  };
}

/** Read at most 200 recent evaluated tasks / 25,600 sampled points, including legacy databases, without writes. */
export function readExperiment(
  database: DatabaseSync,
  cohort?: Pick<TaskObservation, 'model' | 'source'>,
): EtaExperiment {
  const hasShadows = database
    .prepare('PRAGMA table_info(predictions)')
    .all()
    .some((row) => row.name === 'shadows');
  const filter = cohort
    ? " AND json_extract(e.payload, '$.model') IS ? AND json_extract(e.payload, '$.source') = ?"
    : '';
  const query = database.prepare(
    `SELECT p.task_id,p.elapsed,p.actual,p.median,${hasShadows ? 'p.shadows' : 'NULL AS shadows'} FROM predictions p WHERE p.actual IS NOT NULL AND p.median IS NOT NULL AND p.task_id IN (SELECT p.task_id FROM predictions p JOIN executions e ON e.id=p.task_id WHERE p.actual IS NOT NULL AND p.median IS NOT NULL${filter} GROUP BY p.task_id ORDER BY MAX(e.ended_at) DESC LIMIT 200) ORDER BY p.at DESC LIMIT 25600`,
  );
  const rows = cohort ? query.all(cohort.model, cohort.source) : query.all();
  const points: ScoredPoint[] = rows.flatMap((row) => {
    let shadows: ShadowEstimates | null = null;
    try {
      const value = row.shadows
        ? (JSON.parse(String(row.shadows)) as ShadowEstimates)
        : null;
      if (
        value &&
        ['p35', 'p65', 'recent32'].every(
          (key) =>
            Number.isFinite(value[key as keyof ShadowEstimates]) &&
            value[key as keyof ShadowEstimates] >= 0,
        )
      )
        shadows = value;
    } catch {
      /* Invalid optional candidate data never becomes evidence of accuracy. */
    }
    return Number.isFinite(Number(row.median)) &&
      Number(row.median) >= 0 &&
      Number.isFinite(Number(row.actual)) &&
      Number(row.actual) >= 0
      ? [
          {
            task: String(row.task_id),
            elapsed: Number(row.elapsed),
            actual: Number(row.actual),
            predicted: Number(row.median),
            shadows,
          },
        ]
      : [];
  });
  return summarizeExperiment(points);
}
