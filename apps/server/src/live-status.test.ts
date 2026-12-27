import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type {
  CodexSession,
  MonitorSnapshot,
  SessionDetails,
} from '@codex-monitor/shared';
import { LiveStatusReader } from './live-status.js';
import { SessionMonitor } from '@codex-monitor/codex-reader';
import { EtaEngine } from '@codex-monitor/eta-engine';
import { EtaMonitor } from './eta-monitor.js';
import { SessionTitleReader } from './session-titles.js';
import { createApp } from './app.js';
import type { AddressInfo } from 'node:net';

const clientId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const initialNow = Date.parse('2026-08-01T12:00:00Z');
const stale: CodexSession = {
  id: 'synthetic-live-session',
  source: 'vscode',
  project: null,
  createdAt: null,
  lastActivityAt: new Date(initialNow - 600000).toISOString(),
  historyComplete: true,
  status: 'unknown',
  statusReason: 'stale-execution-evidence',
  latestTurn: {
    id: 'synthetic-turn',
    prompt: null,
    requestedAt: null,
    startedAt: new Date(initialNow - 1200000).toISOString(),
    endedAt: null,
  },
};

/** Small synthetic local frames; no real extension, sessions or conversation contents are read. */
function frame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

/** Bound asynchronous fixture readiness so a protocol regression fails instead of hanging CI. */
async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200; tries++) {
    if (check()) return;
    await sleep(10);
  }
  assert.fail('Synthetic IPC readiness timeout');
}

/** A fake already-running router with a controllable clock and only observation-message capture. */
async function fixture(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'cm-ipc-'));
  const endpoint =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\cm-test-${randomUUID()}`
      : join(directory, 'ipc.sock');
  const sockets = new Set<Socket>();
  const requests: Record<string, unknown>[] = [];
  let connection: Socket | null = null;
  let now = initialNow;
  const server = createServer((socket) => {
    connection = socket;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (
        pending.length >= 4 &&
        pending.length >= pending.readUInt32LE() + 4
      ) {
        const length = pending.readUInt32LE();
        const message = JSON.parse(pending.subarray(4, length + 4).toString());
        pending = pending.subarray(length + 4);
        requests.push(message);
        if (message.method === 'initialize')
          socket.write(
            frame({
              type: 'response',
              method: 'initialize',
              requestId: message.requestId,
              resultType: 'success',
              result: { clientId },
            }),
          );
      }
    });
  });
  server.listen(endpoint);
  await once(server, 'listening');
  if (process.platform !== 'win32') await chmod(endpoint, 0o600);
  const reader = new LiveStatusReader({ socketPath: endpoint, now: () => now });
  context.after(async () => {
    reader.stop();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  reader.track([stale]);
  await until(() =>
    requests.some(
      (request) => request.method === 'thread-stream-following-changed',
    ),
  );
  /** Only bounded synthetic snapshots with an active turn identity, plus a sentinel that must be discarded. */
  const snapshot = (
    status = 'active',
    turnId = 'synthetic-turn',
    flags: string[] = [],
  ) => ({
    type: 'broadcast',
    method: 'thread-stream-state-changed',
    version: 11,
    sourceClientId: ownerId,
    targetClientIds: [clientId],
    params: {
      hostId: 'local',
      conversationId: stale.id,
      change: {
        type: 'snapshot',
        revision: 1,
        conversationState: {
          id: stale.id,
          threadRuntimeStatus: { type: status, activeFlags: flags },
          turnHistory: {
            kind: 'canonical',
            history: {
              entitiesByKey: {
                tail: {
                  turnId,
                  turnStartedAtMs: initialNow - 1200000,
                  status: 'inProgress',
                  items: [
                    { text: 'Synthetic private sentinel never retained' },
                  ],
                },
              },
            },
          },
        },
      },
    },
  });
  return {
    directory,
    reader,
    requests,
    snapshot,
    send: (value: unknown) => connection!.write(frame(value)),
    raw: (data: Buffer) => connection!.write(data),
    advance: (ms: number) => {
      now += ms;
    },
    disconnect: () => connection!.destroy(),
  };
}

test('live confirmation restores a silent matching turn, preserves original timestamps, expires and disconnects conservatively', async (context) => {
  const f = await fixture(context);
  const bytes = frame(f.snapshot());
  // The real transport can split the length prefix, UTF-8 and JSON across arbitrary chunks.
  f.raw(bytes.subarray(0, 2));
  f.raw(bytes.subarray(2, 13));
  f.raw(bytes.subarray(13));
  await until(() => f.reader.read(stale).status === 'running');
  const confirmed = f.reader.read(stale);
  assert.equal(confirmed.statusReason, 'live-execution-confirmed');
  assert.deepEqual(confirmed.latestTurn, stale.latestTurn);
  assert.equal(confirmed.lastActivityAt, stale.lastActivityAt);
  assert.equal(stale.status, 'unknown');
  assert(!JSON.stringify(confirmed).includes('sentinel'));
  f.advance(15001);
  assert.equal(f.reader.read(stale).status, 'unknown');
  f.send(f.snapshot());
  await until(() => f.reader.read(stale).status === 'running');
  f.send({
    type: 'client-discovery-request',
    requestId: 'synthetic-routing',
    request: { method: 'turn/start' },
  });
  await until(() =>
    f.requests.some((r) => r.type === 'client-discovery-response'),
  );
  assert.deepEqual(
    f.requests.find((r) => r.type === 'client-discovery-response')?.response,
    { canHandle: false },
  );
  f.send(f.snapshot('active', 'synthetic-turn', ['waitingOnUserInput']));
  await until(() => f.reader.read(stale).status === 'waiting');
  f.disconnect();
  await until(() => f.reader.read(stale).status === 'unknown');
  assert(
    f.requests.every(
      (r) =>
        r.method === 'initialize' ||
        r.method === 'thread-stream-following-changed' ||
        r.type === 'client-discovery-response',
    ),
  );
});

test('wrong turn, remote host, unknown protocol, terminal states and owner loss cannot fabricate live execution', async (context) => {
  const f = await fixture(context);
  for (const invalid of [
    f.snapshot('active', 'another-turn'),
    f.snapshot('idle'),
    f.snapshot('active', 'synthetic-turn', ['unknownFutureFlag']),
    { ...f.snapshot(), version: 999 },
    { ...f.snapshot(), params: { ...f.snapshot().params, hostId: 'remote' } },
    { ...f.snapshot(), targetClientIds: ['another-client'] },
  ]) {
    f.send(invalid);
    await sleep(20);
    assert.equal(f.reader.read(stale).status, 'unknown');
  }
  f.send(f.snapshot());
  await until(() => f.reader.read(stale).status === 'running');
  f.send({
    type: 'broadcast',
    method: 'client-status-changed',
    version: 0,
    params: { clientId: ownerId, status: 'disconnected' },
  });
  await until(() => f.reader.read(stale).status === 'unknown');
  f.send(f.snapshot());
  await until(() => f.reader.read(stale).status === 'running');
  const completed: CodexSession = {
    ...stale,
    status: 'completed',
    statusReason: 'explicit-completion',
    latestTurn: {
      ...stale.latestTurn!,
      endedAt: new Date(initialNow).toISOString(),
    },
  };
  assert.equal(f.reader.read(completed).status, 'completed');
  f.reader.track([completed]);
  assert.equal(f.reader.read(completed).status, 'completed');
  const incomplete = { ...stale, historyComplete: false };
  f.reader.track([incomplete]);
  assert.equal(f.reader.read(incomplete).status, 'unknown');
});

test('content patches do not refresh liveness, status changes and revision gaps invalidate it; oversized frames recover without retention', async (context) => {
  const f = await fixture(context);
  f.send(f.snapshot());
  await until(() => f.reader.read(stale).status === 'running');
  const patch = (baseRevision: number, revision: number, path: string[]) => ({
    ...f.snapshot(),
    params: {
      ...f.snapshot().params,
      change: {
        type: 'patches',
        baseRevision,
        revision,
        patches: [
          { op: 'replace', path, value: 'Synthetic content discarded' },
        ],
      },
    },
  });
  f.send(patch(1, 2, ['title']));
  await sleep(20);
  assert.equal(f.reader.read(stale).status, 'running');
  f.send(
    patch(2, 3, [
      'turnHistory',
      'history',
      'entitiesByKey',
      'tail',
      'items',
      'synthetic-command',
      'status',
    ]),
  );
  await sleep(20);
  assert.equal(f.reader.read(stale).status, 'running');
  f.send(patch(3, 4, ['threadRuntimeStatus', 'type']));
  await until(() => f.reader.read(stale).status === 'unknown');
  f.send(f.snapshot());
  await until(() => f.reader.read(stale).status === 'running');
  f.send(patch(99, 100, ['title']));
  await until(() => f.reader.read(stale).status === 'unknown');
  const oversized = Buffer.alloc(16 * 1024 * 1024 + 1, 32);
  const header = Buffer.alloc(4);
  header.writeUInt32LE(oversized.length);
  f.raw(header);
  f.raw(oversized);
  f.send(f.snapshot());
  await until(() => f.reader.read(stale).status === 'running');
  f.raw(frame({ unrelated: true }));
  f.advance(15001);
  assert.equal(f.reader.read(stale).status, 'unknown');
});

test('disabled or unsafe socket configurations leave the file-based classifier untouched', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'cm-ipc-unsafe-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'not-a-socket');
  await writeFile(path, 'Synthetic non-socket');
  for (const socketPath of [
    null,
    process.platform === 'win32'
      ? '\\\\.\\pipe\\cm-missing-' + randomUUID()
      : path,
  ]) {
    const reader = new LiveStatusReader({ socketPath });
    reader.track([stale]);
    await sleep(20);
    assert.strictEqual(reader.read(stale), stale);
    reader.stop();
  }
});

test('silent file turn → live confirmation → HTTP and SSE counts agree with details, and owner disconnect restores unknown', async (context) => {
  const f = await fixture(context);
  const path = join(f.directory, 'synthetic-session.jsonl');
  const record = (type: string, payload: object, timestamp: string) =>
    JSON.stringify({ type, payload, timestamp }) + '\n';
  const originals =
    record(
      'session_meta',
      { id: stale.id, source: 'vscode' },
      stale.latestTurn!.startedAt!,
    ) +
    record(
      'event_msg',
      { type: 'task_started', turn_id: stale.latestTurn!.id },
      stale.latestTurn!.startedAt!,
    );
  await writeFile(path, originals);
  const files = new SessionMonitor({ sessionsDir: f.directory, watch: false });
  await files.start();
  const monitor = new EtaMonitor(
    files,
    new EtaEngine(null),
    undefined,
    new SessionTitleReader(join(f.directory, 'synthetic-index.jsonl')),
    f.reader,
  );
  const server = createApp(monitor);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const abort = new AbortController();
  context.after(async () => {
    abort.abort();
    server.closeAllConnections();
    server.close();
    monitor.stop();
    await files.stop();
  });
  assert.equal(monitor.snapshot().sessions[0]!.status, 'unknown');
  f.send(f.snapshot());
  await until(() => monitor.snapshot().sessions[0]!.status === 'running');
  const snapshot = (await (
    await fetch(base + '/api/sessions')
  ).json()) as MonitorSnapshot;
  assert.equal(
    snapshot.sessions.filter(
      (session: CodexSession) => session.status === 'running',
    ).length,
    1,
  );
  const detail = (await (
    await fetch(base + '/api/sessions/' + stale.id)
  ).json()) as SessionDetails;
  assert.equal(detail.status, 'running');
  assert.equal(detail.statusReason, 'live-execution-confirmed');
  assert.equal(detail.latestTurn!.startedAt, stale.latestTurn!.startedAt);
  const events = await fetch(base + '/api/events', { signal: abort.signal });
  const stream = events.body!.getReader();
  const first = await stream.read();
  assert(
    new TextDecoder()
      .decode(first.value)
      .includes('"statusReason":"live-execution-confirmed"'),
  );
  f.disconnect();
  await until(() => monitor.snapshot().sessions[0]!.status === 'unknown');
  const afterDisconnect = (await (
    await fetch(base + '/api/sessions/' + stale.id)
  ).json()) as SessionDetails;
  assert.equal(afterDisconnect.status, 'unknown');
});

test('initial history can show an explicitly active native turn without enabling ETA or retaining an old prompt', async (context) => {
  const f = await fixture(context);
  const loading: CodexSession = {
    ...stale,
    historyComplete: false,
    statusReason: 'reading-history',
    latestTurn: null,
  };
  f.reader.track([loading]);
  const future = f.snapshot();
  future.params.change.conversationState.turnHistory.history.entitiesByKey.tail.turnStartedAtMs =
    initialNow + 60001;
  f.send(future);
  await sleep(30);
  assert.equal(f.reader.read(loading).status, 'unknown');
  f.send(f.snapshot());
  await until(() => f.reader.read(loading).status === 'running');
  const live = f.reader.read(loading);
  assert.equal(live.historyComplete, false);
  assert.equal(live.latestTurn!.id, 'synthetic-turn');
  assert.equal(live.latestTurn!.startedAt, stale.latestTurn!.startedAt);
  assert.equal(live.latestTurn!.prompt, null);
  const estimator = new EtaEngine(null);
  const eta = estimator.predict(live, null);
  assert.equal(eta.state, 'estimating');
  assert.equal(eta.reason, 'reading-history');
  assert.equal(eta.medianRemainingSeconds, null);
  estimator.close();
  f.disconnect();
  await until(() => f.reader.read(loading).status === 'unknown');
});
