import { Icon } from './Icon';
import type { Theme } from '../use-theme';

/** Immediate accessible theme selection; persistence is owned by useTheme. */
export function ThemeToggle({
  theme,
  onChange,
}: {
  /** Currently applied theme. */
  theme: Theme;
  /** Apply an explicit user preference. */
  onChange: (theme: Theme) => void;
}) {
  return (
    <div className="theme-toggle" role="group" aria-label="Tema da interface">
      <button
        type="button"
        aria-label="Usar tema claro"
        aria-pressed={theme === 'light'}
        onClick={() => onChange('light')}
      >
        <Icon name="sun" size={19} />
      </button>
      <button
        type="button"
        aria-label="Usar tema escuro"
        aria-pressed={theme === 'dark'}
        onClick={() => onChange('dark')}
      >
        <Icon name="moon" size={19} />
      </button>
    </div>
  );
}

/** Compact single-page heading and project/task search, without navigation chrome. */
export function DashboardHeader({
  query,
  onSearch,
  theme,
  onTheme,
}: {
  /** Current project/task search query. */
  query: string;
  /** Update the local search without changing the backend. */
  onSearch: (value: string) => void;
  /** Applied theme. */
  theme: Theme;
  /** Persist an explicit theme selection. */
  onTheme: (value: Theme) => void;
}) {
  return (
    <header className="dashboard-header">
      <div className="dashboard-heading">
        <h1>
          <span className="heading-brands" aria-hidden="true">
            <img src="/favicon.svg" width="32" height="32" alt="" />
          </span>
          <span>Sessões do Codex no VS Code</span>
        </h1>
        <p>Acompanhe todas as suas conversas do Codex em tempo real.</p>
      </div>
      <div className="header-actions">
        <div className="search-field">
          <Icon name="search" size={18} />
          <input
            type="search"
            aria-label="Buscar projeto ou tarefa"
            placeholder="Buscar projeto ou tarefa..."
            value={query}
            onChange={(event) => onSearch(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="search-clear"
              aria-label="Limpar busca"
              onClick={() => onSearch('')}
            >
              <Icon name="close" size={14} />
            </button>
          )}
        </div>
        <ThemeToggle theme={theme} onChange={onTheme} />
      </div>
    </header>
  );
}
