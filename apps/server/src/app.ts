import { createServer } from 'node:http';
import type { HealthResponse } from '@codex-monitor/shared';
import { isLocalRequest, streamSnapshots } from './api.js';
import type { MonitorSource } from './api.js';
import { createAssets } from './assets.js';

/** Read-only summaries; URL parameters never become filesystem paths. */
export function createApp(
  monitor: MonitorSource,
  options: {
    /** Optional exact HTTPS dashboard origin; absent preserves local-only browser access. */
    webOrigin?: string;
    /** Optional trusted frontend build; omitted in API-only tests. */
    assetsDirectory?: string;
  } = {},
) {
  const webOrigin = options.webOrigin;
  const assets = options.assetsDirectory
    ? createAssets(options.assetsDirectory)
    : null;
  if (webOrigin) {
    const url = new URL(webOrigin);
    if (url.protocol !== 'https:' || url.origin !== webOrigin) {
      throw new Error(
        'CODEX_MONITOR_WEB_ORIGIN deve ser uma origem HTTPS exata, sem caminho ou credenciais.',
      );
    }
  }
  let streams = 0;
  return createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    const json = (status: number, value: unknown) =>
      response.writeHead(status).end(JSON.stringify(value));
    response.setHeader('Vary', 'Origin');
    if (!isLocalRequest(request, webOrigin)) {
      json(403, { error: 'Local access only' });
      return;
    }
    if (webOrigin && request.headers.origin === webOrigin) {
      response.setHeader('Access-Control-Allow-Origin', webOrigin);
      if (request.method === 'OPTIONS') {
        if (
          !['GET', 'HEAD'].includes(
            request.headers['access-control-request-method'] ?? '',
          ) ||
          request.headers['access-control-request-headers']
        ) {
          json(403, { error: 'Read-only requests only' });
          return;
        }
        response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD');
        response.writeHead(204).end();
        return;
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      json(405, { error: 'Method not allowed' });
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(
        new URL(request.url ?? '/', 'http://127.0.0.1').pathname,
      );
    } catch {
      json(400, { error: 'Invalid request' });
      return;
    }
    if (pathname === '/api/health') {
      const snapshot = monitor.snapshot();
      const health: HealthResponse = {
        status: 'ok',
        service: 'codex-monitor',
        monitor: snapshot.health,
        ...(snapshot.eta ? { eta: snapshot.eta } : {}),
      };
      json(200, health);
      return;
    }
    if (pathname === '/api/sessions') {
      json(200, monitor.snapshot());
      return;
    }
    if (pathname === '/api/events') {
      if (request.method === 'HEAD') {
        response.writeHead(200).end();
        return;
      }
      if (streams >= 20) {
        json(503, { error: 'Connection limit reached' });
        return;
      }
      streams++;
      response.once('close', () => {
        streams--;
      });
      streamSnapshots(response, monitor);
      return;
    }
    if (pathname.startsWith('/api/sessions/')) {
      const id = pathname.slice('/api/sessions/'.length);
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
        json(400, { error: 'Invalid session ID' });
        return;
      }
      const session = monitor.detail(id);
      json(session ? 200 : 404, session ?? { error: 'Session not found' });
      return;
    }
    if (!pathname.startsWith('/api/') && assets?.(request, response)) return;
    json(404, { error: 'Not found' });
  });
}
