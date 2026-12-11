import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, writeFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SessionMonitor } from '@codex-monitor/codex-reader';
import { createApp } from './app.js';

test('health API honors routing, methods and a minimal public contract', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-monitor-api-'));
  const monitor = new SessionMonitor({ sessionsDir: directory, watch: false });
  await monitor.start();
  const server = createApp(monitor);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    server.closeAllConnections();
    server.close();
    await monitor.stop();
    await rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: 'ok',
    service: 'codex-monitor',
    monitor: monitor.snapshot().health,
  });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`${base}/api/unknown`)).status, 404);
  assert.equal(
    (await fetch(`${base}/api/health`, { method: 'POST' })).status,
    405,
  );
  const head = await fetch(`${base}/api/health`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await fetch(`${base}/api/sessions`)).status, 200);
  assert.equal((await fetch(`${base}/api/sessions/missing`)).status, 404);
  assert.equal((await fetch(`${base}/api/sessions/..%2Fprivate`)).status, 400);
  assert.equal((await fetch(`${base}/api/sessions/%ZZ`)).status, 400);
  assert.equal(
    (
      await fetch(`${base}/api/sessions`, {
        headers: { origin: 'https://example.invalid' },
      })
    ).status,
    403,
  );
  const foreignHostStatus = await new Promise<number | undefined>(
    (resolve, reject) => {
      const outgoing = request(
        `${base}/api/sessions`,
        { headers: { Host: 'example.invalid' } },
        (incoming) => {
          incoming.resume();
          resolve(incoming.statusCode);
        },
      );
      outgoing.once('error', reject);
      outgoing.end();
    },
  );
  assert.equal(foreignHostStatus, 403);
});

test(
  'real reader integration: SSE sends new sessions, incremental completion and details',
  { timeout: 10000 },
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'codex-monitor-stream-'));
    const monitor = new SessionMonitor({
      sessionsDir: directory,
      watch: false,
      pollIntervalMs: 25,
      reconcileIntervalMs: 25,
    });
    await monitor.start();
    const server = createApp(monitor);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const abort = new AbortController();
    context.after(async () => {
      abort.abort();
      server.closeAllConnections();
      server.close();
      await monitor.stop();
      await rm(directory, { recursive: true, force: true });
    });
    const response = await fetch(`${base}/api/events`, {
      signal: abort.signal,
    });
    assert.match(
      response.headers.get('content-type') ?? '',
      /text\/event-stream/,
    );
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    /** Decode complete SSE frames even when HTTP chunks split JSON or delimiters. */
    async function frame(): Promise<string> {
      while (!pending.includes('\n\n')) {
        const result = await reader.read();
        assert.equal(result.done, false);
        pending += decoder.decode(result.value, { stream: true });
      }
      const index = pending.indexOf('\n\n');
      const text = pending.slice(0, index);
      pending = pending.slice(index + 2);
      return text;
    }
    assert.match(await frame(), /event: snapshot/);
    const path = join(directory, 'synthetic.jsonl');
    const at = new Date().toISOString();
    await writeFile(
      path,
      JSON.stringify({
        type: 'session_meta',
        timestamp: at,
        payload: {
          id: 'synthetic-api-session',
          source: 'vscode',
          cwd: '/synthetic/project',
        },
      }) +
        '\n' +
        JSON.stringify({
          type: 'event_msg',
          timestamp: at,
          payload: { type: 'task_started', turn_id: 'synthetic-turn' },
        }) +
        '\n',
    );
    let text = await frame();
    while (!text.includes('synthetic-api-session')) text = await frame();
    assert.match(text, /"status":"running"/);
    await appendFile(
      path,
      JSON.stringify({
        type: 'event_msg',
        timestamp: new Date().toISOString(),
        payload: { type: 'task_complete', turn_id: 'synthetic-turn' },
      }) + '\n',
    );
    text = await frame();
    while (!text.includes('"status":"completed"')) text = await frame();
    const detail = await fetch(`${base}/api/sessions/synthetic-api-session`);
    assert.equal(detail.status, 200);
    const body = (await detail.json()) as { events: { kind: string }[] };
    assert.equal(body.events.at(-1)?.kind, 'completed');
    await reader.cancel();
  },
);

test('hosted dashboard requires an exact opted-in HTTPS origin and keeps the API read-only', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-monitor-cors-'));
  const monitor = new SessionMonitor({ sessionsDir: directory, watch: false });
  await monitor.start();
  const origin = 'https://monitor.example.invalid';
  const server = createApp(monitor, { webOrigin: origin });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    server.closeAllConnections();
    server.close();
    await monitor.stop();
    await rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const path of [
    '/api/health',
    '/api/sessions',
    '/api/sessions/missing',
  ]) {
    const response = await fetch(`${base}${path}`, { headers: { origin } });
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(
      response.headers.get('access-control-allow-credentials'),
      null,
    );
    assert.equal(response.headers.get('vary'), 'Origin');
  }
  const stream = await fetch(`${base}/api/events`, {
    method: 'HEAD',
    headers: { origin },
  });
  assert.equal(stream.headers.get('access-control-allow-origin'), origin);
  assert.equal(stream.status, 200);
  for (const other of [
    'https://other.example.invalid',
    `${origin}.attacker.invalid`,
    'null',
  ]) {
    const response = await fetch(`${base}/api/sessions`, {
      headers: { origin: other },
    });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
  const preflight = await fetch(`${base}/api/sessions`, {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-method': 'GET' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get('access-control-allow-methods'),
    'GET, HEAD',
  );
  assert.equal(
    (
      await fetch(`${base}/api/sessions`, {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'POST' },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(`${base}/api/sessions`, {
        method: 'POST',
        headers: { origin },
      })
    ).status,
    405,
  );
  const credentialOrigin = new URL(origin);
  credentialOrigin.username = 'synthetic-user';
  credentialOrigin.password = 'synthetic-password';
  for (const webOrigin of [
    credentialOrigin.href,
    'http://monitor.example.invalid',
    `${origin}/`,
    `${origin}/path`,
  ]) {
    assert.throws(() => createApp(monitor, { webOrigin }));
  }
});
