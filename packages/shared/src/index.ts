import type { EtaPrediction, EtaHealth } from './eta.js';

/** Conservative classification of the latest task, independent of chat existence. */
export type SessionStatus =
  'running' | 'waiting' | 'completed' | 'error' | 'idle' | 'unknown';

/** Confirmed human input without retaining its question or answer. */
export interface PendingInput {
  /** Number of unanswered question items or approvals. */
  count: number;
  /** Approval takes precedence if both kinds remain pending. */
  kind: 'question' | 'approval';
  /** Earliest confirmed request timestamp, independent of execution freshness. */
  requestedAt: string;
}

/** Latest tool activity without commands, arguments, outputs or plan descriptions. */
export interface ObservedActivity {
  /** Fixed category derived from a known structured tool name. */
  kind: 'reading' | 'searching' | 'command' | 'testing' | 'editing' | 'tool';
  /** UTC time of the latest matching start or completion. */
  at: string;
  /** Whether completion has actually been observed for this action. */
  phase: 'started' | 'finished';
}

/** Minimal project identity; full filesystem paths never cross the API boundary. */
export interface SessionProject {
  /** Hash of the original cwd, distinguishing projects with the same basename. */
  id: string;
  /** Human-readable basename from session metadata, never from a rollout filename. */
  name: string;
  /** Abbreviated directory label; the original path stays out of responses. */
  directory: string;
}

/** Latest task only; previous conversations are not retained by the monitor. */
export interface CodexTurn {
  /** Upstream turn ID when available, otherwise a deterministic local identifier. */
  id: string;
  /** Sanitized, bounded text; null for image-only or unavailable prompts. */
  prompt: string | null;
  /** UTC ISO-8601 timestamp of the latest user request, when recorded. */
  requestedAt: string | null;
  /** Explicit execution start; a user message alone does not establish this. */
  startedAt: string | null;
  /** Explicit task completion, failure or interruption timestamp. */
  endedAt: string | null;
  /** Accepted user requests in this execution; duplicates, IDE context and structured answers are excluded. */
  requestCount?: number;
}

/** Bounded self-report from Agent Status; never evidence of execution or completion. */
export interface AgentActivity {
  /** Provenance, independent of lifecycle and statistical ETA. */
  source: 'agent-status';
  /** Timestamp written by the reporting agent. */
  updatedAt: string;
  /** Temporal match with this task; old reports cannot claim current work. */
  freshness: 'current' | 'stale' | 'previous-task';
  /** Agent's claimed state; never changes the monitor classification. */
  reportedState: 'working' | 'idle' | 'waiting' | 'done';
  /** Sanitized work summary; freshness identifies reports preceding this task. */
  task: string | null;
  /** Up to eight reported remaining items, not proof of the item executing now. */
  items: string[];
  /** Remaining item count, or null when unavailable. */
  itemsLeft: number | null;
  /** Agent's human-readable ETA, separate from the statistical ETA. */
  eta: string | null;
  /** Sanitized blocker reported by the agent. */
  blocker: string | null;
  /** Up to three sanitized notes; referenced files are never opened. */
  notes: string[];
}

/** Normalized public summary, decoupled from the upstream JSONL schema. */
export interface CodexSession {
  /** Stable metadata ID; a path hash is used if metadata is missing. */
  id: string;
  /** Optional sanitized chat name from the local index; never inferred from prompts. */
  title?: string;
  /** Null when metadata does not establish a project. */
  project: SessionProject | null;
  /** Source category; never includes raw upstream metadata. */
  source: 'vscode' | 'cli' | 'subagent' | 'unknown';
  /** Timestamp of session creation, independent of the latest task. */
  createdAt: string | null;
  /** Latest valid record timestamp, not filesystem modification time. */
  lastActivityAt: string | null;
  /** Latest task information; absent for a metadata-only file. */
  latestTurn: CodexTurn | null;
  /** Evidence-based status of the latest task. */
  status: SessionStatus;
  /** Machine-readable explanation for the classification. */
  statusReason: string;
  /** Whether all bytes present at the last read were processed. */
  historyComplete: boolean;
  /** Optional backend ETA enrichment; the reader and original classifier remain independent. */
  eta?: EtaPrediction;
  /** Optional local self-report; absent reports never affect monitoring. */
  activity?: AgentActivity;
  /** Explicit unanswered input; asynchronous questions do not pause execution or ETA. */
  pendingInput?: PendingInput;
  /** Last observed action, independently labeled when it belongs to an earlier task. */
  observedActivity?: ObservedActivity;
}

/** Lifecycle evidence with no tool arguments, outputs or raw payloads. */
export interface SessionEvent {
  /** Deterministic ID derived from session identity and byte position. */
  id: string;
  /** UTC timestamp; null for missing or invalid upstream timestamps. */
  at: string | null;
  /** Normalized category, never arbitrary transcript text. */
  kind:
    | 'started'
    | 'completed'
    | 'error'
    | 'waiting'
    | 'resumed'
    | 'interrupted'
    | 'tool-error';
}

/** Detail endpoint adds evidence, not conversation history. */
export interface SessionDetails extends CodexSession {
  /** At most 30 recent normalized lifecycle events. */
  events: SessionEvent[];
}

/** Discovery and processing health, without local paths or raw errors. */
export interface MonitorHealth {
  /** An unavailable directory is distinct from an available but empty one. */
  state:
    | 'initializing'
    | 'watching'
    | 'polling'
    | 'unavailable'
    | 'degraded'
    | 'stopped';
  /** Safe category suitable for presentation. */
  issue: 'directory-unavailable' | 'read-failed' | 'invalid-records' | null;
  /** UTC time of the latest completed scan. */
  lastScanAt: string | null;
  /** Discovered regular JSONL files. */
  files: number;
  /** Malformed complete lines skipped without stopping other records. */
  invalidLines: number;
  /** Lines exceeding the bounded parser limit. */
  oversizedLines: number;
  /** Cumulative bytes read since this process started. */
  bytesRead: number;
  /** Inactivity duration in milliseconds before live evidence expires. */
  staleAfterMs: number;
}

/** Full snapshot used by HTTP and SSE reconnects. */
export interface MonitorSnapshot {
  /** Process-local revision; reconnects always receive a fresh snapshot. */
  revision: number;
  /** Current monitor availability and diagnostics. */
  health: MonitorHealth;
  /** Public summaries of discovered sessions. */
  sessions: CodexSession[];
  /** Optional estimator diagnostics, independent from reader health. */
  eta?: EtaHealth;
}

/** HTTP liveness is independent of session monitoring availability. */
export interface HealthResponse {
  /** The HTTP process is responding. */
  status: 'ok';
  /** Stable service identifier. */
  service: 'codex-monitor';
  /** Actual state of discovery and processing. */
  monitor: MonitorHealth;
  /** Optional estimator diagnostics; its failure does not make HTTP unhealthy. */
  eta?: EtaHealth;
}

export type {
  EtaExperiment,
  EtaTrial,
  EtaConfidence,
  EtaConfidenceLimitation,
  EtaDiagnostics,
  EtaMedianEvaluation,
  EtaState,
  EtaReason,
  EtaPrediction,
  EtaHealth,
  OperationKind,
  OperationCounts,
  TaskPlan,
  TaskCheckpoint,
  TaskObservation,
} from './eta.js';
