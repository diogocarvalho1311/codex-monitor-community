import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CodexSession } from '@codex-monitor/shared';

const maxFrameBytes = 16 * 1024 * 1024;
const maxSessions = 32;
const snapshotIntervalMs = 5000;
const freshnessMs = 15000;

/** Treat IPC data as untrusted objects; never apply received patches or execute requests. */
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

interface Confirmation {
  turnId: string;
  startedAt: string | null;
  status: 'running' | 'waiting';
  observedAt: number;
  owner: string;
  revision: number;
}

/** Match a recorded turn, or require an explicit live turn and start while file history is still loading. */
function confirmation(
  value: unknown,
  expectedTurn: string | null,
  now: number,
): Pick<Confirmation, 'turnId' | 'startedAt' | 'status'> | null {
  const state = object(value);
  const runtime = object(state.threadRuntimeStatus);
  if (runtime.type !== 'active' || !Array.isArray(runtime.activeFlags))
    return null;
  if (
    runtime.activeFlags.some(
      (flag) => flag !== 'waitingOnApproval' && flag !== 'waitingOnUserInput',
    )
  )
    return null;
  const history = object(object(state.turnHistory).history);
  const entities = object(history.entitiesByKey);
  const turns = Array.isArray(state.turns) ? state.turns.slice(-2048) : [];
  // Canonical history keeps the active tail in entitiesByKey rather than legacy turns.
  turns.push(
    ...Object.keys(entities)
      .slice(-2048)
      .map((key) => entities[key]),
  );
  const active = turns
    .map(object)
    .filter((turn) => turn.status === 'inProgress');
  const activeIds = new Set(active.map((turn) => turn.turnId));
  const turnId = active[0]?.turnId;
  if (
    activeIds.size !== 1 ||
    typeof turnId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(turnId) ||
    (expectedTurn !== null && turnId !== expectedTurn)
  )
    return null;
  const started = active[0]?.turnStartedAtMs;
  const startedAt =
    typeof started === 'number' &&
    Number.isSafeInteger(started) &&
    started > 0 &&
    started <= now + 60000
      ? new Date(started).toISOString()
      : null;
  if (expectedTurn === null && !startedAt) return null;
  return {
    turnId,
    startedAt,
    status: runtime.activeFlags.some(
      (flag) => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput',
    )
      ? 'waiting'
      : 'running',
  };
}

/** Optional observer of an existing VS Code IPC router; never starts Codex or sends execution RPCs. */
export class LiveStatusReader {
  private readonly path: string | null;
  private socket: Socket | null = null;
  private connecting = false;
  private stopped = false;
  private clientId: string | null = null;
  private initializeId: string | null = null;
  private attemptedAt = -Infinity;
  private readonly candidates = new Map<string, string | null>();
  private readonly requestedAt = new Map<string, number>();
  private readonly confirmations = new Map<string, Confirmation>();
  private readonly listeners = new Set<() => void>();
  private header = Buffer.alloc(4);
  private headerBytes = 0;
  private remaining = 0;
  private oversized = false;
  private chunks: Buffer[] = [];
  private chunkBytes = 0;

  /** Fixed local endpoint by default; tests can inject an owned synthetic socket and clock. */
  constructor(
    options: {
      /** Null explicitly disables observation; never supplied through HTTP. */
      socketPath?: string | null;
      /** Epoch clock for receipt freshness; defaults to Date.now. */
      now?: () => number;
    } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.path =
      options.socketPath !== undefined
        ? options.socketPath
        : process.env.CODEX_MONITOR_LIVE_STATUS === '0'
          ? null
          : process.platform === 'win32'
            ? '\\\\.\\pipe\\codex-ipc'
            : join(
                process.env.CODEX_HOME ?? join(homedir(), '.codex'),
                'ipc',
                'ipc.sock',
              );
  }

  private readonly now: () => number;

  /** Observe known VS Code session IDs during initial replay or when execution evidence becomes stale. */
  track(sessions: CodexSession[]): void {
    if (this.stopped || !this.path) return;
    const next = new Map(
      sessions
        .filter(
          (session) =>
            session.source === 'vscode' &&
            ((!session.historyComplete &&
              session.status === 'unknown' &&
              session.statusReason === 'reading-history') ||
              (session.status === 'unknown' &&
                ['stale-execution-evidence', 'unreadable-record'].includes(
                  session.statusReason,
                ) &&
                session.latestTurn?.startedAt &&
                !session.latestTurn.endedAt)),
        )
        .slice(0, maxSessions)
        .map(
          (session) =>
            [
              session.id,
              session.historyComplete ? session.latestTurn!.id : null,
            ] as const,
        ),
    );
    for (const [id, turn] of this.candidates) {
      if (next.get(id) === turn) continue;
      this.follow(id, false);
      this.confirmations.delete(id);
      this.requestedAt.delete(id);
    }
    this.candidates.clear();
    for (const [id, turn] of next) this.candidates.set(id, turn);
    if (!next.size) {
      this.socket?.destroy();
      return;
    }
    if (
      !this.socket &&
      !this.connecting &&
      this.now() - this.attemptedAt >= snapshotIntervalMs
    )
      void this.open();
    if (this.clientId)
      for (const id of next.keys())
        if (
          this.now() - (this.requestedAt.get(id) ?? -Infinity) >=
          snapshotIntervalMs
        )
          this.follow(id, true);
  }

  /** Apply fresh positive evidence; live-only boundaries never mark file history complete or enable ETA. */
  read(session: CodexSession): CodexSession {
    const live = this.confirmations.get(session.id);
    if (
      !live ||
      !this.socket ||
      this.socket.destroyed ||
      this.now() < live.observedAt ||
      this.now() - live.observedAt > freshnessMs
    )
      return session;
    if (
      !session.historyComplete &&
      session.status === 'unknown' &&
      session.statusReason === 'reading-history' &&
      this.candidates.get(session.id) === null &&
      live.startedAt
    )
      return {
        ...session,
        status: live.status,
        statusReason:
          live.status === 'waiting'
            ? 'live-user-action-request'
            : 'live-execution-confirmed',
        latestTurn: {
          id: live.turnId,
          prompt: null,
          requestedAt: null,
          startedAt: live.startedAt,
          endedAt: null,
        },
      };
    if (
      !live ||
      !session.latestTurn ||
      !session.historyComplete ||
      session.latestTurn.endedAt !== null ||
      session.status !== 'unknown' ||
      !['stale-execution-evidence', 'unreadable-record'].includes(
        session.statusReason,
      ) ||
      !this.socket ||
      this.socket.destroyed ||
      this.candidates.get(session.id) !== session.latestTurn?.id ||
      live.turnId !== session.latestTurn.id ||
      this.now() < live.observedAt ||
      this.now() - live.observedAt > freshnessMs
    )
      return session;
    return {
      ...session,
      status: live.status,
      statusReason:
        live.status === 'waiting'
          ? 'live-user-action-request'
          : 'live-execution-confirmed',
    };
  }

  /** Subscribe to confirmation changes; callers receive no transcripts or raw IPC messages. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Close only this observer; never stop the router, Codex, a turn or another client. */
  stop(): void {
    this.stopped = true;
    this.socket?.destroy();
    this.confirmations.clear();
    this.listeners.clear();
  }

  /** Verify an existing user-owned Unix endpoint; Windows relies on the named pipe's OS access checks. */
  private async open(): Promise<void> {
    this.connecting = true;
    this.attemptedAt = this.now();
    try {
      if (process.platform !== 'win32') {
        const [socket, parent] = await Promise.all([
          lstat(this.path!),
          lstat(dirname(this.path!)),
        ]);
        const uid = process.getuid?.();
        if (
          uid === undefined ||
          !socket.isSocket() ||
          socket.uid !== uid ||
          (socket.mode & 0o077) !== 0 ||
          !parent.isDirectory() ||
          parent.uid !== uid ||
          (parent.mode & 0o022) !== 0
        )
          return;
      }
      if (this.stopped || !this.candidates.size) return;
      const socket = connect(this.path!);
      this.socket = socket;
      socket.unref();
      socket.setTimeout(10000, () => socket.destroy());
      socket.on('connect', () => {
        this.initializeId = randomUUID();
        this.write({
          type: 'request',
          method: 'initialize',
          version: 0,
          requestId: this.initializeId,
          sourceClientId: 'initializing-client',
          params: { clientType: 'codex-monitor' },
        });
      });
      socket.on('data', (chunk: Buffer) => this.receive(chunk));
      socket.on('error', () => socket.destroy());
      socket.on('close', () => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.clientId = null;
        this.initializeId = null;
        this.headerBytes = 0;
        this.remaining = 0;
        this.chunks = [];
        this.chunkBytes = 0;
        this.requestedAt.clear();
        this.confirmations.clear();
        this.notify();
      });
    } catch {
      // Missing or incompatible IPC leaves the independent file reader operational.
    } finally {
      this.connecting = false;
    }
  }

  /** Length-prefixed framing with bounded memory; skip large frames without retaining their content. */
  private receive(chunk: Buffer): void {
    let offset = 0;
    while (offset < chunk.length) {
      if (!this.remaining) {
        const length = Math.min(4 - this.headerBytes, chunk.length - offset);
        chunk.copy(this.header, this.headerBytes, offset, offset + length);
        this.headerBytes += length;
        offset += length;
        if (this.headerBytes < 4) return;
        this.remaining = this.header.readUInt32LE();
        this.headerBytes = 0;
        if (!this.remaining) {
          this.socket?.destroy();
          return;
        }
        this.oversized = this.remaining > maxFrameBytes;
        if (this.oversized) {
          this.confirmations.clear();
          this.notify();
        }
      }
      const length = Math.min(this.remaining, chunk.length - offset);
      if (!this.oversized) {
        this.chunks.push(Buffer.from(chunk.subarray(offset, offset + length)));
        this.chunkBytes += length;
      }
      this.remaining -= length;
      offset += length;
      if (!this.remaining && !this.oversized) {
        try {
          this.message(
            JSON.parse(
              Buffer.concat(this.chunks, this.chunkBytes).toString('utf8'),
            ),
          );
        } catch {
          this.confirmations.clear();
          this.notify();
        }
        this.chunks = [];
        this.chunkBytes = 0;
      }
    }
  }

  /** Accept versioned snapshots and invalidate on status-changing patches; never apply arbitrary patches. */
  private message(raw: unknown): void {
    const message = object(raw);
    // Decline all routing discovery so observing never delays or handles another client's RPC.
    if (
      message.type === 'client-discovery-request' &&
      typeof message.requestId === 'string'
    ) {
      this.write({
        type: 'client-discovery-response',
        requestId: message.requestId,
        response: { canHandle: false },
      });
      return;
    }
    if (
      message.type === 'response' &&
      message.method === 'initialize' &&
      message.requestId === this.initializeId &&
      message.resultType === 'success'
    ) {
      const id = object(message.result).clientId;
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return;
      this.clientId = id;
      for (const id of this.candidates.keys()) this.follow(id, true);
      return;
    }
    if (message.type !== 'broadcast') return;
    const params = object(message.params);
    if (
      message.method === 'client-status-changed' &&
      message.version === 0 &&
      params.status === 'disconnected'
    ) {
      for (const [id, live] of this.confirmations)
        if (live.owner === params.clientId) this.confirmations.delete(id);
      this.notify();
      return;
    }
    const id = params.conversationId;
    if (
      message.method !== 'thread-stream-state-changed' ||
      message.version !== 11 ||
      params.hostId !== 'local' ||
      typeof id !== 'string' ||
      !this.candidates.has(id) ||
      (message.targetClientIds &&
        (!Array.isArray(message.targetClientIds) ||
          !message.targetClientIds.includes(this.clientId)))
    )
      return;
    const change = object(params.change);
    const owner = message.sourceClientId;
    const revision = change.revision;
    if (
      typeof owner !== 'string' ||
      !Number.isSafeInteger(revision) ||
      (revision as number) < 0
    )
      return;
    if (change.type === 'snapshot') {
      const state = object(change.conversationState);
      const live =
        state.id === id
          ? confirmation(state, this.candidates.get(id) ?? null, this.now())
          : null;
      this.confirmations.delete(id);
      if (live)
        this.confirmations.set(id, {
          ...live,
          owner,
          revision: revision as number,
          observedAt: this.now(),
        });
      this.notify();
    } else if (change.type === 'patches') {
      const live = this.confirmations.get(id);
      if (!live) return;
      if (
        live.owner !== owner ||
        change.baseRevision !== live.revision ||
        !Array.isArray(change.patches) ||
        change.patches.some((patch: unknown) => {
          const path = object(patch).path;
          if (!Array.isArray(path)) return true;
          const field = path.at(-1);
          const turnField =
            typeof field === 'string' &&
            ['status', 'turnId', 'turnStartedAtMs'].includes(field);
          return (
            !path.length ||
            path[0] === 'threadRuntimeStatus' ||
            // A tool finishing is not a turn finishing: only invalidate turn-level fields.
            (turnField &&
              ((path[0] === 'turns' && path.length === 3) ||
                (path[0] === 'turnHistory' && path.length === 5))) ||
            (path[0] === 'turnHistory' && path.length < 5) ||
            (path[0] === 'turns' && path.length < 3)
          );
        })
      ) {
        this.confirmations.delete(id);
        this.notify();
      } else live.revision = revision as number;
    }
  }

  /** Subscribe/unsubscribe only to known stale IDs; these broadcasts never start or resume a turn. */
  private follow(id: string, following: boolean): void {
    if (!this.clientId || !this.socket?.writable) return;
    this.requestedAt.set(id, this.now());
    this.write({
      type: 'broadcast',
      method: 'thread-stream-following-changed',
      version: 1,
      sourceClientId: this.clientId,
      params: { hostId: 'local', conversationId: id, following },
    });
  }

  /** Serialize this observer's fixed local protocol; no public method accepts an RPC or command. */
  private write(value: object): void {
    if (!this.socket?.writable) return;
    const body = Buffer.from(JSON.stringify(value));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    this.socket.write(Buffer.concat([header, body]));
  }

  /** Wake the composition without disclosing frame contents. */
  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
