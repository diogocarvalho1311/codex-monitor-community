import { Icon } from './Icon';
import type { IconName } from './Icon';

/** Real monitor count with an icon and a restrained semantic tint. */
export function StatCard({
  label,
  value,
  icon,
  tone,
  onSelect,
  selected = false,
}: {
  /** Meaning of the displayed count. */
  label: string;
  /** Backend-derived count, or null while no snapshot is available. */
  value: number | null;
  /** Decorative glyph. */
  icon: IconName;
  /** Color family, independent of the session classification logic. */
  tone: 'purple' | 'green' | 'amber' | 'complete' | 'recent';
  /** Optional native action for filtering the corresponding sessions. */
  onSelect?: () => void;
  /** Whether the optional filter is currently active. */
  selected?: boolean;
}) {
  return (
    <div className={`stat-card stat-${tone}`}>
      <dt>
        <span className="stat-icon">
          <Icon name={icon} size={27} />
        </span>
        <span className="stat-label">{label}</span>
        {onSelect && (
          <button
            type="button"
            className="stat-filter"
            aria-label="Filtrar concluídas nos últimos 30 minutos"
            title="Concluídas nos últimos 30 minutos"
            aria-pressed={selected}
            onClick={onSelect}
          />
        )}
      </dt>
      <dd>{value ?? '—'}</dd>
    </div>
  );
}
