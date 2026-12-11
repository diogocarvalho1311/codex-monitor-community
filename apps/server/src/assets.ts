import { closeSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { openReadOnlyFile } from './read-only-file.js';

const mediaTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** Serve only enumerated build files; request paths never grant arbitrary filesystem access. */
export function createAssets(directory: string) {
  const root = realpathSync(directory);
  const files = new Map<string, string>();
  /** Enumerate trusted build output, excluding links, dotfiles and unsupported file types. */
  function enumerate(relative = '') {
    for (const entry of readdirSync(join(root, relative), {
      withFileTypes: true,
    })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) enumerate(name);
      else if (entry.isFile() && mediaTypes[extname(name)])
        files.set(`/${name}`, join(root, name));
    }
  }
  enumerate();
  if (!files.has('/index.html'))
    throw new Error('Compile a interface com pnpm build antes de iniciar.');
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (!['GET', 'HEAD'].includes(request.method ?? '')) return false;
    const raw = request.url?.split('?')[0] ?? '/';
    let path: string;
    try {
      path = decodeURIComponent(raw);
    } catch {
      return false;
    }
    if (
      path.includes('\\') ||
      path.includes('\0') ||
      path.split('/').some((part) => part === '..' || part === '.')
    )
      return false;
    const file = files.get(path === '/' ? '/index.html' : path);
    if (!file) return false;
    response.setHeader('Content-Type', mediaTypes[extname(file)]!);
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; connect-src 'self' http://127.0.0.1:4317; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
    );
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    const descriptor = openReadOnlyFile(file);
    let body: Buffer;
    try {
      body = readFileSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    response.writeHead(200).end(request.method === 'HEAD' ? undefined : body);
    return true;
  };
}
