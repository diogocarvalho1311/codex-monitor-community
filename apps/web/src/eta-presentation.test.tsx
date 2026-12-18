import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CodexSession, EtaPrediction } from '@codex-monitor/shared';
import { EtaDetails, EtaDisplay } from './components/EtaDisplay';
import {
  confidenceSummary,
  etaLabel,
  etaRangeLabel,
  visibleEta,
} from './eta-presentation';

const available: EtaPrediction = {
  state: 'available',
  minRemainingSeconds: 180,
  maxRemainingSeconds: 360,
  confidence: 'low',
  method: 'conditional-empirical-v1',
  estimatedAt: '2026-08-01T12:00:00Z',
  sampleSize: 12,
  comparableTasks: 30,
  reason: null,
};
const session: CodexSession = {
  id: 'synthetic-session',
  project: null,
  source: 'vscode',
  createdAt: null,
  lastActivityAt: null,
  latestTurn: null,
  status: 'running',
  statusReason: 'explicit-start',
  historyComplete: true,
  eta: available,
};

test('frontend renders updated ETA intervals, confidence and detailed provenance from new snapshots', () => {
  const first = renderToStaticMarkup(<EtaDisplay session={session} />);
  const updated = {
    ...session,
    eta: { ...available, minRemainingSeconds: 480, maxRemainingSeconds: 900 },
  };
  const next = renderToStaticMarkup(<EtaDisplay session={updated} />);
  assert(first.includes('3–6 min'));
  assert(next.includes('8–15 min'));
  assert(next.includes('Confiança baixa'));
  const details = renderToStaticMarkup(<EtaDetails session={updated} />);
  assert(details.includes('Tarefas históricas comparáveis'));
  assert(details.includes('Exemplos que sustentam o intervalo'));
  assert(details.includes('Intervalo disponível'));
  assert(details.includes('30'));
  assert(details.includes('12'));
  assert(details.includes('Distribuição empírica'));
});

test('drawer distinguishes missing calculation, historical count and exhausted support', () => {
  const withoutEta = { ...session };
  delete withoutEta.eta;
  const missing = renderToStaticMarkup(<EtaDetails session={withoutEta} />);
  assert(missing.includes('Não calculado'));
  assert(missing.includes('Sem intervalo ativo'));
  const exhausted = renderToStaticMarkup(
    <EtaDetails
      session={{
        ...session,
        eta: {
          ...available,
          state: 'unavailable',
          comparableTasks: 30,
          sampleSize: 3,
          minRemainingSeconds: null,
          maxRemainingSeconds: null,
          confidence: 'none',
          reason: 'tail-without-support',
        },
      }}
    />,
  );
  assert(exhausted.includes('30'));
  assert(exhausted.includes('3 (mínimo: 8)'));
  assert(exhausted.includes('Não há suporte'));
  assert(!exhausted.includes('3–6 min'));
});

test('frontend suppresses cached numeric predictions when disconnected/unknown, waiting or completed', () => {
  assert.equal(
    etaLabel(visibleEta({ ...session, status: 'unknown' })),
    'Indisponível',
  );
  assert.equal(
    etaLabel(visibleEta({ ...session, status: 'waiting' })),
    'Aguardando ação',
  );
  assert.equal(etaLabel(visibleEta({ ...session, status: 'completed' })), '—');
  assert(
    !renderToStaticMarkup(
      <EtaDisplay session={{ ...session, status: 'unknown' }} />,
    ).includes('3–6 min'),
  );
});

test('missing scope evidence stays explicit across refreshes and old backends without a pending or stale ETA', () => {
  for (const state of ['unavailable', 'estimating'] as const) {
    for (const seconds of [0, 30, 600, 3600]) {
      const updated: CodexSession = {
        ...session,
        eta: {
          ...available,
          state,
          reason: 'scope-changed',
          minRemainingSeconds: null,
          maxRemainingSeconds: null,
          medianRemainingSeconds: null,
          confidence: 'none',
          comparableTasks: 7,
          sampleSize: 3,
          estimatedAt: new Date(
            Date.parse(available.estimatedAt) + seconds * 1000,
          ).toISOString(),
        },
      };
      assert.equal(visibleEta(updated)!.state, 'unavailable');
      assert.equal(etaLabel(updated.eta), 'Sem estimativa');
      const card = renderToStaticMarkup(<EtaDisplay session={updated} />);
      assert(card.includes('Sem estimativa'));
      assert(card.includes('Faltam exemplos após novo pedido'));
      assert(!card.includes('Recalculando'));
      assert(!card.includes('3–6 min'));
      const drawer = renderToStaticMarkup(<EtaDetails session={updated} />);
      assert(drawer.includes('3 (mínimo: 8)'));
      assert(drawer.includes('O cálculo terminou'));
      assert(drawer.includes('estimativa anterior foi descartada'));
      assert(!drawer.includes('Lendo histórico'));
      assert.equal(
        etaLabel(visibleEta({ ...updated, status: 'completed' })),
        '—',
      );
      assert.equal(
        etaLabel(visibleEta({ ...updated, status: 'waiting' })),
        'Aguardando ação',
      );
    }
  }
});

test('initial history reading still displays a pending calculation', () => {
  const reading: CodexSession = {
    ...session,
    eta: {
      ...available,
      state: 'estimating',
      reason: 'reading-history',
      minRemainingSeconds: null,
      maxRemainingSeconds: null,
      medianRemainingSeconds: null,
      confidence: 'none',
    },
  };
  assert.equal(visibleEta(reading)!.state, 'estimating');
  assert.equal(etaLabel(visibleEta(reading)), 'Calculando…');
  const drawer = renderToStaticMarkup(<EtaDetails session={reading} />);
  assert(drawer.includes('Lendo histórico'));
  assert(!drawer.includes('Faltam exemplos após novo pedido'));
});

test('minute precision rounds outward and rejects invalid intervals without fake zero estimates', () => {
  assert.equal(
    etaLabel({
      ...available,
      minRemainingSeconds: 31,
      maxRemainingSeconds: 667,
    }),
    'Até 12 min',
  );
  assert.equal(
    etaLabel({
      ...available,
      minRemainingSeconds: 30,
      maxRemainingSeconds: 120,
    }),
    'Até 2 min',
  );
  assert.equal(
    etaLabel({
      ...available,
      minRemainingSeconds: 181,
      maxRemainingSeconds: 361,
    }),
    '3–7 min',
  );
  assert.equal(
    etaLabel({ ...available, minRemainingSeconds: 5, maxRemainingSeconds: 75 }),
    'Até 2 min',
  );
  for (const invalid of [
    { minRemainingSeconds: NaN },
    { maxRemainingSeconds: Infinity },
    { minRemainingSeconds: -1 },
    { minRemainingSeconds: 500, maxRemainingSeconds: 100 },
  ])
    assert.equal(etaLabel({ ...available, ...invalid }), 'Indisponível');
});

test('the main ETA uses the median while keeping the full range, uncertainty and old-backend fallback', () => {
  const median = {
    ...available,
    minRemainingSeconds: 20,
    maxRemainingSeconds: 1560,
    medianRemainingSeconds: 180,
    method: 'conditional-empirical-v2-median',
  };
  assert.equal(etaLabel(median), '≈ 3 min');
  assert.equal(etaRangeLabel(median), 'Até 26 min');
  const compact = renderToStaticMarkup(
    <EtaDisplay session={{ ...session, eta: median }} />,
  );
  assert(compact.includes('≈ 3 min'));
  assert(compact.includes('Faixa histórica: Até 26 min'));
  assert(compact.includes('Confiança baixa'));
  const details = renderToStaticMarkup(
    <EtaDetails session={{ ...session, eta: median }} />,
  );
  assert(details.includes('Faixa de tempo restante'));
  assert(details.includes('Até 26 min'));
  assert(details.includes('mediana como estimativa central'));
  for (const status of ['unknown', 'waiting', 'completed'] as const) {
    const hidden = visibleEta({ ...session, status, eta: median });
    assert.equal(hidden!.medianRemainingSeconds, null);
    assert(
      !renderToStaticMarkup(
        <EtaDisplay session={{ ...session, status, eta: median }} />,
      ).includes('≈ 3 min'),
    );
  }
  for (const invalid of [NaN, Infinity, -1, 2000])
    assert.equal(
      etaLabel({ ...median, medianRemainingSeconds: invalid }),
      'Até 26 min',
    );
  assert.equal(
    etaLabel({ ...median, medianRemainingSeconds: 59 }),
    'Menos de 1 min',
  );
  assert.equal(etaLabel(available), '3–6 min');
});

test('drawer explains low confidence using same-cohort online quality, including unmeasured quality', () => {
  const diagnosed: CodexSession = {
    ...session,
    eta: {
      ...available,
      diagnostics: {
        evaluatedTasks: 7,
        coverage: 0.619,
        meanAbsoluteErrorSeconds: 501,
        meanRelativeError: 7.68,
        limitations: ['few-evaluations', 'low-coverage', 'high-error'],
      },
    },
  };
  const details = renderToStaticMarkup(<EtaDetails session={diagnosed} />);
  const compact = renderToStaticMarkup(<EtaDisplay session={diagnosed} />);
  assert(details.includes('Qualidade medida nesta fonte e modelo'));
  assert(details.includes('62%'));
  assert(details.includes('≈ 8 min'));
  assert(details.includes('Menos de 10 tarefas'));
  assert(details.includes('supera o limite de 60%'));
  assert(details.includes('independente do prazo informado pelo agente'));
  assert(compact.includes('Menos de 10 tarefas'));
  const unmeasured = renderToStaticMarkup(
    <EtaDetails
      session={{
        ...session,
        eta: {
          ...available,
          diagnostics: {
            evaluatedTasks: 0,
            coverage: null,
            meanAbsoluteErrorSeconds: null,
            meanRelativeError: null,
            limitations: ['few-evaluations', 'unmeasured-quality'],
          },
        },
      }}
    />,
  );
  assert.equal(unmeasured.match(/Ainda não medido/g)?.length, 2);
  const disconnected = renderToStaticMarkup(
    <EtaDetails session={{ ...diagnosed, status: 'unknown' }} />,
  );
  assert(!disconnected.includes('62%'));
  assert(!disconnected.includes('≈ 8 min'));
});

test('compact reliability distinguishes unvalidated medians from measured poor accuracy without raising confidence', () => {
  const diagnosed: EtaPrediction = {
    ...available,
    medianRemainingSeconds: 240,
    diagnostics: {
      evaluatedTasks: 16,
      coverage: 0.7,
      meanAbsoluteErrorSeconds: 450,
      meanRelativeError: 6,
      limitations: [
        'high-error',
        'few-median-evaluations',
        'high-median-error',
      ],
      median: {
        evaluatedTasks: 1,
        meanAbsoluteErrorSeconds: 341,
        meanRelativeError: 5.7,
      },
    },
  };
  assert.equal(confidenceSummary(diagnosed), 'Em validação · 1 avaliação');
  assert.equal(diagnosed.confidence, 'low');
  const markup = renderToStaticMarkup(
    <EtaDisplay session={{ ...session, eta: diagnosed }} />,
  );
  assert(markup.includes('Em validação · 1 avaliação'));
  assert(markup.includes('confiança baixa'));
  const validated = {
    ...diagnosed,
    diagnostics: {
      ...diagnosed.diagnostics!,
      median: { ...diagnosed.diagnostics!.median!, evaluatedTasks: 12 },
    },
  };
  assert(confidenceSummary(validated).startsWith('Baixa precisão · erro'));
  assert.equal(
    confidenceSummary({ ...validated, confidence: 'medium' }),
    'Confiança média',
  );
  assert.equal(
    confidenceSummary({
      ...diagnosed,
      diagnostics: {
        ...diagnosed.diagnostics!,
        median: { ...diagnosed.diagnostics!.median!, evaluatedTasks: 0 },
      },
    }),
    'Ainda não validado',
  );
});
