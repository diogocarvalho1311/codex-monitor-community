import type { CodexSession } from '@codex-monitor/shared';
import { useEffect, useRef } from 'react';
import {
  elapsedDescription,
  elapsedLabel,
  relativeLabel,
} from '../session-presentation';
import { AgentActivity } from './AgentActivity';
import { EtaDisplay } from './EtaDisplay';
import { Icon } from './Icon';
import { TimeValue } from './TimeValue';
import { InputNotice } from './InputNotice';
import { sessionAttention } from '../session-attention';

import { StatusBadge } from './StatusBadge';
import { isRecentlyCompleted } from '../session-recent';

/** Read-only card; its native project button opens the same drawer as the list. */
function SessionCard({
  session,
  now,
  selected,
  onOpen,
}: {
  session: CodexSession;
  now: number;
  selected: boolean;
  onOpen: (id: string) => void;
}) {
  const project = session.project?.name ?? 'Projeto não identificado';
  return (
    <article
      className="session-card"
      data-status={session.status}
      data-recent={isRecentlyCompleted(session, now) || undefined}
      data-attention={sessionAttention(session)}
      data-selected={selected || undefined}
      onClick={() => onOpen(session.id)}
    >
      <header className="session-card-header">
        <h2>
          <button
            type="button"
            className="project-button"
            aria-label={`Ver detalhes de ${project}, sessão ${session.id}`}
            onClick={(event) => {
              event.stopPropagation();
              onOpen(session.id);
            }}
          >
            <Icon name="folder" size={17} />
            <span className="card-identity">
              <span title={project}>{project}</span>
              {session.title && (
                <span className="chat-title" title={session.title}>
                  {session.title}
                </span>
              )}
            </span>
            <Icon name="chevron" size={14} />
          </button>
        </h2>
        <StatusBadge
          status={session.status}
          recent={isRecentlyCompleted(session, now)}
        />
      </header>
      <InputNotice session={session} />
      <p className="gallery-prompt">
        {session.latestTurn?.prompt ??
          (session.historyComplete
            ? 'Última tarefa indisponível'
            : 'Lendo histórico da sessão…')}
      </p>
      <div className="session-card-metrics">
        <div>
          <span className="card-metric-label">Tempo decorrido</span>
          <span className="time-cell" title={elapsedDescription(session)}>
            <Icon name="clock" size={14} />
            <TimeValue label={elapsedLabel(session, now)} />
          </span>
        </div>
        <div>
          <span className="card-metric-label">Tempo de espera</span>
          <EtaDisplay session={session} />
        </div>
      </div>
      <div
        className="card-report"
        role="region"
        aria-label={`Atividades de ${project}`}
        tabIndex={0}
        onClick={(event) => event.stopPropagation()}
      >
        <AgentActivity session={session} now={now} compact />
      </div>
      <footer className="session-card-footer">
        <span>
          {session.source === 'vscode'
            ? 'VS Code'
            : session.source === 'cli'
              ? 'CLI'
              : session.source === 'subagent'
                ? 'Subagente'
                : 'Origem desconhecida'}
        </span>
        <time dateTime={session.lastActivityAt ?? undefined}>
          Atividade {relativeLabel(session.lastActivityAt, now)}
        </time>
      </footer>
    </article>
  );
}

/** Responsive gallery preserving the exact ordered session array used by the list. */
export function SessionGallery({
  sessions,
  now,
  selectedId,
  onOpen,
}: {
  /** Searched and ordered sessions; no grouping or additional sorting occurs here. */
  sessions: CodexSession[];
  /** Current time for durations and report freshness. */
  now: number;
  /** Session selected in the shared drawer. */
  selectedId: string | null;
  /** Open details without modifying session state. */
  onOpen: (id: string) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    /** Fit the first row to the real space below the toolbar, including browser chrome and wrapping. */
    const measure = () => {
      if (window.innerWidth <= 800 || window.innerHeight < 520) {
        element.style.removeProperty('--card-row-height');
        return;
      }
      const top = element.getBoundingClientRect().top + window.scrollY;
      const height = Math.min(
        560,
        Math.max(280, window.innerHeight - top - 20),
      );
      element.style.setProperty('--card-row-height', `${height}px`);
    };
    const observer = new ResizeObserver(measure);
    for (const selector of [
      '.dashboard-header',
      '.summary-grid',
      '.monitor-toolbar',
    ]) {
      const target = document.querySelector(selector);
      if (target) observer.observe(target);
    }
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  return (
    <div
      ref={grid}
      className="gallery-grid"
      role="region"
      aria-label="Galeria de sessões"
      tabIndex={0}
    >
      {sessions.map((session) => (
        <SessionCard
          key={session.id}
          session={session}
          now={now}
          selected={selectedId === session.id}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}
