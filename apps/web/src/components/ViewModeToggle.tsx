import type { ViewMode } from '../use-view-mode';
import { Icon } from './Icon';

/** Keyboard-accessible view choices with an explicit selected state. */
export function ViewModeToggle({
  value,
  onChange,
}: {
  /** Current layout, gallery by default. */
  value: ViewMode;
  /** Change the local presentation only. */
  onChange: (mode: ViewMode) => void;
}) {
  return (
    <div
      className="view-mode-toggle"
      role="group"
      aria-label="Modo de visualização"
    >
      <button
        type="button"
        aria-label="Modo galeria"
        aria-pressed={value === 'gallery'}
        onClick={() => onChange('gallery')}
      >
        <Icon name="gallery" size={16} />
        Galeria
      </button>
      <button
        type="button"
        aria-label="Modo lista"
        aria-pressed={value === 'list'}
        onClick={() => onChange('list')}
      >
        <Icon name="list" size={16} />
        Lista
      </button>
    </div>
  );
}
