import type { CodexSession } from '@codex-monitor/shared';
import {
  confidenceLabels,
  confidenceExplanation,
  confidenceSummary,
  etaLabel,
  etaRangeLabel,
  etaErrorLabel,
  etaReasons,
  etaStateLabels,
  visibleEta,
} from '../eta-presentation';
import { dateLabel } from '../session-presentation';
import { Icon } from './Icon';
import { TimeValue } from './TimeValue';

/** Typical remaining time with explicit confidence; the full range remains in tooltip and drawer. */
export function EtaDisplay({
  session,
}: {
  /** Live summary; unknown/disconnected status suppresses any cached numeric ETA. */
  session: CodexSession;
}) {
  const eta = visibleEta(session),
    label = etaLabel(eta);
  const reason = eta?.reason ? etaReasons[eta.reason] : null;
  return (
    <span
      className={`eta-cell ${eta?.state === 'available' ? 'eta-available' : ''}`}
      title={
        reason ??
        (eta?.state === 'available'
          ? `Tempo típico restante, sem esperas humanas. Faixa histórica: ${etaRangeLabel(eta)}. ${confidenceExplanation(eta)} Abra os detalhes para consultar a base.`
          : undefined)
      }
      aria-label={`Tempo de espera ${label}${eta?.state === 'available' ? `, confiança ${confidenceLabels[eta.confidence].toLowerCase()}, ${confidenceSummary(eta)}` : ''}`}
    >
      <span className="eta-main">
        {(eta?.state === 'available' || eta?.state === 'waiting') && (
          <Icon
            name={eta.state === 'waiting' ? 'pause' : 'hourglass'}
            size={13}
          />
        )}
        <TimeValue label={label} />
      </span>
      {eta?.reason === 'scope-changed' && (
        <span className="eta-confidence">Novo pedido recebido</span>
      )}
      {eta?.state === 'available' && (
        <>
          <span className="eta-confidence">{confidenceSummary(eta)}</span>
          {eta.confidence === 'low' && (
            <span className="eta-confidence">Faixa: {etaRangeLabel(eta)}</span>
          )}
        </>
      )}
    </span>
  );
}

/** Transparent provenance for one prediction; statistical metadata only. */
export function EtaDetails({
  session,
}: {
  /** Selected summary stays current while the modal remains open. */
  session: CodexSession;
}) {
  const eta = visibleEta(session);
  const diagnostics = eta?.state === 'available' ? eta.diagnostics : undefined;
  const method = eta?.method?.startsWith('conditional-empirical-v')
    ? `Distribuição empírica condicionada ao tempo executado${eta.medianRemainingSeconds != null ? ', com mediana como estimativa central' : ''}${eta.method.includes('plan-landmarks') ? ', com planos comparáveis' : eta.method.includes('operations') ? ', com operações comparáveis' : ''}`
    : 'Indisponível';
  return (
    <section className="drawer-section">
      <h3>Estimativa de tempo restante</h3>
      <dl className="detail-metadata">
        <div>
          <dt>Estado do cálculo</dt>
          <dd>
            {eta?.reason === 'scope-changed'
              ? 'Recalculando o pedido atualizado'
              : eta
                ? etaStateLabels[eta.state]
                : 'Não calculado'}
          </dd>
        </div>
        <div>
          <dt>Tempo de espera atual</dt>
          <dd>{etaLabel(eta)}</dd>
        </div>
        {eta?.state === 'available' && eta.medianRemainingSeconds != null && (
          <div>
            <dt>Faixa de tempo restante</dt>
            <dd>{etaRangeLabel(eta)}</dd>
          </div>
        )}
        <div>
          <dt>Confiança</dt>
          <dd>{confidenceLabels[eta?.confidence ?? 'none']}</dd>
        </div>
        <div>
          <dt>Método</dt>
          <dd>{method}</dd>
        </div>
        <div>
          <dt>Tarefas históricas comparáveis</dt>
          <dd>{eta?.comparableTasks ?? 'Não calculado'}</dd>
        </div>
        <div>
          <dt>Exemplos que sustentam o intervalo</dt>
          <dd>
            {eta?.state === 'available'
              ? eta.sampleSize
              : 'Sem intervalo ativo'}
          </dd>
        </div>
        {eta?.state === 'unavailable' && eta.comparableTasks !== undefined && (
          <div>
            <dt>Exemplos para esta duração</dt>
            <dd>{eta.sampleSize} (mínimo: 8)</dd>
          </div>
        )}
        <div>
          <dt>Última atualização</dt>
          <dd>{dateLabel(eta?.estimatedAt ?? null)}</dd>
        </div>
      </dl>
      {diagnostics && (
        <>
          <h3>Qualidade medida nesta fonte e modelo</h3>
          <dl className="detail-metadata">
            <div>
              <dt>Tarefas avaliadas online</dt>
              <dd>{diagnostics.evaluatedTasks}</dd>
            </div>
            <div>
              <dt>Tempos reais dentro dos intervalos</dt>
              <dd>
                {diagnostics.coverage === null
                  ? 'Ainda não medido'
                  : `${Math.round(diagnostics.coverage * 100)}%`}
              </dd>
            </div>
            <div>
              <dt>Erro médio do centro do intervalo</dt>
              <dd>{etaErrorLabel(diagnostics.meanAbsoluteErrorSeconds)}</dd>
            </div>
            {diagnostics.median && (
              <>
                <div>
                  <dt>Tarefas com estimativa central avaliada</dt>
                  <dd>{diagnostics.median.evaluatedTasks}</dd>
                </div>
                <div>
                  <dt>Erro médio da estimativa central</dt>
                  <dd>
                    {etaErrorLabel(diagnostics.median.meanAbsoluteErrorSeconds)}
                  </dd>
                </div>
                <div>
                  <dt>Erro relativo médio da estimativa central</dt>
                  <dd>
                    {diagnostics.median.meanRelativeError === null
                      ? 'Ainda não medido'
                      : `${Math.round(diagnostics.median.meanRelativeError * 100)}% (limite para confiança média: 60%)`}
                  </dd>
                </div>
              </>
            )}
          </dl>
          <p className="drawer-hint">
            Histórico importado ajuda a calcular a faixa. A qualidade só é
            medida quando uma tarefa termina após receber uma previsão online.
            Estes resultados descrevem tarefas anteriores e não garantem a
            precisão da tarefa atual.
          </p>
        </>
      )}
      {eta?.state === 'available' && (
        <>
          <h3>Por que esta confiança?</h3>
          <p className="drawer-hint">{confidenceExplanation(eta)}</p>
          <h3>Como ajudar a estimativa</h3>
          <p className="drawer-hint">
            Mantenha o coletor aberto até as tarefas terminarem, para medir as
            previsões feitas durante a execução. Prefira pedidos com um objetivo
            e critério de conclusão claros. Vários assuntos ou novas etapas no
            mesmo turno tornam os tempos menos comparáveis. Publicar itens
            restantes no Agent Status ajuda a acompanhar o trabalho, mas não
            aumenta a confiança estatística por si só.
          </p>
          <p className="drawer-hint">
            O erro relativo compara cada previsão com o tempo que realmente
            faltava, com mínimo de 1 minuto no denominador. Previsões perto do
            fim podem ter erro percentual alto mesmo com poucos minutos de
            diferença. Mais dados permitem avaliar melhor; não garantem uma
            estimativa precisa.
          </p>
        </>
      )}
      {eta?.state === 'available' && eta.medianRemainingSeconds != null && (
        <p className="drawer-hint">
          O tempo de espera é a mediana do tempo restante em tarefas
          comparáveis. Ela descreve um tempo típico; tarefas longas podem
          ultrapassá-lo. A faixa mostra a variação histórica e continua
          importante mesmo com um valor central menor.
        </p>
      )}
      <p className="drawer-hint">
        {eta?.reason
          ? etaReasons[eta.reason]
          : eta?.state === 'waiting'
            ? 'Estimativa suspensa enquanto aguarda sua ação.'
            : eta?.state === 'available'
              ? 'Faixa calculada a partir de execuções anteriores, independente do prazo informado pelo agente. Esperas humanas conhecidas são descontadas; não representa uma garantia de conclusão.'
              : 'Esta sessão não tem uma estimativa numérica ativa.'}
      </p>
    </section>
  );
}
