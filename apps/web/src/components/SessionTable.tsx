import type { CodexSession } from '@codex-monitor/shared';
import {
  dateLabel,
  elapsedDescription,
  elapsedLabel,
  relativeLabel,
} from '../session-presentation';
import type { SessionSort } from '../session-presentation';
import { EtaDisplay } from './EtaDisplay';
import { Icon } from './Icon';
import { StatusBadge } from './StatusBadge';
import { isRecentlyCompleted } from '../session-recent';
import { InputNotice } from './InputNotice';
import { sessionAttention } from '../session-attention';

/** Compact mouse-selectable row with a native button for keyboard access. */
export function SessionRow({
  session,
  now,
  selected,
  onOpen,
}: {
  /** Sanitized summary from the real snapshot. */
  session: CodexSession;
  /** Current epoch milliseconds for durations. */
  now: number;
  /** Whether this session is open in the temporary drawer. */
  selected: boolean;
  /** Open details for this stable ID. */
  onOpen: (id: string) => void;
}) {
  const project = session.project?.name ?? 'Projeto não identificado';
  return (
    <tr
      data-attention={sessionAttention(session)}
      data-recent={isRecentlyCompleted(session, now) || undefined}
      onClick={() => onOpen(session.id)}
      data-selected={selected || undefined}
    >
      <td>
        <button
          type="button"
          className="project-button"
          aria-label={`Ver detalhes de ${project}, sessão ${session.id}`}
          onClick={(event) => {
            event.stopPropagation();
            onOpen(session.id);
          }}
        >
          <Icon name="folder" size={18} />
          <span title={project}>{project}</span>
        </button>
      </td>
      <td className="task-cell">
        <span
          className="task-text"
          title="Abra os detalhes para ler o último prompt"
        >
          {session.latestTurn?.prompt ??
            (session.historyComplete
              ? 'Última tarefa indisponível'
              : 'Lendo histórico da sessão…')}
        </span>
        {session.activity?.task && (
          <span className="task-report-preview">
            Último relato: {session.activity.task}
          </span>
        )}
      </td>
      <td>
        <StatusBadge
          status={session.status}
          recent={isRecentlyCompleted(session, now)}
        />
        <InputNotice session={session} />
      </td>
      <td>
        <span className="time-cell" title={elapsedDescription(session)}>
          <Icon name="clock" size={15} />
          {elapsedLabel(session, now)}
        </span>
      </td>
      <td>
        <EtaDisplay session={session} />
      </td>
      <td>
        <time
          className="activity-cell"
          dateTime={session.lastActivityAt ?? undefined}
          title={dateLabel(session.lastActivityAt)}
        >
          {relativeLabel(session.lastActivityAt, now)}
        </time>
      </td>
    </tr>
  );
}

/** Full-width, sticky-header table; sorting remains local and never modifies sessions. */
export function SessionTable({
  sessions,
  now,
  sort,
  onSort,
  selectedId,
  onOpen,
}: {
  /** Real sessions after text/status filtering. */
  sessions: CodexSession[];
  /** Current epoch milliseconds. */
  now: number;
  /** Current sort column/direction. */
  sort: SessionSort;
  /** Toggle ordering for a supported column. */
  onSort: (key: SessionSort['key']) => void;
  /** Stable ID selected in the drawer. */
  selectedId: string | null;
  /** Open a session's real details. */
  onOpen: (id: string) => void;
}) {
  const heading = (key: SessionSort['key'], label: string) => (
    <th
      scope="col"
      aria-sort={
        sort.key === key
          ? sort.direction === 'asc'
            ? 'ascending'
            : 'descending'
          : 'none'
      }
    >
      <button type="button" onClick={() => onSort(key)}>
        {label}
        <Icon
          name={
            sort.key === key
              ? sort.direction === 'asc'
                ? 'up'
                : 'down'
              : 'sort'
          }
          size={13}
        />
      </button>
    </th>
  );
  return (
    <div
      className="table-scroll"
      tabIndex={0}
      role="region"
      aria-label="Tabela de sessões, com rolagem"
    >
      <table className="sessions-table">
        <caption className="sr-only">
          Sessões do Codex. Selecione um projeto para abrir os detalhes.
        </caption>
        <colgroup>
          <col className="col-project" />
          <col className="col-task" />
          <col className="col-status" />
          <col className="col-elapsed" />
          <col className="col-eta" />
          <col className="col-activity" />
        </colgroup>
        <thead>
          <tr>
            {heading('project', 'Projeto')}
            <th scope="col">Última tarefa</th>
            {heading('status', 'Status')}
            <th scope="col">Tempo decorrido</th>
            <th scope="col">Tempo de espera</th>
            {heading('activity', 'Última atividade')}
          </tr>
        </thead>
        <tbody>
          {sessions.map((session) => (
            <SessionRow
              key={session.id}
              session={session}
              now={now}
              selected={selectedId === session.id}
              onOpen={onOpen}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
