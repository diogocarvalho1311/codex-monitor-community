/** Hosted builds talk directly to this computer; session data never crosses the hosting service. */
export const requiresLocalConnection = import.meta.env.MODE === 'cloudflare';

/** Keep HTTP, SSE and detail requests on the same local collector in hosted builds. */
export function apiUrl(path: string): string {
  return `${requiresLocalConnection ? 'http://127.0.0.1:4317' : ''}${path}`;
}
