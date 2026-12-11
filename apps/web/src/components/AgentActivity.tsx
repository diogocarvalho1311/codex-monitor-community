import type { CodexSession } from '@codex-monitor/shared';
import { relativeLabel } from '../session-presentation';
import { ObservedActivity } from './ObservedActivity';

/** Show attributed remaining work without claiming it is executing this instant. */
export function AgentActivity({
  session,
  now,
  compact = false,
}: {
  /** Backend-enriched summary; browser never reads board files. */
  session: CodexSession;
  /** Wall-clock time expires cached reports during disconnection. */
  now: number;
  /** Cards use a scrollable report; drawer expands all bounded items and notes. */
  compact?: boolean;
}) {
  const activity = session.activity;
  if (!activity)
    return session.observedActivity && compact ? (
      <ObservedActivity session={session} now={now} compact />
    ) : (
      <section className={`agent-activity ${compact ? 'is-compact' : ''}`}>
        <h3>Atividade relatada</h3>
        <p className="activity-missing">
          Sem relato disponível para esta sessão.
        </p>
      </section>
    );
  const stale =
    activity.freshness !== 'current' ||
    now - Date.parse(activity.updatedAt) > 300000 ||
    session.statusReason === 'monitor-unavailable';
  const previous = activity.freshness === 'previous-task';
  const shown = activity.items;
  return (
    <section
      className={`agent-activity ${compact ? 'is-compact' : ''} ${stale ? 'is-stale' : ''}`}
    >
      <div className="activity-heading">
        <h3>{stale ? 'Último relato do agente' : 'Atividade relatada'}</h3>
        <span className={`report-freshness ${stale ? 'is-stale' : ''}`}>
          {previous
            ? 'Tarefa anterior'
            : stale
              ? 'Desatualizado'
              : 'Atualizado'}
        </span>
      </div>
      {activity.task && (!compact || !shown.length) && (
        <p className="activity-task">{activity.task}</p>
      )}
      {shown.length > 0 && (
        <>
          <p className={`activity-list-label ${compact ? 'sr-only' : ''}`}>
            Itens restantes
            {activity.itemsLeft !== null ? ` · ${activity.itemsLeft}` : ''}
          </p>
          <ul className="activity-items">
            {shown.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </>
      )}
      {activity.blocker && (
        <p className="activity-blocker">Impedimento: {activity.blocker}</p>
      )}
      {activity.notes.length > 0 && (
        <ul className="activity-notes">
          {activity.notes.map((note, i) => (
            <li key={i}>{note}</li>
          ))}
        </ul>
      )}
      {!compact && (
        <>
          <p className="activity-agent-eta">
            Estado informado pelo agente:{' '}
            {
              {
                working: 'Trabalhando',
                idle: 'Ocioso',
                waiting: 'Aguardando',
                done: 'Concluído',
              }[activity.reportedState]
            }
          </p>
          {activity.eta && (
            <p className="activity-agent-eta">
              Tempo de espera informado pelo agente: {activity.eta}
            </p>
          )}
          <p className="drawer-hint">
            Informações publicadas pelo agente. Os itens descrevem trabalho
            restante; não confirmam qual item está executando neste instante.
          </p>
        </>
      )}
      <p className="activity-provenance">
        Cantica Agent Status <span aria-hidden="true">·</span>{' '}
        <time dateTime={activity.updatedAt}>
          {relativeLabel(activity.updatedAt, now)}
        </time>
        {previous && <span> · Relato de tarefa anterior</span>}
      </p>
      {compact && session.observedActivity && (
        <ObservedActivity session={session} now={now} compact />
      )}
    </section>
  );
}
