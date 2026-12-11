import { useEffect, useRef } from 'react';
import type {
  CodexSession,
  MonitorHealth,
  EtaExperiment,
} from '@codex-monitor/shared';
import { EtaExperimentDetails } from './EtaExperimentDetails';
import {
  dateLabel,
  elapsedDescription,
  elapsedLabel,
  eventLabels,
  statusReasons,
} from '../session-presentation';
import { useSessionDetails } from '../use-session-details';
import { EtaDetails } from './EtaDisplay';
import { Icon } from './Icon';
import { StatusBadge } from './StatusBadge';
import { isRecentlyCompleted } from '../session-recent';
import { AgentActivity } from './AgentActivity';
import { InputNotice } from './InputNotice';
import { ObservedActivity } from './ObservedActivity';

/** Temporary modal drawer with native focus trapping, Escape and focus restoration. */
export function SessionDrawer({
  id,
  session,
  revision,
  health,
  experiment,
  now,
  onClose,
}: {
  /** Selected stable session ID; null closes the drawer. */
  id: string | null;
  /** Live summary from SSE, taking precedence over any cached detail response. */
  session: CodexSession | null;
  /** Monitor revision triggers retrieval of updated lifecycle evidence. */
  revision: number;
  /** Global monitoring diagnostics, clearly labeled as global. */
  health: MonitorHealth | undefined;
  /** Global prospective testing; never attributed to the selected task. */
  experiment?: EtaExperiment | undefined;
  /** Current epoch milliseconds for elapsed time. */
  now: number;
  /** Clear the selected session and close the overlay. */
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const result = useSessionDetails(id, revision);
  const details = result?.detail;
  const current = session ?? details;
  useEffect(() => {
    const element = dialog.current;
    if (id && element && !element.open) element.showModal();
    else if (!id && element?.open) element.close();
  }, [id]);

  return (
    <dialog
      ref={dialog}
      className="session-drawer"
      aria-labelledby="session-detail-title"
      onCancel={onClose}
      onClose={onClose}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose();
      }}
    >
      <div className="drawer-header">
        <div>
          <p className="eyebrow">Sessão do Codex</p>
          <h2 id="session-detail-title">Detalhes da sessão</h2>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Fechar detalhes"
          onClick={onClose}
        >
          <Icon name="close" size={20} />
        </button>
      </div>
      <div className="drawer-body">
        {current && (
          <>
            <div className="drawer-project">
              <span className="drawer-folder">
                <Icon name="folder" size={23} />
              </span>
              <div>
                <h3>{current.project?.name ?? 'Projeto não identificado'}</h3>
                {current.title && <p>{current.title}</p>}
                <p>{current.project?.directory ?? 'Diretório indisponível'}</p>
              </div>
            </div>
            <div className="drawer-state">
              <StatusBadge
                status={current.status}
                recent={isRecentlyCompleted(current, now)}
              />
              <span title={elapsedDescription(current)}>
                <Icon name="clock" size={15} />
                {elapsedLabel(current, now)}
              </span>
            </div>
            <p className="evidence-description">
              {statusReasons[current.statusReason] ??
                'Não há evidência suficiente para uma classificação mais precisa.'}
            </p>
            <InputNotice session={current} />
            <ObservedActivity session={current} now={now} />
            <AgentActivity session={current} now={now} />
            <EtaExperimentDetails experiment={experiment} />
            <dl className="detail-metadata">
              <div>
                <dt>ID da sessão</dt>
                <dd className="session-id">{current.id}</dd>
              </div>
              <div>
                <dt>Última atividade</dt>
                <dd>{dateLabel(current.lastActivityAt)}</dd>
              </div>
              <div>
                <dt>Início da tarefa</dt>
                <dd>{dateLabel(current.latestTurn?.startedAt ?? null)}</dd>
              </div>
              <div>
                <dt>Origem</dt>
                <dd>
                  {current.source === 'vscode'
                    ? 'VS Code'
                    : current.source === 'cli'
                      ? 'Codex CLI'
                      : current.source === 'subagent'
                        ? 'Subagente'
                        : 'Não identificada'}
                </dd>
              </div>
            </dl>
            <EtaDetails session={current} />
            <section className="drawer-section">
              <h3>Último prompt</h3>
              <p className="prompt-box">
                {current.latestTurn?.prompt ??
                  'Texto do último prompt indisponível nos registros.'}
              </p>
              <p className="drawer-hint">
                Trecho disponível nos registros, limitado a 2.000 caracteres.
                Anexos não são abertos.
              </p>
            </section>
          </>
        )}
        {!result && (
          <p className="drawer-message" role="status">
            Carregando detalhes da sessão…
          </p>
        )}
        {result?.error && (
          <p className="drawer-message" role="alert">
            {result.error}
          </p>
        )}
        {details && (
          <section className="drawer-section">
            <h3>
              Eventos relevantes{' '}
              <span className="section-count">{details.events.length}</span>
            </h3>
            {details.events.length ? (
              <ol className="event-list">
                {[...details.events].reverse().map((event) => (
                  <li key={event.id}>
                    <span className="event-dot" />
                    <div>
                      <p>{eventLabels[event.kind]}</p>
                      <time dateTime={event.at ?? undefined}>
                        {dateLabel(event.at)}
                      </time>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="drawer-hint">
                Nenhum evento de ciclo de vida identificado.
              </p>
            )}
          </section>
        )}
        {health && (
          <section className="drawer-section">
            <h3>Diagnóstico do monitor</h3>
            <dl className="detail-metadata">
              <div>
                <dt>Registros acompanhados</dt>
                <dd>{health.files}</dd>
              </div>
              <div>
                <dt>Linhas inválidas</dt>
                <dd>{health.invalidLines}</dd>
              </div>
              <div>
                <dt>Linhas acima do limite</dt>
                <dd>{health.oversizedLines}</dd>
              </div>
              <div>
                <dt>Leitura da sessão</dt>
                <dd>
                  {current?.historyComplete
                    ? 'Atualizada até a última leitura'
                    : 'Ainda não confirmada'}
                </dd>
              </div>
            </dl>
            <p className="drawer-hint">
              Os contadores de diagnóstico se referem ao monitor completo.
            </p>
          </section>
        )}
      </div>
      <div className="drawer-footer">
        <Icon name="idle" size={14} />
        Somente leitura. Nenhuma ação modifica esta sessão.
      </div>
    </dialog>
  );
}
