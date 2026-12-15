import type {
  EtaHealth,
  EtaConfidenceLimitation,
  EtaPrediction,
  TaskObservation,
} from '@codex-monitor/shared';
import { assessConfidence } from './confidence.js';
import { comparableHistory } from './similarity.js';
import { activeSeconds, validObservation } from './features.js';

/** Interpolated empirical quantile of an already sorted finite sample. */
export function quantile(sorted: number[], probability: number): number {
  const index = (sorted.length - 1) * probability;
  const low = Math.floor(index),
    fraction = index - low;
  return (
    sorted[low]! +
    (sorted[Math.min(low + 1, sorted.length - 1)]! - sorted[low]!) * fraction
  );
}

/** Safe non-numeric prediction; no zero/mean substitute is introduced. */
export function abstain(
  state: EtaPrediction['state'],
  reason: EtaPrediction['reason'],
  now: number,
  sampleSize = 0,
  comparableTasks?: number,
): EtaPrediction {
  return {
    state,
    reason,
    minRemainingSeconds: null,
    maxRemainingSeconds: null,
    medianRemainingSeconds: null,
    confidence: 'none',
    method: null,
    estimatedAt: new Date(now).toISOString(),
    sampleSize,
    ...(comparableTasks === undefined ? {} : { comparableTasks }),
  };
}

/** Estimate a conditional residual lifetime with optional supported landmark refinement. */
export function estimate(
  task: TaskObservation,
  history: TaskObservation[],
  metrics: EtaHealth,
  now: number,
  previous: EtaPrediction | null = null,
): EtaPrediction {
  if (
    !task.reliable ||
    !validObservation(task) ||
    Date.parse(task.startedAt) > now
  )
    return abstain('unavailable', 'ambiguous-task', now);
  const age = activeSeconds(task, now);
  const matches = comparableHistory(task, history, age, now);
  if (matches.residuals.length < 8)
    return abstain(
      (task.requestCount ?? 0) > 1 ? 'estimating' : 'unavailable',
      (task.requestCount ?? 0) > 1
        ? 'scope-changed'
        : matches.comparableTasks >= 8
          ? 'tail-without-support'
          : 'insufficient-history',
      now,
      matches.residuals.length,
      matches.comparableTasks,
    );
  // Poor measured coverage broadens subsequent empirical intervals; no fabricated margin.
  const wider =
    metrics.evaluatedTasks >= 10 &&
    metrics.coverage !== null &&
    metrics.coverage < 0.7;
  let min = quantile(matches.residuals, wider ? 0.05 : 0.1),
    max = quantile(matches.residuals, wider ? 0.95 : 0.9);
  // A long upper tail can pull the interval midpoint far above a typical remaining duration.
  const median = quantile(matches.residuals, 0.5);
  let stable = previous?.state === 'available';
  if (
    previous?.state === 'available' &&
    previous.minRemainingSeconds !== null &&
    previous.maxRemainingSeconds !== null
  ) {
    const delta = Math.max(0, (now - Date.parse(previous.estimatedAt)) / 1000);
    const oldMin = Math.max(0, previous.minRemainingSeconds - delta),
      oldMax = Math.max(0, previous.maxRemainingSeconds - delta);
    stable =
      Math.abs(min + max - (oldMin + oldMax)) /
        Math.max(120, oldMin + oldMax) <=
      0.5;
    // Convex smoothing is confined to supported residual bounds. Scope changes bypass it upstream.
    const lowerSupport = matches.residuals[0]!,
      upperSupport = matches.residuals.at(-1)!;
    min = Math.max(
      lowerSupport,
      Math.min(upperSupport, min * 0.65 + oldMin * 0.35),
    );
    max = Math.max(
      lowerSupport,
      Math.min(upperSupport, max * 0.65 + oldMax * 0.35),
    );
    // Keep the empirically observed median inside the published range after smoothing.
    min = Math.min(min, median);
    max = Math.max(max, median);
    const previousMedian = previous.medianRemainingSeconds;
    stable =
      stable &&
      previousMedian !== undefined &&
      previousMedian !== null &&
      Math.abs(median - Math.max(0, previousMedian - delta)) /
        Math.max(60, previousMedian - delta) <=
        0.5;
  }
  if (![min, max].every(Number.isFinite) || min < 0 || max < min)
    return abstain('unavailable', 'ambiguous-task', now);
  const reliability = assessConfidence(
    matches.residuals.length,
    matches.sameProject,
    task.model !== null,
    stable,
    metrics,
  );
  const medianQuality = metrics.median ?? {
    evaluatedTasks: 0,
    meanAbsoluteErrorSeconds: null,
    meanRelativeError: null,
  };
  const medianReliability = assessConfidence(
    matches.residuals.length,
    matches.sameProject,
    task.model !== null,
    stable,
    {
      ...metrics,
      evaluatedTasks: medianQuality.evaluatedTasks,
      meanRelativeError: medianQuality.meanRelativeError,
    },
  );
  const medianReasons: Partial<
    Record<EtaConfidenceLimitation, EtaConfidenceLimitation>
  > = {
    'few-evaluations': 'few-median-evaluations',
    'unmeasured-quality': 'unmeasured-median-quality',
    'high-error': 'high-median-error',
  };
  const limitations = [
    ...new Set([
      ...reliability.limitations,
      ...medianReliability.limitations.map(
        (reason) => medianReasons[reason] ?? reason,
      ),
      ...((task.requestCount ?? 0) > 1
        ? (['scope-change-unvalidated'] as const)
        : []),
    ]),
  ];
  return {
    state: 'available',
    minRemainingSeconds: min,
    maxRemainingSeconds: max,
    medianRemainingSeconds: median,
    confidence:
      (task.requestCount ?? 0) > 1 ||
      reliability.level === 'low' ||
      medianReliability.level === 'low'
        ? 'low'
        : reliability.level === 'high' && medianReliability.level === 'high'
          ? 'high'
          : 'medium',
    diagnostics: {
      evaluatedTasks: metrics.evaluatedTasks,
      coverage: metrics.coverage,
      meanAbsoluteErrorSeconds: metrics.meanAbsoluteErrorSeconds,
      meanRelativeError: metrics.meanRelativeError,
      limitations,
      median: { ...medianQuality },
    },
    method: `conditional-empirical-v2-median${wider ? '-wide' : ''}${matches.refinements.length ? '+' + matches.refinements.join('+') : ''}`,
    estimatedAt: new Date(now).toISOString(),
    sampleSize: matches.residuals.length,
    comparableTasks: matches.comparableTasks,
    reason: null,
  };
}
