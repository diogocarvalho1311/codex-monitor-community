import { Icon } from './Icon';

/** Honest loading, empty and unavailable states without synthetic session rows. */
export function EmptyState({
  kind,
  onReset,
}: {
  /** Reason no table rows can currently be displayed. */
  kind: 'loading' | 'unavailable' | 'empty' | 'filtered';
  /** Clear the local text/status filters. */
  onReset: () => void;
}) {
  const copy = {
    loading: [
      'Buscando suas sessões',
      'Os registros locais aparecerão aqui automaticamente.',
    ],
    unavailable: [
      'Monitoramento indisponível',
      'Confira o diretório configurado e as permissões de leitura.',
    ],
    empty: [
      'Nenhuma sessão detectada',
      'Novas sessões do Codex aparecerão aqui automaticamente.',
    ],
    filtered: [
      'Nenhuma sessão encontrada',
      'Ajuste a busca ou escolha outro status.',
    ],
  }[kind];
  return (
    <div className="empty-state" role="status">
      <span className="empty-icon">
        <Icon
          name={
            kind === 'unavailable'
              ? 'alert'
              : kind === 'filtered'
                ? 'search'
                : 'message'
          }
          size={26}
        />
      </span>
      <h2>{copy[0]}</h2>
      <p>{copy[1]}</p>
      {kind === 'filtered' && (
        <button type="button" className="text-button" onClick={onReset}>
          Limpar filtros
        </button>
      )}
    </div>
  );
}
