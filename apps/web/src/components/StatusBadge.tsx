import type { SessionStatus } from '@codex-monitor/shared';
import { statusLabels } from '../session-status';
import { Icon } from './Icon';
import type { IconName } from './Icon';

const icons: Record<SessionStatus, IconName> = {
  running: 'play',
  waiting: 'pause',
  completed: 'check',
  error: 'alert',
  idle: 'idle',
  unknown: 'help',
};

/** Always combine a status color with text and an icon. */
export function StatusBadge({
  status,
  recent = false,
}: {
  /** Normalized status supplied by the existing monitor. */
  status: SessionStatus;
  /** Presentation only; requires an explicitly completed latest task within the recent window. */
  recent?: boolean;
}) {
  const completedRecently = recent && status === 'completed';
  return (
    <span
      className={`status-badge status-${status}${completedRecently ? ' status-recent' : ''}`}
      title={completedRecently ? 'Concluída nos últimos 30 minutos' : undefined}
    >
      <Icon name={icons[status]} size={13} />
      {completedRecently ? 'Concluída recentemente' : statusLabels[status]}
    </span>
  );
}
