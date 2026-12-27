import type {
  CodexSession,
  EtaHealth,
  EtaPrediction,
  TaskObservation,
} from '@codex-monitor/shared';
import type { HistoryStore } from './history.js';
import { statisticalRecord } from './history.js';
import { activeSeconds, validObservation } from './features.js';
import { abstain, estimate } from './estimate.js';
import { shadowEstimates } from './experiment.js';

export { SqliteHistory } from './history.js';
export type { HistoryStore } from './history.js';

/** Unavailable evaluation fields never masquerade as zero error/perfect coverage. */
export function emptyHealth(state: EtaHealth['state']): EtaHealth {
  return {
    state,
    executions: 0,
    eligible: 0,
    evaluatedTasks: 0,
    evaluatedPredictions: 0,
    meanAbsoluteErrorSeconds: null,
    coverage: null,
    meanRelativeError: null,
    median: {
      evaluatedTasks: 0,
      meanAbsoluteErrorSeconds: null,
      meanRelativeError: null,
    },
  };
}

/** Optional statistical estimator with bounded in-memory caches and graceful storage failure. */
export class EtaEngine {
  private history: TaskObservation[] = [];
  private health: EtaHealth;
  private readonly cache = new Map<
    string,
    { prediction: EtaPrediction; scope: string; age: number }
  >();
  private readonly quality = new Map<string, EtaHealth>();
  private readonly recorded = new Map<string, string>();

  /** Load an injected local store; null explicitly disables estimation. */
  constructor(
    private readonly store: HistoryStore | null,
    unavailable = false,
  ) {
    this.health = emptyHealth(
      unavailable ? 'unavailable' : store ? 'ready' : 'disabled',
    );
    if (store) {
      try {
        this.history = store.load();
        // Replay of retained identical metadata must not repeat SQLite writes and global scoring.
        for (const task of this.history)
          this.recorded.set(task.id, JSON.stringify(statisticalRecord(task)));
        this.health = store.metrics();
      } catch {
        this.fail();
      }
    }
  }

  /** Persist changed terminal metadata; skip identical persisted replay, including after restart. */
  ingest(task: TaskObservation): void {
    if (
      !this.store ||
      this.health.state !== 'ready' ||
      !task.endedAt ||
      !validObservation(task)
    )
      return;
    const signature = JSON.stringify(statisticalRecord(task));
    if (this.recorded.get(task.id) === signature) return;
    try {
      this.store.save(task);
      this.recorded.set(task.id, signature);
      if (this.recorded.size > 5000)
        this.recorded.delete(this.recorded.keys().next().value!);
      this.history = this.history.filter((item) => item.id !== task.id);
      this.history.push(structuredClone(task));
      this.history.sort((a, b) =>
        (b.endedAt ?? '').localeCompare(a.endedAt ?? ''),
      );
      this.history = this.history.slice(0, 5000);
      this.health = this.store.metrics();
      this.quality.clear();
      this.cache.delete(task.id);
    } catch {
      this.fail();
    }
  }

  /** Predict only the current verified turn; cache at most 512 active predictions. */
  predict(
    session: CodexSession,
    task: TaskObservation | null,
    now = Date.now(),
  ): EtaPrediction {
    if (!session.historyComplete)
      return abstain('estimating', 'reading-history', now);
    if (session.status === 'waiting') return abstain('waiting', null, now);
    if (session.status === 'completed') return abstain('completed', null, now);
    if (session.status !== 'running')
      return abstain('unavailable', 'not-running', now);
    if (this.health.state !== 'ready')
      return abstain(
        'unavailable',
        this.health.state === 'disabled' ? 'disabled' : 'history-unavailable',
        now,
      );
    if (
      !task ||
      task.outcome !== 'running' ||
      task.turnId !== session.latestTurn?.id ||
      task.startedAt !== session.latestTurn.startedAt ||
      task.waitingSince
    )
      return abstain('unavailable', 'ambiguous-task', now);
    const qualityKey = JSON.stringify([task.model, task.source]);
    let quality = this.quality.get(qualityKey);
    if (!quality) {
      try {
        quality = this.store!.metrics({
          model: task.model,
          source: task.source,
        });
      } catch {
        this.fail();
        return abstain('unavailable', 'history-unavailable', now);
      }
      this.quality.set(qualityKey, quality);
      if (this.quality.size > 64)
        this.quality.delete(this.quality.keys().next().value!);
    }
    const previous = this.cache.get(task.id);
    const age = activeSeconds(task, now);
    const scope = JSON.stringify({
      requestCount: task.requestCount,
      operations: task.operations,
      errors: task.errors,
      plan: task.plan,
      waits: task.waitSeconds,
      model: task.model,
      reliable: task.reliable,
      samples: this.history.length,
    });
    if (
      previous &&
      previous.scope === scope &&
      now - Date.parse(previous.prediction.estimatedAt) < 10000
    )
      return structuredClone(previous.prediction);
    // Resumed waits, new plans, operations and errors can increase the prediction immediately.
    const prediction = estimate(
      task,
      this.history,
      quality,
      now,
      previous?.scope === scope && age >= (previous?.age ?? 0)
        ? previous.prediction
        : null,
    );
    try {
      this.store?.record(
        task,
        prediction,
        age,
        prediction.state === 'available'
          ? shadowEstimates(task, this.history, age, now)
          : null,
      );
    } catch {
      this.fail();
      return abstain('unavailable', 'history-unavailable', now);
    }
    this.cache.set(task.id, { prediction, scope, age });
    if (this.cache.size > 512)
      this.cache.delete(this.cache.keys().next().value!);
    return structuredClone(prediction);
  }

  /** Return detached estimator diagnostics, independently from reader health. */
  status(): EtaHealth {
    return structuredClone(this.health);
  }

  /** Gracefully close statistics while leaving original Codex data untouched. */
  close(): void {
    try {
      this.store?.close();
    } catch {
      /* Shutdown remains best effort. */
    }
  }

  /** Storage errors disable only ETA, preventing repeated failing IO on the hot path. */
  private fail(): void {
    this.health = { ...this.health, state: 'unavailable' };
    this.cache.clear();
    this.quality.clear();
  }
}
