/** Read numeric online prediction/outcome pairs; print anonymous aggregates without modifying SQLite. */
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readExperiment } from '../packages/eta-engine/dist/experiment.js';

try {
  const [path, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error('Unexpected arguments');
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
  const database = new DatabaseSync(path ?? join(directory, 'eta.sqlite'), {
    readOnly: true,
  });
  try {
    const experiment = readExperiment(database);
    const examples = database
      .prepare(
        `SELECT p.at AS predictedAt, e.ended_at AS completedAt, p.elapsed AS elapsedSeconds, p.median AS predictedRemainingSeconds, p.actual AS actualRemainingSeconds FROM predictions p JOIN executions e ON e.id=p.task_id WHERE p.actual IS NOT NULL AND p.median IS NOT NULL AND p.bucket=(SELECT MIN(p2.bucket) FROM predictions p2 WHERE p2.task_id=p.task_id AND p2.actual IS NOT NULL AND p2.median IS NOT NULL) ORDER BY e.ended_at DESC LIMIT 10`,
      )
      .all();
    console.log(
      JSON.stringify(
        {
          capturedAt: new Date().toISOString(),
          phase: 'prospective-shadow-comparison',
          ...experiment,
          examples,
          note: 'Previsões realmente registradas online. Métodos alternativos não alteram o painel. Comparação recente limitada a 200 tarefas, com peso igual por tarefa; exemplos mostram a primeira previsão amostrada de cada tarefa. Sem promoção automática de métodos.',
        },
        null,
        2,
      ),
    );
  } finally {
    database.close();
  }
} catch {
  console.error(
    'Não foi possível ler a avaliação local. Nenhum caminho, ID ou registro individual de conversa foi impresso.',
  );
  process.exitCode = 1;
}
