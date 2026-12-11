import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { Server, IncomingHttpHeaders } from 'node:http';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createMobileGateway } from './mobile.js';

/** Bind synthetic HTTP fixtures only to loopback and return their actual assigned port. */
async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  return address.port;
}

/** Exercise forwarded Host, Origin and Secure-cookie semantics without real tunnels or user data. */
function call(
  port: number,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  return new Promise<{
    status: number;
    headers: IncomingHttpHeaders;
    body: string;
  }>((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'GET',
        headers: { Host: 'synthetic.example.invalid', ...options.headers },
      },
      (response) => {
        let body = '';
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () =>
          resolve({
            status: response.statusCode!,
            headers: response.headers,
            body,
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

test('mobile gateway fails closed, authenticates, restricts origins, proxies only read-only API, and revokes sessions', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'monitor-public-synthetic-'));
  mkdirSync(join(directory, 'assets'));
  writeFileSync(join(directory, 'index.html'), '<h1>Synthetic monitor</h1>');
  writeFileSync(join(directory, 'assets', 'app.js'), '/* synthetic */');
  const upstream = createServer((req, res) =>
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ path: req.url, sessions: [] })),
  );
  const upstreamPort = await listen(upstream);
  const password = 'synthetic-password-not-a-real-credential';
  let timestamp = Date.now();
  const gateway = createMobileGateway({
    assetsDirectory: directory,
    collectorOrigin: `http://127.0.0.1:${upstreamPort}`,
    password,
    now: () => timestamp,
  });
  const port = await listen(gateway.server);
  context.after(async () => {
    gateway.server.closeAllConnections();
    upstream.closeAllConnections();
    await Promise.all([
      new Promise<void>((resolve) => gateway.server.close(() => resolve())),
      new Promise<void>((resolve) => upstream.close(() => resolve())),
    ]);
    rmSync(directory, { recursive: true, force: true });
  });
  assert.equal((await call(port, '/api/sessions')).status, 403);
  gateway.setPublicOrigin('https://synthetic.example.invalid');
  assert.equal((await call(port, '/api/sessions')).status, 401);
  assert.equal((await call(port, '/')).headers.location, '/auth/login');
  assert.equal((await call(port, '/assets/app.js')).status, 303);
  assert.equal((await call(port, '/auth/login')).status, 200);
  assert.equal(
    (
      await call(port, '/auth/login', {
        headers: { Host: 'wrong.example.invalid' },
      })
    ).status,
    403,
  );
  const headers = {
    Origin: 'https://synthetic.example.invalid',
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  assert.equal(
    (
      await call(port, '/auth/login', {
        method: 'POST',
        headers: { ...headers, Origin: 'https://wrong.example.invalid' },
        body: `password=${password}`,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(port, '/auth/login', {
        method: 'POST',
        headers,
        body: 'password=wrong',
      })
    ).status,
    401,
  );
  const login = await call(port, '/auth/login', {
    method: 'POST',
    headers,
    body: `password=${password}`,
  });
  assert.equal(login.status, 303);
  const cookie = login.headers['set-cookie']![0]!;
  assert(cookie.includes('HttpOnly; Secure; SameSite=Strict'));
  const authenticated = { Cookie: cookie.split(';')[0]! };
  assert.equal((await call(port, '/', { headers: authenticated })).status, 200);
  assert.equal(
    (await call(port, '/assets/app.js', { headers: authenticated })).status,
    200,
  );
  // A link introduced after build enumeration must never expose its target.
  const target = join(directory, 'synthetic-private.txt');
  writeFileSync(target, 'synthetic-private-content');
  rmSync(join(directory, 'assets', 'app.js'));
  symlinkSync(target, join(directory, 'assets', 'app.js'));
  const replaced = await call(port, '/assets/app.js', {
    headers: authenticated,
  });
  assert.equal(replaced.status, 500);
  assert(!replaced.body.includes('synthetic-private-content'));
  assert.equal(
    (await call(port, '/api/sessions', { headers: authenticated })).status,
    200,
  );
  assert.equal(
    (await call(port, '/api/connection', { headers: authenticated })).body,
    '{"transport":"polling"}',
  );
  assert.equal(
    (await call(port, '/api/events', { headers: authenticated })).status,
    404,
  );
  assert.equal(
    (
      await call(port, '/api/sessions', {
        method: 'POST',
        headers: authenticated,
      })
    ).status,
    405,
  );
  assert.equal(
    (await call(port, '/api/sessions/%2e%2e', { headers: authenticated }))
      .status,
    404,
  );
  assert.equal(
    (await call(port, '/%2e%2e/package.json', { headers: authenticated }))
      .status,
    404,
  );
  assert.equal(
    (await call(port, '/api/unknown', { headers: authenticated })).status,
    404,
  );
  const logout = await call(port, '/auth/logout', {
    method: 'POST',
    headers: { ...authenticated, Origin: 'https://synthetic.example.invalid' },
  });
  assert.equal(logout.status, 303);
  assert.equal(
    (await call(port, '/api/sessions', { headers: authenticated })).status,
    401,
  );
  const again = await call(port, '/auth/login', {
    method: 'POST',
    headers,
    body: `password=${password}`,
  });
  timestamp += 8 * 60 * 60 * 1000 + 1;
  assert.equal(
    (
      await call(port, '/api/sessions', {
        headers: { Cookie: again.headers['set-cookie']![0]!.split(';')[0]! },
      })
    ).status,
    401,
  );
  const renewed = await call(port, '/auth/login', {
    method: 'POST',
    headers,
    body: `password=${password}`,
  });
  gateway.setPublicOrigin('https://synthetic.example.invalid');
  assert.equal(
    (
      await call(port, '/api/sessions', {
        headers: { Cookie: renewed.headers['set-cookie']![0]!.split(';')[0]! },
      })
    ).status,
    401,
  );
  for (let i = 0; i < 10; i++)
    await call(port, '/auth/login', {
      method: 'POST',
      headers,
      body: 'password=wrong',
    });
  assert.equal(
    (
      await call(port, '/auth/login', {
        method: 'POST',
        headers,
        body: `password=${password}`,
      })
    ).status,
    429,
  );
});

test('mobile configuration refuses weak secrets and non-loopback upstreams', () => {
  assert.throws(() =>
    createMobileGateway({
      assetsDirectory: tmpdir(),
      collectorOrigin: 'https://synthetic.example.invalid',
      password: 'synthetic-long-enough-password',
    }),
  );
  assert.throws(() =>
    createMobileGateway({
      assetsDirectory: tmpdir(),
      collectorOrigin: 'http://127.0.0.1:4317',
      password: 'short',
    }),
  );
});
