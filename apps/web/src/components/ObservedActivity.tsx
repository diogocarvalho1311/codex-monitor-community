import type {
  CodexSession,
  ObservedActivity as Activity,
} from '@codex-monitor/shared';
import { relativeLabel } from '../session-presentation';

const labels: Record<Activity['kind'], [string, string]> = {
  reading: ['Revisando arquivos', 'Revisão de arquivos'],
  searching: ['Pesquisando', 'Pesquisa'],
  command: ['Executando script', 'Execução de script'],
  testing: ['Rodando testes', 'Verificação de testes'],
  editing: ['Editando arquivos', 'Edição de arquivos'],
  tool: ['Usando ferramenta', 'Uso de ferramenta'],
};

/** Show the latest observed action with age, never present an earlier task as current execution. */
export function ObservedActivity({
  session,
  now,
  compact = false,
}: {
  /** Sanitized fixed category; commands and outputs never reach this component. */
  session: CodexSession;
  /** Current epoch milliseconds, also expires ongoing labels during disconnection. */
  now: number;
  /** Match the existing compact card surface. */
  compact?: boolean;
}) {
  const activity = session.observedActivity;
  if (!activity) return null;
  const previous = Boolean(
    session.latestTurn?.startedAt && activity.at < session.latestTurn.startedAt,
  );
  const active =
    !previous &&
    activity.phase === 'started' &&
    session.status === 'running' &&
    session.statusReason !== 'monitor-unavailable' &&
    now - Date.parse(activity.at) >= 0 &&
    now - Date.parse(activity.at) <= 120000;
  return (
    <section
      className={`agent-activity observed-activity ${compact ? 'is-compact' : ''}`}
    >
      <div className="activity-heading">
        <h3>
          {active ? 'Atividade detectada' : 'Última atividade registrada'}
        </h3>
        {previous && (
          <span className="report-freshness is-stale">Tarefa anterior</span>
        )}
      </div>
      <p className="observed-action">{labels[activity.kind][active ? 0 : 1]}</p>
      <p className="activity-provenance">
        Registros do Codex ·{' '}
        <time dateTime={activity.at}>{relativeLabel(activity.at, now)}</time>
        {!active && activity.phase === 'started'
          ? ' · término não confirmado'
          : ''}
      </p>
    </section>
  );
}
