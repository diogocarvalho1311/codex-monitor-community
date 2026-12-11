import { useEffect, useState } from 'react';
import type { SessionDetails } from '@codex-monitor/shared';
import { apiUrl } from './api-url';

/** Fetch bounded real evidence on selection and every new monitor revision. */
export function useSessionDetails(id: string | null, revision: number) {
  const [result, setResult] = useState<{
    id: string;
    detail: SessionDetails | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (!id) return;
    const abort = new AbortController();
    let active = true;
    void fetch(apiUrl(`/api/sessions/${encodeURIComponent(id)}`), {
      signal: abort.signal,
      credentials: 'same-origin',
    })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(response.status === 404 ? 'missing' : 'unavailable');
        return response.json() as Promise<SessionDetails>;
      })
      .then((detail) => {
        if (active) setResult({ id, detail, error: null });
      })
      .catch((error: unknown) => {
        if (active)
          setResult({
            id,
            detail: null,
            error:
              error instanceof Error && error.message === 'missing'
                ? 'Esta sessão não está mais disponível.'
                : 'Não foi possível carregar os detalhes. Reabra o painel para tentar novamente.',
          });
      });
    return () => {
      active = false;
      abort.abort();
    };
  }, [id, revision]);
  return result?.id === id ? result : null;
}
