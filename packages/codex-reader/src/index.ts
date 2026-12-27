import { constants, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  MonitorHealth,
  MonitorSnapshot,
  SessionDetails,
  TaskObservation,
} from '@codex-monitor/shared';
import { applyRecord, createState, publicSession } from './parser.js';
import type { SessionState } from './parser.js';

export { sanitizeText } from './parser.js';

/** Local configuration only; no HTTP endpoint can change filesystem roots. */
export interface MonitorOptions {
  /** Explicit authorized session directory; otherwise CODEX_HOME/sessions is used. */
  sessionsDir?: string;
  /** Codex state root; defaults to CODEX_HOME, then the user's .codex directory. */
  codexHome?: string;
  /** Known-file polling interval in milliseconds; default 2000. */
  pollIntervalMs?: number;
  /** Full directory reconciliation interval in milliseconds; default 15000. */
  reconcileIntervalMs?: number;
  /** Expire unconfirmed running/waiting evidence to unknown; default 120000 ms. */
  staleAfterMs?: number;
  /** Maximum JSONL record size, default 16 MiB, including image-bearing records. */
  maxLineBytes?: number;
  /** Per-file byte budget per scan; default 8 MiB, with immediate catch-up scans. */
  maxBytesPerPass?: number;
  /** Disable native watching for deterministic tests or unsupported filesystems. */
  watch?: boolean;
}

interface Cursor {
  path: string;
  identity: string;
  offset: number;
  lineStart: number;
  pending: Buffer[];
  pendingBytes: number;
  skipping: boolean;
  mtime: number;
  invalid: number;
  oversized: number;
  readable: boolean;
  state: SessionState;
}

/** Resolve the trusted root once from process configuration, never a request path. */
export function resolveSessionsDirectory(options: MonitorOptions = {}): string {
  const expand = (value: string) =>
    value === '~'
      ? homedir()
      : value.startsWith('~/')
        ? join(homedir(), value.slice(2))
        : value;
  const home =
    options.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), '.codex');
  return resolve(
    expand(
      options.sessionsDir ??
        process.env.CODEX_SESSIONS_DIR ??
        join(expand(home), 'sessions'),
    ),
  );
}

/** Read-only incremental JSONL monitor with serialized scans and bounded memory. */
export class SessionMonitor {
  private readonly directory: string;
  private readonly options: Required<
    Pick<
      MonitorOptions,
      | 'pollIntervalMs'
      | 'reconcileIntervalMs'
      | 'staleAfterMs'
      | 'maxLineBytes'
      | 'maxBytesPerPass'
      | 'watch'
    >
  >;
  private readonly cursors = new Map<string, Cursor>();
  private readonly listeners = new Set<() => void>();
  private readonly taskListeners = new Set<(task: TaskObservation) => void>();
  private watcher: FSWatcher | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private scheduled: ReturnType<typeof setTimeout> | null = null;
  private busy: Promise<void> | null = null;
  private stopped = false;
  private started = false;
  private root: string | null = null;
  private lastDiscovery = 0;
  private revision = 0;
  private signature = '';
  private health: MonitorHealth;

  /** Configure bounds and a single authorized root without reading it yet. */
  constructor(options: MonitorOptions = {}) {
    this.directory = resolveSessionsDirectory(options);
    this.options = {
      pollIntervalMs: options.pollIntervalMs ?? 2000,
      reconcileIntervalMs: options.reconcileIntervalMs ?? 15000,
      staleAfterMs: options.staleAfterMs ?? 120000,
      maxLineBytes: options.maxLineBytes ?? 16 * 1024 * 1024,
      maxBytesPerPass: options.maxBytesPerPass ?? 8 * 1024 * 1024,
      watch: options.watch ?? true,
    };
    for (const [key, value] of Object.entries(this.options)) {
      if (typeof value === 'number' && (!Number.isFinite(value) || value <= 0))
        throw new Error(`Configuração inválida: ${key}`);
    }
    this.health = {
      state: 'initializing',
      issue: null,
      lastScanAt: null,
      files: 0,
      invalidLines: 0,
      oversizedLines: 0,
      bytesRead: 0,
      staleAfterMs: this.options.staleAfterMs,
    };
  }

  /** Discover immediately, then use native hints and periodic reconciliation. */
  async start(): Promise<void> {
    if (this.started || this.stopped) return;
    this.started = true;
    await this.refresh();
    if (this.stopped) return;
    this.interval = setInterval(() => {
      void this.refresh(
        Date.now() - this.lastDiscovery >= this.options.reconcileIntervalMs,
      );
    }, this.options.pollIntervalMs);
    this.interval.unref();
  }

  /** Subscribe to actual state/data changes; no raw records leave the reader. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Subscribe to bounded closed-turn metadata, including historical replay; consumers deduplicate IDs. */
  subscribeTasks(listener: (task: TaskObservation) => void): () => void {
    this.taskListeners.add(listener);
    return () => {
      this.taskListeners.delete(listener);
    };
  }

  /** Return statistical metadata for the same newest file used by the public summary. */
  task(id: string): TaskObservation | null {
    const cursor = [...this.cursors.values()]
      .filter((entry) => entry.state.session.id === id)
      .sort((a, b) =>
        (b.state.session.lastActivityAt ?? '').localeCompare(
          a.state.session.lastActivityAt ?? '',
        ),
      )[0];
    return cursor?.state.tracker.current
      ? structuredClone(cursor.state.tracker.current)
      : null;
  }

  /** Return a detached summary; callers cannot mutate the reducer or cursors. */
  snapshot(): MonitorSnapshot {
    const sessions = [...this.cursors.values()].map((cursor) => {
      const session = publicSession(
        cursor.state,
        Date.now(),
        this.options.staleAfterMs,
      );
      if (
        !cursor.readable ||
        this.health.state === 'unavailable' ||
        this.health.state === 'stopped'
      ) {
        session.status = 'unknown';
        session.statusReason = 'monitor-unavailable';
      }
      return session;
    });
    // Duplicate metadata IDs (for example a copied/forked prefix) cannot create duplicate rows.
    const unique = new Map<string, (typeof sessions)[number]>();
    for (const session of sessions) {
      const previous = unique.get(session.id);
      if (
        !previous ||
        (session.lastActivityAt ?? '') > (previous.lastActivityAt ?? '')
      )
        unique.set(session.id, session);
    }
    return {
      revision: this.revision,
      health: { ...this.health },
      sessions: [...unique.values()].sort(
        (a, b) =>
          (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? '') ||
          a.id.localeCompare(b.id),
      ),
    };
  }

  /** Lookup by parsed ID only; IDs are never converted into filesystem paths. */
  detail(id: string): SessionDetails | null {
    const session = this.snapshot().sessions.find((entry) => entry.id === id);
    if (!session) return null;
    const cursor = [...this.cursors.values()].find(
      (entry) =>
        entry.state.session.id === id &&
        entry.state.session.lastActivityAt === session.lastActivityAt,
    );
    return { ...session, events: structuredClone(cursor?.state.events ?? []) };
  }

  /** Serialize scanning to prevent duplicate reads and duplicate lifecycle events. */
  async refresh(discover = true): Promise<void> {
    if (this.stopped) return;
    if (this.busy) return this.busy;
    this.busy = this.scan(discover)
      .catch(() => {
        this.health.state = 'degraded';
        this.health.issue = 'read-failed';
        this.notify();
      })
      .finally(() => {
        this.busy = null;
      });
    return this.busy;
  }

  /** Release watchers/timers and wait for any outstanding read-only scan. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.interval) clearInterval(this.interval);
    if (this.scheduled) clearTimeout(this.scheduled);
    this.watcher?.close();
    this.watcher = null;
    await this.busy;
    this.closeWatcher();
    this.health.state = 'stopped';
    this.notify();
    this.listeners.clear();
    this.taskListeners.clear();
  }

  /** Coalesce native hints; periodic discovery repairs dropped or unsupported hints. */
  private schedule(delay = 120): void {
    if (this.stopped || this.scheduled) return;
    this.scheduled = setTimeout(() => {
      this.scheduled = null;
      void this.refresh(true);
    }, delay);
    this.scheduled.unref();
  }

  /** Also close after in-flight reads, which may have crossed an async boundary. */
  private closeWatcher(): void {
    this.watcher?.close();
    this.watcher = null;
  }

  /** Never follow directory or file symlinks below the configured canonical root. */
  private async discover(root: string): Promise<Set<string>> {
    const paths = new Set<string>();
    const walk = async (directory: string): Promise<void> => {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (entry.isFile() && entry.name.endsWith('.jsonl'))
          paths.add(path);
      }
    };
    await walk(root);
    return paths;
  }

  /** Reconcile membership, append-only byte offsets and conservative status expiry. */
  private async scan(discover: boolean): Promise<void> {
    let root: string;
    try {
      root = await realpath(this.directory);
      if (!(await lstat(root)).isDirectory())
        throw new Error('Not a directory');
    } catch {
      this.watcher?.close();
      this.watcher = null;
      this.health.state = 'unavailable';
      this.health.issue = 'directory-unavailable';
      this.health.lastScanAt = new Date().toISOString();
      this.notify();
      return;
    }
    if (this.stopped) return;
    if (root !== this.root) {
      this.cursors.clear();
      this.watcher?.close();
      this.watcher = null;
      this.root = root;
      discover = true;
    }
    if (!this.watcher && this.options.watch) {
      try {
        this.watcher = watch(root, { recursive: true }, () => this.schedule());
        this.watcher.unref();
        this.watcher.on('error', () => {
          this.watcher?.close();
          this.watcher = null;
          this.schedule();
        });
      } catch {
        /* Periodic scans remain authoritative on unsupported filesystems. */
      }
    }
    let paths = new Set(this.cursors.keys());
    let readFailed = false;
    if (discover || !this.lastDiscovery) {
      try {
        paths = await this.discover(root);
        for (const path of this.cursors.keys())
          if (!paths.has(path)) this.cursors.delete(path);
        this.lastDiscovery = Date.now();
      } catch {
        readFailed = true;
      }
    }
    // Discover all small metadata prefixes before replaying large historical files.
    // The prefix consumes the same per-file scan budget and never establishes complete history.
    const prefixes = new Map<string, { bytes: number; backlog: boolean }>();
    for (const path of paths) {
      if (this.stopped) break;
      if (this.cursors.has(path)) continue;
      try {
        const pending = await this.read(
          path,
          root,
          Math.min(65536, this.options.maxBytesPerPass),
        );
        prefixes.set(path, {
          bytes: this.cursors.get(path)?.offset ?? 0,
          backlog: pending,
        });
      } catch {
        readFailed = true;
      }
    }
    if (prefixes.size) {
      this.health.files = this.cursors.size;
      this.notify();
    }
    let backlog = false;
    for (const path of paths) {
      if (this.stopped) break;
      try {
        const prefix = prefixes.get(path);
        if (prefix && !prefix.backlog) continue;
        const budget = this.options.maxBytesPerPass - (prefix?.bytes ?? 0);
        backlog =
          (budget > 0
            ? await this.read(path, root, budget)
            : Boolean(prefix?.backlog)) || backlog;
      } catch {
        readFailed = true;
        const cursor = this.cursors.get(path);
        if (cursor) cursor.readable = false;
      }
    }
    const values = [...this.cursors.values()];
    this.health.files = values.length;
    this.health.invalidLines = values.reduce(
      (sum, cursor) => sum + cursor.invalid,
      0,
    );
    this.health.oversizedLines = values.reduce(
      (sum, cursor) => sum + cursor.oversized,
      0,
    );
    const invalid =
      this.health.invalidLines > 0 || this.health.oversizedLines > 0;
    this.health.state =
      readFailed || invalid
        ? 'degraded'
        : backlog
          ? 'initializing'
          : this.watcher
            ? 'watching'
            : 'polling';
    this.health.issue = readFailed
      ? 'read-failed'
      : invalid
        ? 'invalid-records'
        : null;
    this.health.lastScanAt = new Date().toISOString();
    this.notify();
    if (backlog) this.schedule(0);
  }

  /** Read at most the remaining scan budget using O_RDONLY, with containment and inode checks. */
  private async read(
    path: string,
    root: string,
    budget = this.options.maxBytesPerPass,
  ): Promise<boolean> {
    const actual = await realpath(path);
    const rel = relative(root, actual);
    if (
      !rel ||
      rel === '..' ||
      rel.startsWith(`..${sep}`) ||
      isAbsolute(rel) ||
      actual !== path
    )
      throw new Error('Unauthorized path');
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      const current = await lstat(path);
      if (
        !stat.isFile() ||
        stat.ino !== current.ino ||
        stat.dev !== current.dev ||
        current.isSymbolicLink()
      )
        throw new Error('Changed file');
      const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
      let cursor = this.cursors.get(path);
      if (
        !cursor ||
        cursor.identity !== identity ||
        stat.size < cursor.offset ||
        (stat.size === cursor.offset && stat.mtimeMs !== cursor.mtime)
      ) {
        cursor = {
          path,
          identity,
          offset: 0,
          lineStart: 0,
          pending: [],
          pendingBytes: 0,
          skipping: false,
          mtime: 0,
          invalid: 0,
          oversized: 0,
          readable: true,
          state: createState(relative(root, path)),
        };
        this.cursors.set(path, cursor);
      }
      cursor.readable = true;
      const end = Math.min(stat.size, cursor.offset + budget);
      while (cursor.offset < end && !this.stopped) {
        const buffer = Buffer.allocUnsafe(
          Math.min(64 * 1024, end - cursor.offset),
        );
        const { bytesRead } = await handle.read(
          buffer,
          0,
          buffer.length,
          cursor.offset,
        );
        if (!bytesRead) break;
        const chunk = buffer.subarray(0, bytesRead);
        let start = 0;
        for (let index = 0; index < chunk.length; index++) {
          if (chunk[index] !== 10) continue;
          this.fragment(cursor, chunk.subarray(start, index));
          if (!cursor.skipping && cursor.pendingBytes) {
            const line = Buffer.concat(
              cursor.pending,
              cursor.pendingBytes,
            ).toString('utf8');
            try {
              const closedTask = applyRecord(
                cursor.state,
                JSON.parse(line.replace(/^\uFEFF/, '')),
                cursor.lineStart,
              );
              if (closedTask) {
                for (const listener of this.taskListeners) {
                  try {
                    listener(structuredClone(closedTask));
                  } catch {
                    /* Optional observers cannot break monitoring. */
                  }
                }
              }
            } catch {
              cursor.invalid++;
              if (cursor.state.tracker.current)
                cursor.state.tracker.current.reliable = false;
              cursor.state.session.status = 'unknown';
              cursor.state.session.statusReason = 'unreadable-record';
            }
          }
          cursor.pending = [];
          cursor.pendingBytes = 0;
          cursor.skipping = false;
          cursor.lineStart = cursor.offset + index + 1;
          start = index + 1;
        }
        this.fragment(cursor, chunk.subarray(start));
        cursor.offset += bytesRead;
        this.health.bytesRead += bytesRead;
      }
      cursor.mtime = stat.mtimeMs;
      cursor.state.session.historyComplete = cursor.offset >= stat.size;
      return cursor.offset < stat.size;
    } finally {
      await handle.close();
    }
  }

  /** Preserve partial UTF-8 bytes and avoid quadratic concatenation of image records. */
  private fragment(cursor: Cursor, bytes: Buffer): void {
    if (!bytes.length || cursor.skipping) return;
    if (cursor.pendingBytes + bytes.length > this.options.maxLineBytes) {
      cursor.pending = [];
      cursor.pendingBytes = 0;
      cursor.skipping = true;
      cursor.oversized++;
      if (cursor.state.tracker.current)
        cursor.state.tracker.current.reliable = false;
      cursor.state.session.status = 'unknown';
      cursor.state.session.statusReason = 'unreadable-record';
      return;
    }
    cursor.pending.push(bytes);
    cursor.pendingBytes += bytes.length;
  }

  /** Emit only changed data/status; scan timestamps and byte counters alone do not flood SSE. */
  private notify(): void {
    const snapshot = this.snapshot();
    const signature = JSON.stringify({
      sessions: snapshot.sessions,
      state: this.health.state,
      issue: this.health.issue,
      files: this.health.files,
      invalid: this.health.invalidLines,
      oversized: this.health.oversizedLines,
    });
    if (signature === this.signature) return;
    this.signature = signature;
    this.revision++;
    for (const listener of this.listeners) listener();
  }
}
