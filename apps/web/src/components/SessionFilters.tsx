import type { SessionStatus } from '@codex-monitor/shared';

/** Local presentation filters; recent is a timed subset of completed sessions. */
export type SessionFilter = SessionStatus | 'all' | 'recent';

const filters = [
  ['all', 'Todas'],
  ['running', 'Executando'],
  ['waiting', 'Aguardando'],
  ['completed', 'Concluídas'],
  ['recent', 'Recentes'],
  ['error', 'Erro'],
  ['idle', 'Ociosas'],
  ['unknown', 'Desconhecidas'],
] as const;

/** Status and recent-completion filters with counts from the current real snapshot. */
export function SessionFilters({
  selected,
  counts,
  onSelect,
}: {
  /** Selected status; all includes every discovered session. */
  selected: SessionFilter;
  /** Counts before local text search, keeping totals consistent with the cards. */
  counts: Record<SessionFilter, number> | null;
  /** Change the local filter only. */
  onSelect: (status: SessionFilter) => void;
}) {
  return (
    <div
      className="session-filters"
      role="group"
      aria-label="Filtrar sessões por status"
    >
      {filters.map(([status, label]) => (
        <button
          key={status}
          type="button"
          aria-pressed={selected === status}
          title={
            status === 'recent'
              ? 'Concluídas nos últimos 30 minutos'
              : undefined
          }
          onClick={() => onSelect(status)}
        >
          {label} <span>({counts?.[status] ?? '—'})</span>
        </button>
      ))}
    </div>
  );
}
