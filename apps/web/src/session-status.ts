import type { SessionStatus } from '@codex-monitor/shared';

/** Labels shared by filters and session rows. */
export const statusLabels: Record<SessionStatus, string> = {
  running: 'Executando',
  waiting: 'Aguardando',
  completed: 'Concluída',
  error: 'Erro',
  idle: 'Ociosa',
  unknown: 'Desconhecida',
};
