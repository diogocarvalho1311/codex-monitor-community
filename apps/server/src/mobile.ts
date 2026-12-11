import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createAssets } from './assets.js';

/** Explicitly enabled, password-protected reverse proxy; never changes the local collector. */
export function createMobileGateway(options: {
  /** Trusted compiled frontend directory. */
  assetsDirectory: string;
  /** Fixed loopback collector origin; remote upstreams are rejected. */
  collectorOrigin: string;
  /** Strong ephemeral password printed locally by the mobile command. */
  password: string;
  /** Injectable clock for expiry tests; production uses the current time. */
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const upstream = new URL(options.collectorOrigin);
  if (
    upstream.protocol !== 'http:' ||
    upstream.hostname !== '127.0.0.1' ||
    upstream.pathname !== '/' ||
    upstream.username ||
    upstream.password ||
    upstream.search ||
    upstream.hash
  )
    throw new Error('Coletor deve usar uma origem loopback exata.');
  if (options.password.length < 20)
    throw new Error('Senha móvel insuficiente.');
  const assets = createAssets(options.assetsDirectory);
  const digest = createHash('sha256').update(options.password).digest();
  const sessions = new Map<string, number>();
  let publicOrigin: string | null = null;
  let attempts: number[] = [];
  const cookieName = '__Host-codex-monitor';
  const login = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Conectar ao computador · Codex Monitor</title><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/auth/style.css"></head><body><main><img src="/favicon.svg" width="48" height="48" alt=""><h1>Conectar ao seu computador</h1><p>Digite a senha mostrada no terminal do computador que iniciou o acesso móvel.</p><form method="post" action="/auth/login"><label>Senha de acesso <input name="password" type="password" required maxlength="128" autocomplete="current-password"></label><button>Entrar no painel</button></form><p>O computador precisa ficar ligado. Pare o comando móvel para revogar este acesso.</p></main></body></html>`;
  const loginStyle =
    ':root{color-scheme:dark;font-family:system-ui,sans-serif;background:#0c1418;color:#edf4f5}*{box-sizing:border-box}body{margin:0;padding:24px;min-height:100svh;display:grid;place-items:center}main{width:min(100%,440px);padding:32px;border:1px solid #34505c;border-radius:20px;background:#111d23}h1{font-size:28px;line-height:1.2}p{line-height:1.6;color:#a9b9be}label{display:grid;gap:12px}input,button{width:100%;min-height:48px;border:1px solid #34505c;border-radius:10px;padding:12px;font:inherit}input{background:#0c1418;color:#edf4f5}button{margin-top:20px;background:#45f4d1;color:#0c1418;font-weight:700;cursor:pointer}:focus-visible{outline:3px solid #6aafff;outline-offset:3px}';
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
    );
    /** Return generic failures without leaking credentials, paths or upstream response bodies. */
    const fail = (status: number, message: string) =>
      response
        .writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
        })
        .end(JSON.stringify({ error: message }));
    if (
      !publicOrigin ||
      request.headers.host !== new URL(publicOrigin).host ||
      (request.headers.origin && request.headers.origin !== publicOrigin)
    ) {
      fail(403, 'Origem não autorizada.');
      return;
    }
    const path = request.url?.split('?')[0] ?? '/';
    if (path === '/auth/style.css' && request.method === 'GET') {
      response
        .writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' })
        .end(loginStyle);
      return;
    }
    if (path === '/favicon.svg' && request.method === 'GET') {
      assets(request, response);
      return;
    }
    if (path === '/auth/login' && request.method === 'GET') {
      // Preserve same-origin form Origin headers; no referrer is sent to other sites.
      response.setHeader('Referrer-Policy', 'same-origin');
      response
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(login);
      return;
    }
    if (path === '/auth/login' && request.method === 'POST') {
      if (
        request.headers.origin !== publicOrigin ||
        !request.headers['content-type']?.startsWith(
          'application/x-www-form-urlencoded',
        )
      ) {
        fail(403, 'Origem não autorizada.');
        return;
      }
      const timestamp = now();
      attempts = attempts.filter((at) => timestamp - at < 60000);
      if (attempts.length >= 10) {
        response.setHeader('Retry-After', '60');
        fail(429, 'Aguarde um minuto antes de tentar novamente.');
        return;
      }
      attempts.push(timestamp);
      if (Number(request.headers['content-length'] ?? 0) > 1024) {
        fail(413, 'Solicitação muito grande.');
        return;
      }
      try {
        let body = '';
        for await (const chunk of request) {
          body += String(chunk);
          if (Buffer.byteLength(body) > 1024) {
            fail(413, 'Solicitação muito grande.');
            return;
          }
        }
        const value = new URLSearchParams(body).get('password') ?? '';
        if (
          !timingSafeEqual(digest, createHash('sha256').update(value).digest())
        ) {
          fail(401, 'Senha incorreta.');
          return;
        }
        for (const [key, expires] of sessions)
          if (expires <= timestamp) sessions.delete(key);
        if (sessions.size >= 32) {
          fail(429, 'Limite de dispositivos atingido.');
          return;
        }
        const token = randomBytes(32).toString('base64url');
        sessions.set(token, timestamp + 8 * 60 * 60 * 1000);
        response.setHeader(
          'Set-Cookie',
          `${cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800`,
        );
        response.writeHead(303, { Location: '/' }).end();
      } catch {
        if (!response.headersSent) fail(400, 'Solicitação inválida.');
      }
      return;
    }
    const cookies =
      request.headers.cookie?.split(';').map((part) => part.trim()) ?? [];
    const token =
      cookies
        .find((part) => part.startsWith(`${cookieName}=`))
        ?.slice(cookieName.length + 1) ?? '';
    if ((sessions.get(token) ?? 0) <= now()) {
      if (path.startsWith('/api/'))
        fail(401, 'Entre novamente para continuar.');
      else response.writeHead(303, { Location: '/auth/login' }).end();
      return;
    }
    if (
      path === '/auth/logout' &&
      request.method === 'POST' &&
      request.headers.origin === publicOrigin
    ) {
      sessions.delete(token);
      response.setHeader(
        'Set-Cookie',
        `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
      );
      response.writeHead(303, { Location: '/auth/login' }).end();
      return;
    }
    if (!['GET', 'HEAD'].includes(request.method ?? '')) {
      fail(405, 'Somente leitura.');
      return;
    }
    if (path === '/api/connection') {
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ transport: 'polling' }));
      return;
    }
    if (path === '/api/events') {
      fail(404, 'Use atualização periódica no acesso móvel.');
      return;
    }
    if (
      path === '/api/health' ||
      path === '/api/sessions' ||
      /^\/api\/sessions\/[a-zA-Z0-9_-]{1,128}$/.test(path)
    ) {
      try {
        const result = await fetch(new URL(path, upstream), {
          signal: AbortSignal.timeout(10000),
          redirect: 'error',
          headers: { Accept: 'application/json' },
        });
        const text = await result.text();
        if (text.length > 2 * 1024 * 1024) {
          fail(502, 'Resposta acima do limite.');
          return;
        }
        response
          .writeHead(result.status, {
            'Content-Type': 'application/json; charset=utf-8',
          })
          .end(request.method === 'HEAD' ? undefined : text);
      } catch {
        fail(502, 'Coletor indisponível. Confira o computador.');
      }
      return;
    }
    try {
      if (!assets(request, response)) fail(404, 'Não encontrado.');
    } catch {
      if (!response.headersSent) fail(500, 'Interface indisponível.');
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return {
    server,
    /** Accept only an exact HTTPS origin obtained from the explicitly started connector. */
    setPublicOrigin(value: string) {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.origin !== value)
        throw new Error('Acesso móvel exige uma origem HTTPS exata.');
      publicOrigin = value;
      sessions.clear();
    },
  };
}
