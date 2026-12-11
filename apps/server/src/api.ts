import type { IncomingMessage, ServerResponse } from 'node:http';
import type { MonitorSnapshot, SessionDetails } from '@codex-monitor/shared';

/** Minimal monitor boundary; tests supply synthetic snapshots without disk access. */
export interface MonitorSource {
  /** Return the latest detached public snapshot. */
  snapshot(): MonitorSnapshot;
  /** Retrieve sanitized evidence by parsed session ID. */
  detail(id: string): SessionDetails | null;
  /** Subscribe to changes; return an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

/** Refuse non-loopback hosts; permit only local origins or one explicitly configured HTTPS dashboard. */
export function isLocalRequest(
  request: IncomingMessage,
  webOrigin?: string,
): boolean {
  try {
    const host = new URL(`http://${request.headers.host ?? ''}`);
    if (!['127.0.0.1', 'localhost'].includes(host.hostname)) return false;
    if (request.headers.origin) {
      if (webOrigin && request.headers.origin === webOrigin) return true;
      const origin = new URL(request.headers.origin);
      return (
        origin.protocol === 'http:' &&
        ['127.0.0.1', 'localhost'].includes(origin.hostname) &&
        (origin.port === host.port || origin.port === '5173')
      );
    }
    return true;
  } catch {
    return false;
  }
}

/** Full SSE snapshots recover after reconnect; slow consumers are disconnected. */
export function streamSnapshots(
  response: ServerResponse,
  source: MonitorSource,
): void {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders();
  let blocked = false;
  let dirty = false;
  let drainTimeout: ReturnType<typeof setTimeout> | null = null;
  const write = (text: string) => {
    if (response.destroyed || blocked) return;
    if (!response.write(text)) {
      blocked = true;
      drainTimeout = setTimeout(() => response.destroy(), 10000);
      drainTimeout.unref();
      response.once('drain', () => {
        blocked = false;
        if (drainTimeout) clearTimeout(drainTimeout);
        if (dirty) {
          dirty = false;
          send();
        }
      });
    }
  };
  const send = () => {
    if (blocked) {
      dirty = true;
      return;
    }
    const snapshot = source.snapshot();
    write(
      `id: ${snapshot.revision}\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
    );
  };
  const unsubscribe = source.subscribe(send);
  const heartbeat = setInterval(() => write(': heartbeat\n\n'), 15000);
  heartbeat.unref();
  response.once('close', () => {
    clearInterval(heartbeat);
    if (drainTimeout) clearTimeout(drainTimeout);
    unsubscribe();
  });
  send();
}
