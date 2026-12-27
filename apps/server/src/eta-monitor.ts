import type { SessionMonitor } from '@codex-monitor/codex-reader';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { realpathSync } from 'node:fs';
import type { MonitorSnapshot, SessionDetails } from '@codex-monitor/shared';
import { EtaEngine, SqliteHistory } from '@codex-monitor/eta-engine';
import { resolveSessionsDirectory } from '@codex-monitor/codex-reader';
import type { MonitorSource } from './api.js';
import type { AgentStatusReader } from './agent-status.js';
import { SessionTitleReader } from './session-titles.js';
import type { LiveStatusReader } from './live-status.js';

/** Reject a configured statistics destination inside Codex's original data or sessions root. */
function historyPath(): string {
  const home = homedir();
  const directory = resolve(
    process.env.CODEX_MONITOR_DATA_DIR ??
      (process.platform === 'darwin'
        ? join(home, 'Library', 'Application Support', 'Codex Monitor')
        : process.platform === 'win32'
          ? join(
              process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'),
              'Codex Monitor',
            )
          : join(home, '.local', 'share', 'codex-monitor')),
  );
  // Resolve existing ancestors so a symlink cannot redirect writes into the original store.
  const canonical = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      const parent = resolve(path, '..');
      return parent === path
        ? path
        : join(canonical(parent), relative(parent, path));
    }
  };
  const actual = canonical(directory);
  const roots = [
    resolve(process.env.CODEX_HOME ?? join(home, '.codex')),
    resolveSessionsDirectory(),
  ];
  for (const root of roots) {
    const rel = relative(canonical(root), actual);
    if (
      !rel ||
      (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
    )
      throw new Error('Statistics must be outside Codex data');
  }
  return join(actual, 'eta.sqlite');
}

/** Optional persistence failure is reflected in ETA health, while the reader stays operational. */
export function createEtaEngine(): EtaEngine {
  if (process.env.CODEX_MONITOR_ETA === '0') return new EtaEngine(null);
  try {
    return new EtaEngine(new SqliteHistory(historyPath()));
  } catch {
    return new EtaEngine(null, true);
  }
}

/** Compose reader + optional ETA; one cached snapshot serves all HTTP/SSE consumers. */
export class EtaMonitor implements MonitorSource {
  private value: MonitorSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: (() => void)[];
  private readonly timer: ReturnType<typeof setInterval>;
  private revision = 0;
  private signature = '';
  private stopped = false;

  /** Subscribe before reader.start() so historical turns are imported during the same read pass. */
  constructor(
    private readonly reader: SessionMonitor,
    private readonly engine: EtaEngine,
    private readonly activities?: AgentStatusReader,
    private readonly titles = new SessionTitleReader(),
    private readonly live?: LiveStatusReader,
  ) {
    this.value = reader.snapshot();
    this.unsubscribe = [
      reader.subscribeTasks((task) => engine.ingest(task)),
      reader.subscribe(() => this.refresh()),
      ...(live ? [live.subscribe(() => this.refresh())] : []),
    ];
    this.timer = setInterval(() => this.refresh(), 5000);
    this.timer.unref();
    this.refresh();
  }

  /** Cached detached snapshot; getters do not perform IO or recalculate history. */
  snapshot(): MonitorSnapshot {
    return structuredClone(this.value);
  }

  /** Merge current ETA into independently retrieved sanitized lifecycle details. */
  detail(id: string): SessionDetails | null {
    const detail = this.reader.detail(id);
    if (!detail) return null;
    const current = this.value.sessions.find((session) => session.id === id);
    return current
      ? {
          ...detail,
          status: current.status,
          statusReason: current.statusReason,
          latestTurn: current.latestTurn,
          ...(current.eta ? { eta: current.eta } : {}),
          ...(current.activity ? { activity: current.activity } : {}),
          ...(current.title ? { title: current.title } : {}),
        }
      : detail;
  }

  /** Existing SSE contract; reader and ETA changes both notify subscribers. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Merge optional live confirmations for stale turns; ETA still requires matching file-derived boundaries. */
  refresh(now = Date.now()): void {
    if (this.stopped) return;
    const snapshot = this.reader.snapshot();
    this.titles.refresh();
    this.live?.track(snapshot.sessions);
    const sessions = snapshot.sessions.map((original) => {
      const session = this.live?.read(original) ?? original;
      const activity = this.activities?.read(session, now);
      const title = this.titles.read(session.id);
      return {
        ...session,
        ...(activity ? { activity } : {}),
        ...(title ? { title } : {}),
        eta: this.engine.predict(session, this.reader.task(session.id), now),
      };
    });
    const eta = this.engine.status();
    // Non-numeric abstentions need no periodic publication solely for their timestamp.
    const signature = JSON.stringify({
      readerRevision: snapshot.revision,
      sessions: sessions.map((session) => ({
        ...session,
        eta: {
          ...session.eta,
          estimatedAt:
            session.eta.state === 'available' ? session.eta.estimatedAt : null,
        },
      })),
      eta,
    });
    if (signature === this.signature) return;
    this.signature = signature;
    this.value = { ...snapshot, revision: ++this.revision, sessions, eta };
    for (const listener of this.listeners) listener();
  }

  /** Release only this composition's observers, timer and statistics database. */
  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    this.listeners.clear();
    this.engine.close();
    this.live?.stop();
  }
}
