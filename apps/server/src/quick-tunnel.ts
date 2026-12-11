/** Extract only a generated HTTPS tunnel origin, excluding API endpoints, credentials and lookalike domains. */
export function quickTunnelOrigin(output: string): string | null {
  for (const match of output.matchAll(/https:\/\/[^\s|]+/g)) {
    try {
      const url = new URL(match[0]);
      if (
        url.protocol === 'https:' &&
        url.hostname.endsWith('.trycloudflare.com') &&
        url.hostname !== 'api.trycloudflare.com' &&
        !url.username &&
        !url.password &&
        !url.port &&
        url.pathname === '/' &&
        !url.search &&
        !url.hash
      )
        return url.origin;
    } catch {
      /* Partial or diagnostic URLs are not a usable tunnel address. */
    }
  }
  return null;
}
