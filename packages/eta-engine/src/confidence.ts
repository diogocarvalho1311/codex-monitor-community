import type {
  EtaConfidence,
  EtaConfidenceLimitation,
  EtaHealth,
} from '@codex-monitor/shared';

/** Evidence gates; high confidence requires independent online outcomes, not event volume. */
export function assessConfidence(
  samples: number,
  sameProject: boolean,
  knownModel: boolean,
  stable: boolean,
  metrics: EtaHealth,
): { level: EtaConfidence; limitations: EtaConfidenceLimitation[] } {
  const limitations: EtaConfidenceLimitation[] = [];
  if (samples < 20) limitations.push('few-survivors');
  if (!knownModel) limitations.push('unknown-model');
  if (!stable) limitations.push('unstable-estimate');
  if (metrics.evaluatedTasks < 10) limitations.push('few-evaluations');
  if (metrics.coverage === null || metrics.meanRelativeError === null)
    limitations.push('unmeasured-quality');
  if (metrics.coverage !== null && metrics.coverage < 0.65)
    limitations.push('low-coverage');
  if (metrics.meanRelativeError !== null && metrics.meanRelativeError > 0.6)
    limitations.push('high-error');
  let level: EtaConfidence = samples < 8 ? 'none' : 'low';
  if (limitations.length === 0) {
    level = 'medium';
    if (
      samples >= 50 &&
      sameProject &&
      metrics.evaluatedTasks >= 30 &&
      metrics.coverage! >= 0.75 &&
      metrics.meanRelativeError! <= 0.3
    )
      level = 'high';
  }
  return { level, limitations };
}
