/** Compare midpoint and median on chronological statistical metadata, opening SQLite read only. */
import { DatabaseSync } from 'node:sqlite';
import {
  activeSeconds,
  landmarkAt,
  validObservation,
} from '../packages/eta-engine/dist/features.js';
import { comparableHistory } from '../packages/eta-engine/dist/similarity.js';
import { quantile } from '../packages/eta-engine/dist/estimate.js';
import { shadowEstimates } from '../packages/eta-engine/dist/experiment.js';

/** Task-weighted kernel evaluation; no smoothing or online confidence replay is claimed. */
function evaluate(runs, targets) {
  const tasks = [];
  let attempts = 0,
    predictions = 0;
  for (const run of targets) {
    const points = [];
    for (const age of [1, 10, 30, 60, 120, 300, 600, 1200]) {
      const duration = activeSeconds(run, 0);
      if (age >= duration) continue;
      const checkpoint = landmarkAt(run, age);
      if (!checkpoint) continue;
      const now = Date.parse(run.startedAt) + age * 1000;
      const current = {
        ...run,
        endedAt: null,
        lastEventAt: new Date(now).toISOString(),
        outcome: 'running',
        operations: checkpoint.operations,
        errors: checkpoint.errors,
        plan: checkpoint.plan,
        checkpoints: run.checkpoints.filter(
          (point) => point.activeSeconds <= age,
        ),
      };
      attempts++;
      const { residuals } = comparableHistory(current, runs, age, now);
      if (residuals.length < 8) continue;
      const min = quantile(residuals, 0.1),
        max = quantile(residuals, 0.9),
        actual = duration - age;
      const shadows = shadowEstimates(current, runs, age, now);
      points.push({
        midpointError: Math.abs((min + max) / 2 - actual),
        medianError: Math.abs(quantile(residuals, 0.5) - actual),
        p35Error: Math.abs(shadows.p35 - actual),
        p65Error: Math.abs(shadows.p65 - actual),
        recent32Error: Math.abs(shadows.recent32 - actual),
        coverage: Number(min <= actual && actual <= max),
        width: max - min,
      });
      predictions++;
    }
    if (points.length)
      tasks.push(
        Object.fromEntries(
          [
            'midpointError',
            'medianError',
            'p35Error',
            'p65Error',
            'recent32Error',
            'coverage',
            'width',
          ].map((key) => [
            key,
            points.reduce((sum, p) => sum + p[key], 0) / points.length,
          ]),
        ),
      );
  }
  const mean = (key) =>
    tasks.length
      ? tasks.reduce((sum, task) => sum + task[key], 0) / tasks.length
      : null;
  return {
    evaluatedTasks: tasks.length,
    attempts,
    predictions,
    abstentions: attempts - predictions,
    midpointMaeSeconds: mean('midpointError'),
    medianMaeSeconds: mean('medianError'),
    p35MaeSeconds: mean('p35Error'),
    p65MaeSeconds: mean('p65Error'),
    recent32MaeSeconds: mean('recent32Error'),
    coverage: mean('coverage'),
    meanWidthSeconds: mean('width'),
  };
}

/** Print aggregates only; database paths, IDs and individual metadata never reach stdout. */
function main() {
  const [path, ...extra] = process.argv.slice(2);
  if (!path || extra.length) {
    console.error('Uso: pnpm eta:compare <banco-estatistico.sqlite>');
    process.exitCode = 1;
    return;
  }
  const database = new DatabaseSync(path, { readOnly: true });
  let runs;
  try {
    runs = database
      .prepare(
        'SELECT payload FROM executions ORDER BY ended_at DESC LIMIT 5000',
      )
      .all()
      .map((row) => JSON.parse(row.payload))
      .filter(
        (run) =>
          validObservation(run) &&
          run.reliable &&
          run.outcome === 'completed' &&
          run.waitSeconds === 0 &&
          !run.waitingSince,
      )
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  } finally {
    database.close();
  }
  const trainingEnd = Math.floor(runs.length * 0.6),
    developmentEnd = Math.floor(runs.length * 0.8);
  console.log(
    JSON.stringify(
      {
        eligibleTasks: runs.length,
        initialTrainingTasks: trainingEnd,
        developmentTasks: developmentEnd - trainingEnd,
        reservedTasks: runs.length - developmentEnd,
        development: evaluate(runs, runs.slice(trainingEnd, developmentEnd)),
        reserved: evaluate(runs, runs.slice(developmentEnd)),
      },
      null,
      2,
    ),
  );
}

try {
  main();
} catch {
  console.error(
    'Não foi possível comparar as estatísticas. Nenhum registro individual foi impresso.',
  );
  process.exitCode = 1;
}
