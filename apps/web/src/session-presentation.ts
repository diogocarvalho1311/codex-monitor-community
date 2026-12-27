import type {
  CodexSession,
  SessionEvent,
  SessionStatus,
} from '@codex-monitor/shared';

/** Shared ordering controls; default is operational status, then newest activity. */
export interface SessionSort {
  /** Column used for ordering. */
  key: 'activity' | 'project' | 'status';
  /** Ascending or descending order of the selected column. */
  direction: 'asc' | 'desc';
}

/** Translate evidence without adding conclusions absent from the reader. */
export const statusReasons: Record<string, string> = {
  'explicit-start': 'Início de tarefa registrado.',
  'explicit-completion': 'Conclusão explícita registrada.',
  'explicit-error': 'Erro de tarefa registrado.',
  'explicit-user-action-request': 'Solicitação explícita de ação do usuário.',
  'explicit-user-input-tool':
    'Uma ferramenta solicitou uma resposta do usuário.',
  'explicit-input-response': 'Resposta à solicitação registrada.',
  'stale-execution-evidence':
    'Sem evidência recente suficiente para confirmar execução ou espera.',
  'live-execution-confirmed':
    'A extensão confirmou este turno em execução pelo canal local. Os arquivos podem ficar sem atualização durante o processamento.',
  'live-user-action-request':
    'A extensão confirmou que este turno aguarda uma resposta ou aprovação pelo canal local.',
  'reading-history': 'A leitura inicial do arquivo ainda está em andamento.',
  'metadata-only': 'Sessão existente, sem tarefa ativa confirmada.',
  'request-without-start':
    'Solicitação registrada sem início de execução confirmado.',
  'activity-without-start':
    'Atividade registrada sem um início de tarefa conhecido.',
  'interrupted-without-completion':
    'Interrupção registrada sem conclusão da tarefa.',
  'monitor-unavailable': 'O monitor não consegue confirmar o estado atual.',
  'missing-metadata': 'Metadados insuficientes para identificar o estado.',
  'missing-timestamp': 'O evento não contém um horário válido.',
  'unreadable-record': 'Um registro ilegível impede confirmar o estado atual.',
};

/** Labels for normalized lifecycle events, without displaying tool output. */
export const eventLabels: Record<SessionEvent['kind'], string> = {
  started: 'Tarefa iniciada',
  completed: 'Tarefa concluída',
  error: 'Erro na tarefa',
  waiting: 'Ação do usuário solicitada',
  resumed: 'Execução retomada',
  interrupted: 'Tarefa interrompida',
  'tool-error': 'Falha de ferramenta registrada',
};

const collator = new Intl.Collator('pt-BR', {
  sensitivity: 'base',
  numeric: true,
});
const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('pt-BR');

/** Operational priority shared by gallery and list, with latest activity as the tie-breaker. */
const statusOrder: Record<SessionStatus, number> = {
  running: 0,
  waiting: 1,
  error: 2,
  completed: 3,
  idle: 4,
  unknown: 5,
};

/** Search requests and reported work, then order deterministically without mutating snapshots. */
export function searchAndSort(
  sessions: CodexSession[],
  query: string,
  sort: SessionSort,
): CodexSession[] {
  const term = normalize(query.trim());
  return sessions
    .filter(
      (session) =>
        !term ||
        normalize(
          `${session.project?.name ?? ''} ${session.title ?? ''} ${session.latestTurn?.prompt ?? ''} ${session.activity?.task ?? ''} ${session.activity?.items.join(' ') ?? ''}`,
        ).includes(term),
    )
    .sort((a, b) => {
      const difference =
        sort.key === 'project'
          ? collator.compare(a.project?.name ?? '', b.project?.name ?? '')
          : sort.key === 'status'
            ? statusOrder[a.status] - statusOrder[b.status]
            : (Date.parse(a.lastActivityAt ?? '') || 0) -
              (Date.parse(b.lastActivityAt ?? '') || 0);
      return (
        difference * (sort.direction === 'asc' ? 1 : -1) ||
        (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? '') ||
        a.id.localeCompare(b.id)
      );
    });
}

/** Recorded elapsed duration; now is epoch milliseconds, never an ETA. */
export function elapsedLabel(session: CodexSession, now: number): string {
  const turn = session.latestTurn;
  if (!turn?.startedAt) return '—';
  const live = session.status === 'running' || session.status === 'waiting';
  const end = turn.endedAt
    ? Date.parse(turn.endedAt)
    : live
      ? now
      : Date.parse(session.lastActivityAt ?? turn.startedAt);
  const seconds = Math.max(
    0,
    Math.floor((end - Date.parse(turn.startedAt)) / 1000),
  );
  const hours = Math.floor(seconds / 3600),
    minutes = Math.floor((seconds % 3600) / 60);
  return hours
    ? `${hours} h ${minutes} min`
    : minutes
      ? `${minutes} min`
      : `${seconds} s`;
}

/** Explain whether the displayed elapsed time is live, frozen or unavailable. */
export function elapsedDescription(session: CodexSession): string {
  if (!session.latestTurn?.startedAt)
    return 'Início de execução não confirmado.';
  return !session.latestTurn.endedAt &&
    session.status !== 'running' &&
    session.status !== 'waiting'
    ? 'Tempo registrado até a última atividade conhecida.'
    : 'Tempo decorrido desde o início registrado da tarefa.';
}

/** Local date/time for detailed views; missing values remain explicitly unavailable. */
export function dateLabel(value: string | null): string {
  return value ? new Date(value).toLocaleString('pt-BR') : 'Indisponível';
}

/** Human-readable age of an ISO date or epoch milliseconds. */
export function relativeLabel(
  value: string | number | null,
  now: number,
): string {
  if (value === null) return 'Sem registro';
  const seconds = Math.max(
    0,
    Math.floor(
      (now - (typeof value === 'number' ? value : Date.parse(value))) / 1000,
    ),
  );
  if (seconds < 60) return `há ${seconds} s`;
  if (seconds < 3600) return `há ${Math.floor(seconds / 60)} min`;
  if (seconds < 86400) return `há ${Math.floor(seconds / 3600)} h`;
  return `há ${Math.floor(seconds / 86400)} d`;
}
