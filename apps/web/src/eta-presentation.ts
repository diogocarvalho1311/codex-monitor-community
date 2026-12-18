import type {
  CodexSession,
  EtaPrediction,
  EtaConfidence,
  EtaState,
  EtaConfidenceLimitation,
} from '@codex-monitor/shared';

/** Portuguese reliability labels; absence of evidence is explicit. */
export const confidenceLabels: Record<EtaConfidence, string> = {
  high: 'Alta',
  medium: 'Média',
  low: 'Baixa',
  none: 'Sem confiança',
};
/** Explain failed reliability gates without suggesting that more samples guarantee precision. */
export const confidenceLimitations: Record<EtaConfidenceLimitation, string> = {
  'few-survivors': 'Menos de 20 exemplos sustentam este intervalo.',
  'unknown-model': 'O modelo desta tarefa não foi identificado.',
  'unstable-estimate':
    'O intervalo ainda não demonstrou estabilidade entre atualizações.',
  'few-evaluations':
    'Menos de 10 tarefas desta fonte e modelo foram avaliadas online.',
  'unmeasured-quality': 'A qualidade das previsões ainda não foi medida.',
  'low-coverage':
    'Os intervalos anteriores cobriram menos de 65% dos tempos reais.',
  'high-error':
    'O erro relativo médio das previsões anteriores supera o limite de 60%.',
  'few-median-evaluations':
    'Menos de 10 tarefas tiveram a estimativa central avaliada online.',
  'unmeasured-median-quality':
    'A precisão da estimativa central ainda não foi medida online.',
  'high-median-error':
    'O erro relativo médio da estimativa central supera o limite de 60%.',
  'scope-change-unvalidated':
    'A precisão após novas mensagens na mesma execução ainda não foi validada separadamente.',
};

/** Reliability context shared by the compact tooltip and expanded diagnosis. */
export function confidenceExplanation(eta: EtaPrediction): string {
  const limitations = eta.diagnostics?.limitations ?? [];
  return limitations.length
    ? limitations.map((reason) => confidenceLimitations[reason]).join(' ')
    : eta.confidence === 'low'
      ? 'A precisão desta faixa ainda não está validada para a tarefa atual.'
      : 'A confiança considera histórico, estabilidade e qualidade online da mesma fonte e modelo.';
}

/** Name the limiting evidence in the compact table; preserve the backend confidence tier. */
export function confidenceSummary(eta: EtaPrediction): string {
  if (eta.confidence !== 'low')
    return `Confiança ${confidenceLabels[eta.confidence].toLowerCase()}`;
  if (eta.diagnostics?.limitations.includes('scope-change-unvalidated'))
    return 'Novo pedido · em validação';
  const diagnostics = eta.diagnostics;
  const median =
    eta.medianRemainingSeconds != null ? diagnostics?.median : undefined;
  if (median && median.evaluatedTasks < 10)
    return median.evaluatedTasks === 0
      ? 'Ainda não validado'
      : `Em validação · ${median.evaluatedTasks} ${median.evaluatedTasks === 1 ? 'avaliação' : 'avaliações'}`;
  const reasons = diagnostics?.limitations ?? [];
  if (reasons.includes('high-median-error'))
    return `Baixa precisão · erro ${etaErrorLabel(median?.meanAbsoluteErrorSeconds ?? null)}`;
  if (
    reasons.includes('few-evaluations') ||
    reasons.includes('unmeasured-quality')
  )
    return 'Ainda não validado';
  if (reasons.includes('few-survivors')) return 'Poucos exemplos similares';
  if (reasons.includes('unstable-estimate')) return 'Estimativa instável';
  if (reasons.includes('high-error') || reasons.includes('low-coverage'))
    return 'Faixa pouco confiável';
  return 'Confiança baixa';
}
/** Calculation lifecycle in plain language, independent from the session status. */
export const etaStateLabels: Record<EtaState, string> = {
  estimating: 'Lendo histórico',
  available: 'Intervalo disponível',
  waiting: 'Suspenso durante a espera',
  unavailable: 'Sem estimativa',
  completed: 'Tarefa concluída',
};
/** Safe explanations supplied by stable backend codes, never raw SQLite errors. */
export const etaReasons: Record<string, string> = {
  'insufficient-history':
    'Ainda não há pelo menos 8 tarefas comparáveis com duração superior ao tempo já executado.',
  'tail-without-support':
    'Poucas tarefas comparáveis duraram mais que esta execução. Não há suporte para estimar a cauda.',
  'ambiguous-task':
    'Os limites, a ordem dos eventos ou os períodos de espera desta tarefa não estão suficientemente confirmados.',
  'not-running': 'Não há uma tarefa em execução confirmada para estimar.',
  'history-unavailable':
    'O histórico estatístico está indisponível. O monitoramento das sessões continua funcionando.',
  disabled:
    'O cálculo do tempo de espera está desativado na configuração local.',
  'reading-history': 'A leitura inicial dos registros ainda está em andamento.',
  'scope-changed':
    'Uma nova mensagem alterou o pedido durante a execução. A estimativa anterior foi descartada. O cálculo terminou, mas ainda não há pelo menos 8 exemplos comparáveis com mensagens adicionais já conhecidas nesse ponto da tarefa. A base é verificada automaticamente; apenas aguardar não garante uma nova estimativa.',
};

/** Suppress stale values and normalize old backends that mislabeled missing scope evidence as pending. */
export function visibleEta(session: CodexSession): EtaPrediction | undefined {
  const eta = session.eta;
  if (!eta) return undefined;
  if (
    session.status === 'running' &&
    eta.state === 'estimating' &&
    eta.reason === 'scope-changed'
  )
    return {
      ...eta,
      state: 'unavailable',
      minRemainingSeconds: null,
      maxRemainingSeconds: null,
      medianRemainingSeconds: null,
      confidence: 'none',
      method: null,
    };
  if (
    session.status === 'running' ||
    (eta.state === 'estimating' && eta.reason === 'reading-history')
  )
    return eta;
  return {
    ...eta,
    state:
      session.status === 'waiting'
        ? 'waiting'
        : session.status === 'completed'
          ? 'completed'
          : 'unavailable',
    minRemainingSeconds: null,
    maxRemainingSeconds: null,
    medianRemainingSeconds: null,
    confidence: 'none',
    reason:
      session.status === 'waiting' || session.status === 'completed'
        ? null
        : 'not-running',
  };
}

/** Round bounds outward to minutes; subminute lower bounds use an upper-bound label, never zero. */
export function etaRangeLabel(eta: EtaPrediction | undefined): string {
  if (eta?.state === 'waiting') return 'Aguardando ação';
  if (eta?.state === 'completed') return '—';
  if (
    eta?.reason === 'scope-changed' &&
    (eta.state === 'unavailable' || eta.state === 'estimating')
  )
    return 'Sem estimativa';
  if (eta?.state === 'estimating') return 'Calculando…';
  if (
    eta?.state !== 'available' ||
    eta.minRemainingSeconds === null ||
    eta.maxRemainingSeconds === null ||
    !Number.isFinite(eta.minRemainingSeconds) ||
    !Number.isFinite(eta.maxRemainingSeconds) ||
    eta.minRemainingSeconds < 0 ||
    eta.maxRemainingSeconds < eta.minRemainingSeconds
  )
    return 'Indisponível';
  const min = Math.floor(eta.minRemainingSeconds / 60),
    max = Math.ceil(eta.maxRemainingSeconds / 60);
  if (max <= 2 || min === 0) return `Até ${Math.max(1, max)} min`;
  return min === max ? `≈ ${max} min` : `${min}–${max} min`;
}

/** Prefer the conditional median as a typical duration; retain legacy range-only compatibility. */
export function etaLabel(eta: EtaPrediction | undefined): string {
  const range = etaRangeLabel(eta);
  const median = eta?.medianRemainingSeconds;
  if (
    eta?.state !== 'available' ||
    range === 'Indisponível' ||
    median == null ||
    !Number.isFinite(median) ||
    median < eta.minRemainingSeconds! ||
    median > eta.maxRemainingSeconds!
  )
    return range;
  return median < 60 ? 'Menos de 1 min' : `≈ ${Math.round(median / 60)} min`;
}

/** Minute precision for measured errors, keeping unknown quality distinct from zero error. */
export function etaErrorLabel(seconds: number | null): string {
  return seconds === null
    ? 'Ainda não medido'
    : seconds === 0
      ? '0 min'
      : seconds < 60
        ? 'Menos de 1 min'
        : `≈ ${Math.round(seconds / 60)} min`;
}
