/** Reliability tier of a remaining-time prediction, separate from execution status. */
export type EtaConfidence = 'high' | 'medium' | 'low' | 'none';
/** Lifecycle of the estimator, without changing the session classifier. */
export type EtaState =
  'estimating' | 'available' | 'waiting' | 'unavailable' | 'completed';
/** Explain abstention using stable, safe codes rather than raw errors. */
export type EtaReason =
  | 'insufficient-history'
  | 'tail-without-support'
  | 'ambiguous-task'
  | 'not-running'
  | 'history-unavailable'
  | 'disabled'
  | 'reading-history'
  | 'scope-changed'
  | null;

/** Evidence missing or insufficient for at least medium confidence. */
export type EtaConfidenceLimitation =
  | 'few-survivors'
  | 'unknown-model'
  | 'unstable-estimate'
  | 'few-evaluations'
  | 'unmeasured-quality'
  | 'low-coverage'
  | 'high-error'
  | 'few-median-evaluations'
  | 'unmeasured-median-quality'
  | 'high-median-error'
  | 'scope-change-unvalidated';

/** Quality of the median actually published online; old interval midpoints do not count. */
export interface EtaMedianEvaluation {
  /** Distinct completed tasks with previously recorded median predictions. */
  evaluatedTasks: number;
  /** Mean absolute median error in seconds, averaged equally per task. */
  meanAbsoluteErrorSeconds: number | null;
  /** Mean median error divided by max(actual remaining, 60 seconds), task weighted. */
  meanRelativeError: number | null;
}

/** Prospective challenger accuracy on exactly the same prediction points as the baseline. */
export interface EtaTrial {
  /** Fixed numeric method identifier; no prompt or command content. */
  method: 'p35' | 'p65' | 'recent32';
  /** Completed tasks with paired measurements, equally weighted per task. */
  evaluatedTasks: number;
  /** Baseline error on the paired subset only, in seconds. */
  baselineMaeSeconds: number | null;
  /** Challenger error on that exact subset, in seconds. */
  candidateMaeSeconds: number | null;
  /** Fraction of paired tasks where the challenger had strictly smaller error. */
  taskWinRate: number | null;
}

/** Continuous local experiment; candidates never silently replace the displayed estimate. */
export interface EtaExperiment {
  /** Completed tasks with an actual previously issued central estimate. */
  evaluatedTasks: number;
  /** Task-weighted error of each task's first recorded prediction, in seconds. */
  firstPredictionMaeSeconds: number | null;
  /** Task-weighted error of each task's last recorded prediction, in seconds. */
  lastPredictionMaeSeconds: number | null;
  /** Task-weighted fraction of central estimates within two minutes of the outcome. */
  withinTwoMinutes: number | null;
  /** Matched prospective results; missing candidate data never counts as zero error. */
  trials: EtaTrial[];
}

/** Online quality for this prediction's model and source, never global totals. */
export interface EtaDiagnostics {
  /** Distinct completed tasks evaluated using predictions actually issued online. */
  evaluatedTasks: number;
  /** Task-weighted fraction of actual remaining times inside published intervals. */
  coverage: number | null;
  /** Task-weighted absolute midpoint error in seconds; null means unmeasured. */
  meanAbsoluteErrorSeconds: number | null;
  /** Task-weighted normalized midpoint error; null means unmeasured. */
  meanRelativeError: number | null;
  /** All failed gates for medium confidence; empty for medium/high predictions. */
  limitations: EtaConfidenceLimitation[];
  /** Separate evaluation of the central estimate, absent in older backends. */
  median?: EtaMedianEvaluation;
}

/** Remaining active execution time, excluding known human waiting periods. */
export interface EtaPrediction {
  /** Whether a numeric estimate is supported. */
  state: EtaState;
  /** Lower remaining bound in seconds, not total duration. */
  minRemainingSeconds: number | null;
  /** Upper remaining bound in seconds. */
  maxRemainingSeconds: number | null;
  /** Conditional median of remaining seconds; optional for older backends, null when abstaining. */
  medianRemainingSeconds?: number | null;
  /** Evidence-based reliability tier. */
  confidence: EtaConfidence;
  /** Versioned statistical method, or null when no calculation was made. */
  method: string | null;
  /** Time the backend calculated this prediction. */
  estimatedAt: string;
  /** Number of comparable completed tasks still surviving the current age. */
  sampleSize: number;
  /** Eligible same-model/source historical tasks before conditioning on current age. */
  comparableTasks?: number;
  /** Optional calibration evidence explaining reliability without storing private content. */
  diagnostics?: EtaDiagnostics;
  /** Safe explanation of missing evidence. */
  reason: EtaReason;
}

/** Coarse technical operations; no command, arguments, file names or prompt text. */
export type OperationKind = 'command' | 'test' | 'edit' | 'search' | 'tool';
/** Counters accumulated within one turn, never across a conversation. */
export type OperationCounts = Record<OperationKind, number>;
/** Structured plan counters; step descriptions are discarded. */
export interface TaskPlan {
  /** Number of steps in the most recent structured plan. */
  total: number;
  /** Explicitly completed steps. */
  completed: number;
  /** Explicitly active steps. */
  inProgress: number;
  /** Explicitly pending steps. */
  pending: number;
  /** Monotonic revision, including edits to the plan's scope. */
  revision: number;
}
/** Metadata available at one instant; retained for comparison without future leakage. */
export interface TaskCheckpoint {
  /** Accepted requests known at this instant; absent means legacy metadata, never inferred from the final count. */
  requestCount?: number;
  /** Observed active execution age in seconds, after known waits. */
  activeSeconds: number;
  /** Operations observed up to this checkpoint. */
  operations: OperationCounts;
  /** Tool failures/retry signals observed up to this checkpoint. */
  errors: number;
  /** Plan state available then, never the final plan substituted retrospectively. */
  plan: TaskPlan | null;
}
/** Bounded metadata about one execution, suitable for local statistical storage. */
export interface TaskObservation {
  /** Accepted user requests in this execution; only the numeric count is persisted. */
  requestCount?: number;
  /** Hash of session identity, turn identity and explicit start. */
  id: string;
  /** Turn identity for matching the public current task; not persisted by the store. */
  turnId: string;
  /** Hash of project directory, never its path or name. */
  projectId: string | null;
  /** Model identifier observed in turn context, when available. */
  model: string | null;
  /** Surface category; separate workloads are not silently pooled. */
  source: 'vscode' | 'cli' | 'subagent' | 'unknown';
  /** Explicit UTC start of this turn. */
  startedAt: string;
  /** Explicit UTC terminal event, or null for an active turn. */
  endedAt: string | null;
  /** Most recent accepted event timestamp for this turn. */
  lastEventAt: string;
  /** Terminal tasks other than completed are retained only for diagnostics. */
  outcome: 'running' | 'completed' | 'error' | 'interrupted' | 'superseded';
  /** False for corrupt, reordered, missing-boundary or unbounded evidence. */
  reliable: boolean;
  /** Number of relevant accepted events. */
  eventCount: number;
  /** Technical operation counters, deduplicated by item/call ID. */
  operations: OperationCounts;
  /** Tool failures and explicit retry signals, not automatic task failures. */
  errors: number;
  /** Most recent structured plan counters. */
  plan: TaskPlan | null;
  /** Seconds of completed, matched waiting periods. */
  waitSeconds: number;
  /** UTC start of an open human wait, or null. */
  waitingSince: string | null;
  /** Bounded observations collected before completion. */
  checkpoints: TaskCheckpoint[];
}
/** Honest global diagnostics for the optional estimator and its online evaluation. */
export interface EtaHealth {
  /** Optional prospective testing, independent of classification and confidence gates. */
  experiment?: EtaExperiment;
  /** Storage/engine availability; main monitoring remains independent. */
  state: 'ready' | 'unavailable' | 'disabled';
  /** Total retained executions, including unsuitable terminal outcomes. */
  executions: number;
  /** Reliable completed executions eligible for training. */
  eligible: number;
  /** Distinct finished tasks with real prior online predictions. */
  evaluatedTasks: number;
  /** Number of evaluated predictions, bounded per task. */
  evaluatedPredictions: number;
  /** Mean absolute midpoint error in seconds, averaged equally per task. */
  meanAbsoluteErrorSeconds: number | null;
  /** Fraction of actual remaining times within intervals, averaged per task. */
  coverage: number | null;
  /** Mean normalized absolute error, averaged per task. */
  meanRelativeError: number | null;
  /** Quality of medians issued online, excluding legacy midpoint-only predictions. */
  median?: EtaMedianEvaluation;
}
