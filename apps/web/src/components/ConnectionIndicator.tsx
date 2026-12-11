import type { MonitorHealth } from '@codex-monitor/shared';
import { relativeLabel } from '../session-presentation';
import { Icon } from './Icon';

/** Distinguish transport connectivity, monitor availability and last data arrival. */
export function ConnectionIndicator({
  connection,
  health,
  updatedAt,
  now,
}: {
  /** SSE transport state. */
  connection: 'connecting' | 'connected' | 'disconnected';
  /** Actual reader availability, if a snapshot has arrived. */
  health: MonitorHealth | undefined;
  /** Epoch milliseconds when the latest snapshot arrived. */
  updatedAt: number | null;
  /** Current epoch milliseconds for the age label. */
  now: number;
}) {
  const available =
    connection === 'connected' &&
    health &&
    !['unavailable', 'stopped'].includes(health.state);
  const label =
    connection === 'disconnected'
      ? 'Desconectado'
      : connection === 'connecting'
        ? 'Conectando'
        : !available
          ? 'Indisponível'
          : health.state === 'initializing'
            ? 'Lendo sessões'
            : health.state === 'degraded'
              ? 'Monitoramento parcial'
              : 'Conectado';
  return (
    <div className="connection-indicator" role="status" aria-live="polite">
      <span
        className={`connection-state ${available ? 'is-online' : 'is-offline'}`}
      >
        <span className="connection-dot" />
        {label}
      </span>
      <span
        className="update-age"
        title={
          updatedAt
            ? new Date(updatedAt).toLocaleString('pt-BR')
            : 'Aguardando o primeiro snapshot'
        }
      >
        {updatedAt
          ? `Atualizado ${relativeLabel(updatedAt, now)}`
          : 'Aguardando atualização'}
        <Icon
          name="refresh"
          size={15}
          className={connection === 'connecting' ? 'is-spinning' : ''}
        />
      </span>
    </div>
  );
}
