import { useEffect, useMemo, useState } from 'react';
import type { SessionFilter } from './components/SessionFilters';
import { isRecentlyCompleted } from './session-recent';
import { DashboardHeader } from './components/DashboardHeader';
import { StatCard } from './components/StatCard';
import { SessionFilters } from './components/SessionFilters';
import { SessionTable } from './components/SessionTable';
import { SessionDrawer } from './components/SessionDrawer';
import { ConnectionIndicator } from './components/ConnectionIndicator';
import { EmptyState } from './components/EmptyState';
import { searchAndSort } from './session-presentation';
import type { SessionSort } from './session-presentation';
import { useMonitor } from './use-monitor';
import { useTheme } from './use-theme';
import { useViewMode } from './use-view-mode';
import { ViewModeToggle } from './components/ViewModeToggle';
import { SessionGallery } from './components/SessionGallery';

/** Single-page real-data dashboard; filesystem access and classification stay on the backend. */
export function App() {
  const {
    snapshot,
    connection,
    updatedAt,
    needsLocalAccess,
    connectLocal,
    accessError,
    requestingAccess,
  } = useMonitor();
  const { theme, chooseTheme } = useTheme();
  const { viewMode, chooseViewMode } = useViewMode();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SessionFilter>('all');
  const [sort, setSort] = useState<SessionSort>({
    key: 'status',
    direction: 'asc',
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const sessions = useMemo(
    () =>
      (snapshot?.sessions ?? []).map((session) =>
        connection !== 'connected' &&
        (session.status === 'running' || session.status === 'waiting')
          ? {
              ...session,
              status: 'unknown' as const,
              statusReason: 'monitor-unavailable',
            }
          : session,
      ),
    [snapshot, connection],
  );
  const counts = useMemo(() => {
    if (!snapshot) return null;
    const totals: Record<SessionFilter, number> = {
      all: sessions.length,
      running: 0,
      waiting: 0,
      completed: 0,
      recent: 0,
      error: 0,
      idle: 0,
      unknown: 0,
    };
    for (const session of sessions) {
      totals[session.status]++;
      if (isRecentlyCompleted(session, now)) totals.recent++;
    }
    return totals;
  }, [snapshot, sessions, now]);
  const visible = useMemo(
    () =>
      searchAndSort(
        sessions.filter(
          (session) =>
            filter === 'all' ||
            (filter === 'recent'
              ? isRecentlyCompleted(session, now)
              : session.status === filter),
        ),
        query,
        sort,
      ),
    [sessions, filter, query, sort, now],
  );
  const health = snapshot?.health;
  const unavailable =
    health?.state === 'unavailable' || health?.state === 'stopped';
  const loading =
    !snapshot || (health?.state === 'initializing' && !sessions.length);

  /** Change one sort column, toggling direction on subsequent clicks. */
  function changeSort(key: SessionSort['key']) {
    setSort((current) => ({
      key,
      direction:
        current.key === key
          ? current.direction === 'asc'
            ? 'desc'
            : 'asc'
          : key === 'activity'
            ? 'desc'
            : 'asc',
    }));
  }
  /** Clear only local presentation filters; never modify monitor data. */
  function resetFilters() {
    setQuery('');
    setFilter('all');
  }

  return (
    <div className="dashboard">
      <a href="#sessions-panel" className="skip-link">
        Ir para as sessões
      </a>
      <DashboardHeader
        query={query}
        onSearch={setQuery}
        theme={theme}
        onTheme={chooseTheme}
      />
      <main id="sessions-panel" className="dashboard-main">
        <dl className="summary-grid" aria-label="Resumo das sessões">
          <StatCard
            label="Sessões detectadas"
            value={counts?.all ?? null}
            icon="message"
            tone="purple"
          />
          <StatCard
            label="Em execução"
            value={counts?.running ?? null}
            icon="play"
            tone="green"
          />
          <StatCard
            label="Aguardando"
            value={counts?.waiting ?? null}
            icon="pause"
            tone="amber"
          />
          <StatCard
            label="Concluídas"
            value={counts?.completed ?? null}
            icon="check"
            tone="complete"
          />
          <StatCard
            label="Concluídas recentemente"
            value={counts?.recent ?? null}
            icon="check"
            tone="recent"
            selected={filter === 'recent'}
            onSelect={() => setFilter(filter === 'recent' ? 'all' : 'recent')}
          />
        </dl>
        <div className="monitor-toolbar">
          <ViewModeToggle value={viewMode} onChange={chooseViewMode} />
          <SessionFilters
            selected={filter}
            counts={counts}
            onSelect={setFilter}
          />
          <ConnectionIndicator
            connection={connection}
            health={health}
            updatedAt={updatedAt}
            now={now}
          />
        </div>
        {connection === 'disconnected' && (
          <p className="notice notice-warning" role="alert">
            A conexão foi interrompida. Os dados podem estar desatualizados.
            Tentando reconectar automaticamente.
          </p>
        )}
        {unavailable && (
          <p className="notice notice-error" role="alert">
            O monitor não consegue acessar os registros. Confira o diretório
            configurado e as permissões de leitura.
          </p>
        )}
        {health?.state === 'initializing' && sessions.length > 0 && (
          <p className="notice" role="status">
            Lendo os registros existentes. Os estados serão confirmados ao
            alcançar a atividade mais recente.
          </p>
        )}
        {health?.state === 'degraded' && (
          <p className="notice notice-warning" role="alert">
            Alguns registros não puderam ser interpretados. Os detalhes da
            sessão mostram os diagnósticos disponíveis.
          </p>
        )}
        <section className="sessions-panel" aria-label="Sessões detectadas">
          {needsLocalAccess ? (
            <div className="empty-state">
              <h2>Conecte este computador</h2>
              <p>
                O painel lê as sessões do coletor neste computador. Seus dados
                continuam locais.
              </p>
              <button
                type="button"
                className="text-button"
                disabled={requestingAccess}
                onClick={() => void connectLocal()}
              >
                {requestingAccess
                  ? 'Conectando…'
                  : 'Conectar a este computador'}
              </button>
              {accessError && (
                <p className="drawer-hint" role="alert">
                  {accessError}
                </p>
              )}
              <p>
                Primeiro acesso? Instale o coletor no computador em que usa o
                Codex. Para o celular, siga o guia de acesso móvel.
              </p>
              <a
                className="text-button"
                href="https://github.com/diogocarvalho1311/codex-monitor-community#comece-no-computador"
                target="_blank"
                rel="noreferrer"
              >
                Ver instruções de instalação
              </a>
            </div>
          ) : visible.length ? (
            viewMode === 'gallery' ? (
              <SessionGallery
                sessions={visible}
                now={now}
                selectedId={selectedId}
                onOpen={setSelectedId}
              />
            ) : (
              <SessionTable
                sessions={visible}
                now={now}
                sort={sort}
                onSort={changeSort}
                selectedId={selectedId}
                onOpen={setSelectedId}
              />
            )
          ) : (
            <EmptyState
              kind={
                unavailable
                  ? 'unavailable'
                  : loading
                    ? 'loading'
                    : sessions.length
                      ? 'filtered'
                      : 'empty'
              }
              onReset={resetFilters}
            />
          )}
        </section>
        <footer className="dashboard-footer">
          <span>
            {snapshot
              ? `${visible.length} de ${sessions.length} sessões`
              : 'Aguardando sessões'}
          </span>
          <span>
            Somente leitura <span aria-hidden="true">·</span> Dados no seu
            computador
          </span>
          <span className="developer-credit">
            Desenvolvido por <strong>Diogo Carvalho</strong>
          </span>
        </footer>
      </main>
      <SessionDrawer
        id={selectedId}
        session={sessions.find((session) => session.id === selectedId) ?? null}
        revision={snapshot?.revision ?? 0}
        health={health}
        experiment={snapshot?.eta?.experiment}
        now={now}
        onClose={() => setSelectedId(null)}
      />
    </div>
  );
}
