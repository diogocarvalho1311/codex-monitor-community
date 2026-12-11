import { useEffect, useState } from 'react';
import type { MonitorSnapshot } from '@codex-monitor/shared';
import { apiUrl, requiresLocalConnection } from './api-url';

/** Fetch once and subscribe to full SSE snapshots, including backend restarts. */
export function useMonitor() {
  const [enabled, setEnabled] = useState(!requiresLocalConnection);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [requestingAccess, setRequestingAccess] = useState(false);
  const [snapshot, setSnapshot] = useState<MonitorSnapshot | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [connection, setConnection] = useState<
    'connecting' | 'connected' | 'disconnected'
  >('connecting');
  /** Ask for loopback access only after a click; never contact the computer on initial hosted load. */
  async function connectLocal() {
    if (requestingAccess) return;
    setRequestingAccess(true);
    setAccessError(null);
    try {
      const response = await fetch(apiUrl('/api/health'), {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error('Collector unavailable');
      const health = (await response.json()) as { service?: string };
      if (health.service !== 'codex-monitor') throw new Error('Wrong service');
      setEnabled(true);
    } catch {
      setAccessError(
        'Não foi possível conectar. Inicie o coletor neste computador e permita o acesso local nas configurações deste site no Chrome.',
      );
    } finally {
      setRequestingAccess(false);
    }
  }
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let receivedEvent = false;
    const abort = new AbortController();
    let stream: EventSource | null = null;
    let retry: number | undefined;
    let poll: number | undefined;
    /** Own retry timing, including HTTP errors that leave EventSource closed. */
    function connect() {
      if (!active) return;
      const current = new EventSource(apiUrl('/api/events'));
      stream = current;
      current.onopen = () => {
        if (active) setConnection('connected');
      };
      current.addEventListener('snapshot', (event: MessageEvent<string>) => {
        if (!active) return;
        try {
          const next = JSON.parse(event.data) as MonitorSnapshot;
          receivedEvent = true;
          setSnapshot(next);
          setUpdatedAt(Date.now());
          setConnection('connected');
        } catch {
          setConnection('disconnected');
        }
      });
      current.onerror = () => {
        if (!active) return;
        setConnection('disconnected');
        current.close();
        retry = window.setTimeout(connect, 2000);
      };
    }
    /** Quick Tunnels do not carry SSE; request bounded snapshots sequentially in mobile mode. */
    async function pollSnapshot() {
      try {
        const response = await fetch(apiUrl('/api/sessions'), {
          signal: AbortSignal.timeout(10000),
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (response.status === 401) {
          window.location.assign('/auth/login');
          return;
        }
        if (!response.ok) throw new Error('Snapshot unavailable');
        const next = (await response.json()) as MonitorSnapshot;
        if (active) {
          receivedEvent = true;
          setSnapshot(next);
          setUpdatedAt(Date.now());
          setConnection('connected');
        }
      } catch {
        if (active) setConnection('disconnected');
      } finally {
        if (active) poll = window.setTimeout(() => void pollSnapshot(), 5000);
      }
    }
    /** Same-origin local installations may advertise a transport without enabling any remote request. */
    async function startTransport() {
      if (!requiresLocalConnection) {
        try {
          const response = await fetch('/api/connection', {
            signal: abort.signal,
            credentials: 'same-origin',
            cache: 'no-store',
          });
          if (response.status === 401) {
            window.location.assign('/auth/login');
            return;
          }
          if (
            response.ok &&
            ((await response.json()) as { transport?: string }).transport ===
              'polling'
          ) {
            if (active) void pollSnapshot();
            return;
          }
        } catch {
          /* Normal collectors use SSE, including older installations. */
        }
      }
      if (active) connect();
    }
    void startTransport();
    void fetch(apiUrl('/api/sessions'), {
      signal: abort.signal,
      credentials: 'same-origin',
    })
      .then((response) => {
        if (!response.ok) throw new Error('API unavailable');
        return response.json() as Promise<MonitorSnapshot>;
      })
      .then((next) => {
        if (active && !receivedEvent) {
          setSnapshot(next);
          setUpdatedAt(Date.now());
        }
      })
      .catch(() => {
        if (active && !receivedEvent) setConnection('disconnected');
      });
    return () => {
      active = false;
      abort.abort();
      stream?.close();
      window.clearTimeout(retry);
      window.clearTimeout(poll);
    };
  }, [enabled]);
  return {
    snapshot,
    connection,
    updatedAt,
    needsLocalAccess: !enabled,
    connectLocal,
    accessError,
    requestingAccess,
  };
}
