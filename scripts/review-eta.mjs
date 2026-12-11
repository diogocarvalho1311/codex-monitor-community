/** Review only genuinely paired online forecasts, including duration-specific regressions; never changes the model. */
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { summarizeExperiment } from '../packages/eta-engine/dist/experiment.js';

try {
  const directory =
    process.env.CODEX_MONITOR_DATA_DIR ??
    (process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'Codex Monitor')
      : process.platform === 'win32'
        ? join(
            process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'),
            'Codex Monitor',
          )
        : join(homedir(), '.local', 'share', 'codex-monitor'));
  const database = new DatabaseSync(join(directory, 'eta.sqlite'), {
    readOnly: true,
  });
  let rows;
  try {
    rows = database
      .prepare(
        'SELECT task_id,elapsed,actual,median,shadows FROM predictions WHERE actual IS NOT NULL AND median IS NOT NULL AND shadows IS NOT NULL AND task_id IN (SELECT p.task_id FROM predictions p JOIN executions e ON e.id=p.task_id WHERE p.actual IS NOT NULL AND p.median IS NOT NULL AND p.shadows IS NOT NULL GROUP BY p.task_id ORDER BY MAX(e.ended_at) DESC LIMIT 200) ORDER BY at DESC LIMIT 25600',
      )
      .all();
  } finally {
    database.close();
  }
  const points = rows.flatMap((row) => {
    try {
      const shadows = JSON.parse(String(row.shadows));
      const point = {
        task: String(row.task_id),
        elapsed: Number(row.elapsed),
        actual: Number(row.actual),
        predicted: Number(row.median),
        shadows,
      };
      return [
        point.elapsed,
        point.actual,
        point.predicted,
        shadows.p35,
        shadows.p65,
        shadows.recent32,
      ].every((n) => Number.isFinite(n) && n >= 0)
        ? [point]
        : [];
    } catch {
      return [];
    }
  });
  const all = summarizeExperiment(points);
  const byDuration = [
    ['up-to-two-minutes', 0, 120],
    ['two-to-ten-minutes', 120, 600],
    ['over-ten-minutes', 600, Infinity],
  ].map(([duration, min, max]) => ({
    duration,
    ...summarizeExperiment(
      points.filter(
        (p) => p.actual + p.elapsed >= min && p.actual + p.elapsed < max,
      ),
    ),
  }));
  const decisions = all.trials.map((trial) => {
    const bins = byDuration.map((bin) =>
      bin.trials.find((t) => t.method === trial.method),
    );
    const sufficient =
      trial.evaluatedTasks >= 30 &&
      bins.every((bin) => bin.evaluatedTasks >= 8);
    const regression = bins.some(
      (bin) =>
        bin.evaluatedTasks >= 8 &&
        bin.candidateMaeSeconds > bin.baselineMaeSeconds,
    );
    return {
      method: trial.method,
      decision: !sufficient
        ? 'collect-more-paired-tasks'
        : regression
          ? 'keep-baseline-duration-regression'
          : trial.candidateMaeSeconds < trial.baselineMaeSeconds
            ? 'eligible-for-manual-heldout-review'
            : 'keep-baseline-no-improvement',
    };
  });
  console.log(
    JSON.stringify(
      {
        capturedAt: new Date().toISOString(),
        all,
        byDuration,
        decisions,
        note: 'No automatic promotion. Completed duration is used only for evaluation, never as a predictor. All comparisons use exactly the same saved prediction instants.',
      },
      null,
      2,
    ),
  );
} catch {
  console.error(
    'Não foi possível revisar as estatísticas. Nenhum caminho, ID ou conversa foi impresso.',
  );
  process.exitCode = 1;
}
