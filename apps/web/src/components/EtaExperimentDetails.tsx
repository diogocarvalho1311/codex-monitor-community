import type { EtaExperiment } from '@codex-monitor/shared';
import { etaErrorLabel } from '../eta-presentation';

const names = {
  p35: 'Estimativa menor (percentil 35)',
  p65: 'Estimativa maior (percentil 65)',
  recent32: 'Últimas 32 tarefas comparáveis',
};

/** Global local testing results; challengers never masquerade as validated production estimates. */
export function EtaExperimentDetails({
  experiment,
}: {
  /** Anonymous recent results from all sessions, explicitly separate from selected-session diagnostics. */
  experiment: EtaExperiment | undefined;
}) {
  if (!experiment) return null;
  return (
    <section className="drawer-section">
      <h3>Teste contínuo de precisão</h3>
      <p className="drawer-hint">
        Avaliação local de todas as sessões, limitada às 200 tarefas avaliadas
        mais recentes. Só compara previsões registradas antes da conclusão real;
        não conta reconstruções do histórico.
      </p>
      <dl className="detail-metadata">
        <div>
          <dt>Tarefas com previsão central avaliada</dt>
          <dd>{experiment.evaluatedTasks}</dd>
        </div>
        <div>
          <dt>Erro médio da primeira previsão amostrada</dt>
          <dd>{etaErrorLabel(experiment.firstPredictionMaeSeconds)}</dd>
        </div>
        <div>
          <dt>Erro médio da última previsão amostrada</dt>
          <dd>{etaErrorLabel(experiment.lastPredictionMaeSeconds)}</dd>
        </div>
        <div>
          <dt>Previsões com diferença de até 2 minutos</dt>
          <dd>
            {experiment.withinTwoMinutes === null
              ? 'Ainda não medido'
              : `${Math.round(experiment.withinTwoMinutes * 100)}%`}
          </dd>
        </div>
      </dl>
      {experiment.trials.map((trial) => (
        <div key={trial.method}>
          <h4>{names[trial.method]}</h4>
          <p className="drawer-hint">
            {trial.evaluatedTasks === 0
              ? 'Aguardando tarefas concluírem após o início deste teste.'
              : `${trial.evaluatedTasks} tarefas comparadas nos mesmos momentos. Erro médio: ${etaErrorLabel(trial.candidateMaeSeconds)}; método atual nesses mesmos exemplos: ${etaErrorLabel(trial.baselineMaeSeconds)}. Melhor em ${Math.round((trial.taskWinRate ?? 0) * 100)}% das tarefas.`}
          </p>
        </div>
      ))}
      <p className="drawer-hint">
        As alternativas são calculadas em paralelo e não mudam o tempo mostrado.
        Uma tarefa longa não vale mais do que uma curta na avaliação. Mais
        amostras não garantem precisão; os critérios de confiança continuam
        conservadores.
      </p>
    </section>
  );
}
