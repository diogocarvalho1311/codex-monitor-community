import { digest, object, timestamp } from './record-utils.js';
import { createTaskTracker, trackRecord } from './task-indicators.js';
import type { TaskTracker } from './task-indicators.js';
import {
  createInputTracker,
  clearInputRequests,
  trackInputRequests,
  pendingInput,
  isInputReply,
} from './input-requests.js';
import type { InputTracker } from './input-requests.js';
import { createActivityTracker, trackActivity } from './observed-activity.js';
import type { ActivityTracker } from './observed-activity.js';
import type { TaskObservation } from '@codex-monitor/shared';
import { basename, win32 } from 'node:path';
import type {
  CodexSession,
  SessionEvent,
  SessionStatus,
} from '@codex-monitor/shared';

/** Bounded reducer state; never retains an entire transcript or raw path. */
export interface SessionState {
  /** Sanitized public summary. */
  session: CodexSession;
  /** Recent lifecycle evidence only. */
  events: SessionEvent[];
  /** Last execution signal, used to expire stale live claims. */
  executionAt: string | null;
  /** Upstream ID of a pending input request. */
  pendingCall: string | null;
  /** Independent metadata reducer for per-turn statistics. */
  tracker: TaskTracker;
  /** Bounded started-turn identities distinguish delayed records from a new request. */
  knownTurns: Set<string>;
  /** Separate bounded input identities; never included in statistical persistence. */
  inputs: InputTracker;
  /** Only the most recent tool category and a hashed completion identity. */
  activity: ActivityTracker;
  /** One sanitized request retained only to describe a turn started by a UI answer. */
  lastPrompt: string | null;
}

/** Bound prompt text and redact common private paths/credentials before retention. */
export function sanitizeText(value: string): string {
  return value
    .replace(/\/(?:Users|home)\/[^\s<>"'`]+/g, '[caminho local]')
    .replace(/[A-Za-z]:\\Users\\[^\s<>"'`]+/g, '[caminho local]')
    .replace(
      /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b/g,
      '[credencial omitida]',
    )
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[credencial omitida]@')
    .replace(
      /\b(api[_-]?key|token|password|secret)\s*[:=]\s*["']?[^\s"',;]+/gi,
      '$1=[omitido]',
    )
    .slice(0, 2000);
}

/** Extract the request after the known IDE wrapper before truncation; never read referenced files. */
function promptText(value: unknown): string | null {
  const context =
    /^(?:<environment_context>|<user_instructions>|<external_codex_apps_|<send_user_message_question_reply>|# AGENTS\.md instructions|<permissions instructions|<INSTRUCTIONS>)/;
  const parts =
    typeof value === 'string'
      ? [value]
      : Array.isArray(value)
        ? value
            .map((part) => object(part).text)
            .filter((part): part is string => typeof part === 'string')
        : [];
  const text = parts.filter((part) => !context.test(part.trim())).join('\n');
  let clean = text.trim();
  if (/^# Context from my IDE setup:[ \t]*(?:\r?\n|$)/.test(clean)) {
    const request = /^## My request:[ \t]*/m.exec(clean);
    // A context-only message must not replace the last actual request.
    if (!request) return null;
    clean = clean.slice(request.index + request[0].length).trim();
  }
  if (!clean) return null;
  return sanitizeText(clean);
}

/** Initialize without asserting that an existing conversation has a live task. */
export function createState(fileIdentity: string): SessionState {
  return {
    session: {
      id: `file-${digest(fileIdentity)}`,
      project: null,
      source: 'unknown',
      createdAt: null,
      lastActivityAt: null,
      latestTurn: null,
      status: 'unknown',
      statusReason: 'missing-metadata',
      historyComplete: false,
    },
    events: [],
    executionAt: null,
    pendingCall: null,
    tracker: createTaskTracker(),
    knownTurns: new Set(),
    inputs: createInputTracker(),
    activity: createActivityTracker(),
    lastPrompt: null,
  };
}

/** Reduce one complete record; unknown events cannot fabricate transitions. */
function applySessionRecord(
  state: SessionState,
  raw: unknown,
  position: number,
): void {
  const record = object(raw);
  const data = object(record.payload);
  const at = timestamp(record.timestamp);
  const session = state.session;
  if (at && (!session.lastActivityAt || at > session.lastActivityAt))
    session.lastActivityAt = at;

  if (record.type === 'session_meta') {
    const id = data.id ?? data.session_id;
    if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id))
      session.id = id;
    session.createdAt = timestamp(data.timestamp) ?? at ?? session.createdAt;
    session.source =
      data.source === 'vscode'
        ? 'vscode'
        : data.source === 'cli'
          ? 'cli'
          : object(data.source).subagent
            ? 'subagent'
            : 'unknown';
    if (session.statusReason === 'missing-metadata') {
      session.status = 'idle';
      session.statusReason = 'metadata-only';
    }
  }
  // A tagged context from an older turn must not rename the current project.
  if (
    record.type === 'turn_context' &&
    typeof data.turn_id === 'string' &&
    session.latestTurn?.startedAt &&
    data.turn_id !== session.latestTurn.id &&
    (state.knownTurns.has(data.turn_id) || !session.latestTurn.endedAt)
  )
    return;
  if (
    (record.type === 'session_meta' || record.type === 'turn_context') &&
    typeof data.cwd === 'string' &&
    data.cwd
  ) {
    const name = basename(data.cwd.replace(/\/$/, ''));
    const label = data.cwd.includes('\\') ? win32.basename(data.cwd) : name;
    session.project = {
      id: digest(data.cwd),
      name: sanitizeText(label),
      directory: `…/${sanitizeText(label)}`,
    };
  }

  const kind = record.type === 'event_msg' ? data.type : null;
  const eventTurn = typeof data.turn_id === 'string' ? data.turn_id : null;
  const isOtherTurn =
    eventTurn &&
    session.latestTurn &&
    session.latestTurn.startedAt &&
    eventTurn !== session.latestTurn.id;

  /** Retain normalized evidence only, capped to the 30 most recent transitions. */
  function evidence(
    next: SessionStatus,
    reason: string,
    event: SessionEvent['kind'],
  ) {
    session.status = next;
    session.statusReason = reason;
    state.events.push({
      id: digest(`${session.id}:${position}:${event}`),
      at,
      kind: event,
    });
    if (state.events.length > 30) state.events.shift();
  }

  if (kind === 'task_started' || kind === 'turn_started') {
    const id = eventTurn ?? `turn-${digest(`${session.id}:${position}`)}`;
    const current = session.latestTurn;
    const startedAt = timestamp(data.started_at) ?? at;
    // Replayed starts cannot revive a completed turn or rewind the latest request.
    if (
      state.knownTurns.has(id) ||
      (current?.startedAt && startedAt && startedAt < current.startedAt)
    )
      return;
    state.knownTurns.add(id);
    if (state.knownTurns.size > 8192)
      state.knownTurns.delete(state.knownTurns.values().next().value!);

    if (session.latestTurn?.id !== id) {
      const previous = session.latestTurn;
      const nearRequest =
        previous?.requestedAt &&
        at &&
        Math.abs(Date.parse(at) - Date.parse(previous.requestedAt)) < 10000 &&
        !previous.startedAt;
      session.latestTurn = {
        id,
        prompt: nearRequest ? previous.prompt : null,
        requestedAt: nearRequest ? previous.requestedAt : null,
        startedAt: timestamp(data.started_at) ?? at,
        endedAt: null,
        requestCount: nearRequest ? (previous.requestCount ?? 1) : 0,
      };
    }
    state.pendingCall = null;
    clearInputRequests(state.inputs);
    delete session.pendingInput;
    state.executionAt = at;
    evidence(
      at ? 'running' : 'unknown',
      at ? 'explicit-start' : 'missing-timestamp',
      'started',
    );
    return;
  }

  if (isOtherTurn && state.knownTurns.has(eventTurn!)) return;

  if (
    !isOtherTurn &&
    (!at ||
      !session.latestTurn?.startedAt ||
      at >= session.latestTurn.startedAt)
  ) {
    trackActivity(state.activity, raw);
    if (state.activity.current)
      session.observedActivity = { ...state.activity.current };
    trackInputRequests(state.inputs, raw);
    const input = pendingInput(state.inputs);
    if (input) session.pendingInput = input;
    else delete session.pendingInput;
  }

  let userContent: unknown = null;
  const item = kind === 'item_completed' ? object(data.item) : {};
  if (kind === 'user_message') userContent = data.message;
  else if (item.type === 'UserMessage' || item.type === 'user_message')
    userContent = item.content;
  else if (
    record.type === 'response_item' &&
    data.type === 'message' &&
    data.role === 'user'
  )
    userContent = data.content;
  const prompt = promptText(userContent);
  if (
    isInputReply(userContent) &&
    session.latestTurn &&
    !session.latestTurn.prompt
  ) {
    session.latestTurn.prompt = state.lastPrompt;
  }
  if (prompt) {
    const previous = session.latestTurn;
    // A tagged message belonging to a closed execution is a delayed replay.
    if (previous?.endedAt && eventTurn === previous.id) return;
    state.lastPrompt = prompt;
    const duplicate =
      previous?.prompt === prompt &&
      previous.requestedAt &&
      at &&
      Math.abs(Date.parse(at) - Date.parse(previous.requestedAt)) < 1000;
    if (!duplicate) {
      if (!previous || previous.endedAt) {
        session.latestTurn = {
          id: `request-${digest(`${session.id}:${position}`)}`,
          prompt,
          requestedAt: at,
          startedAt: null,
          endedAt: null,
          requestCount: 1,
        };
        session.status = 'unknown';
        session.statusReason = 'request-without-start';
      } else {
        previous.requestCount =
          (previous.requestCount ?? (previous.prompt ? 1 : 0)) + 1;
        previous.prompt = prompt;
        previous.requestedAt = at;
      }
    }
    return;
  }

  if (isOtherTurn) return;

  if (kind === 'task_complete' || kind === 'turn_complete') {
    if (!session.latestTurn)
      session.latestTurn = {
        id: eventTurn ?? `turn-${digest(`${session.id}:${position}`)}`,
        prompt: null,
        requestedAt: null,
        startedAt: timestamp(data.started_at),
        endedAt: null,
      };
    if (!session.latestTurn.startedAt && eventTurn)
      session.latestTurn.id = eventTurn;
    session.latestTurn.endedAt = timestamp(data.completed_at) ?? at;
    state.pendingCall = null;
    evidence('completed', 'explicit-completion', 'completed');
    return;
  }
  if (kind === 'error' && data.will_retry !== true) {
    if (session.latestTurn) session.latestTurn.endedAt = at;
    state.pendingCall = null;
    evidence('error', 'explicit-error', 'error');
    return;
  }
  if (
    kind === 'turn_aborted' ||
    kind === 'shutdown_complete' ||
    kind === 'session_end'
  ) {
    if (session.latestTurn && !session.latestTurn.endedAt) {
      session.latestTurn.endedAt = at;
      evidence('unknown', 'interrupted-without-completion', 'interrupted');
    }
    state.pendingCall = null;
    return;
  }

  if (
    [
      'exec_approval_request',
      'apply_patch_approval_request',
      'request_user_input',
      'request_permissions',
    ].includes(String(kind))
  ) {
    state.pendingCall =
      typeof data.call_id === 'string'
        ? data.call_id
        : typeof data.id === 'string'
          ? data.id
          : null;
    state.executionAt = at;
    evidence(
      at ? 'waiting' : 'unknown',
      at ? 'explicit-user-action-request' : 'missing-timestamp',
      'waiting',
    );
    return;
  }
  const toolCall =
    record.type === 'response_item' &&
    (data.type === 'function_call' || data.type === 'custom_tool_call');
  if (
    toolCall &&
    typeof data.name === 'string' &&
    /^(?:functions\.)?request_user_input$/.test(data.name)
  ) {
    state.pendingCall = typeof data.call_id === 'string' ? data.call_id : null;
    state.executionAt = at;
    evidence(at ? 'waiting' : 'unknown', 'explicit-user-input-tool', 'waiting');
    return;
  }
  const output =
    record.type === 'response_item' &&
    (data.type === 'function_call_output' ||
      data.type === 'custom_tool_call_output');
  if (output && state.pendingCall && data.call_id === state.pendingCall) {
    state.pendingCall = null;
    state.executionAt = at;
    evidence(
      session.latestTurn?.startedAt && at ? 'running' : 'unknown',
      'explicit-input-response',
      'resumed',
    );
    return;
  }
  if (
    ['exec_command_begin', 'patch_apply_begin'].includes(String(kind)) &&
    state.pendingCall &&
    data.call_id === state.pendingCall
  ) {
    state.pendingCall = null;
    state.executionAt = at;
    evidence(
      session.latestTurn?.startedAt && at ? 'running' : 'unknown',
      'explicit-input-response',
      'resumed',
    );
    return;
  }

  const execution =
    [
      'agent_message',
      'agent_message_delta',
      'token_count',
      'exec_command_begin',
      'exec_command_end',
      'patch_apply_begin',
      'patch_apply_end',
      'mcp_tool_call_end',
      'web_search_end',
    ].includes(String(kind)) ||
    (kind === 'item_completed' &&
      typeof item.type === 'string' &&
      item.type !== 'UserMessage') ||
    (record.type === 'response_item' &&
      (data.role === 'assistant' || toolCall));
  if (execution && session.status === 'running' && at) state.executionAt = at;
  if (execution && !session.latestTurn) {
    session.status = 'unknown';
    session.statusReason = 'activity-without-start';
  }
  if (
    (item.type === 'CommandExecution' &&
      typeof item.exit_code === 'number' &&
      item.exit_code !== 0) ||
    (kind === 'patch_apply_end' && data.success === false)
  ) {
    state.events.push({
      id: digest(`${session.id}:${position}:tool-error`),
      at,
      kind: 'tool-error',
    });
    if (state.events.length > 30) state.events.shift();
  }
}

/** Derive a conservative view without erasing upstream evidence. */
export function publicSession(
  state: SessionState,
  now: number,
  staleAfterMs: number,
): CodexSession {
  const result = structuredClone(state.session);
  if (!result.historyComplete) {
    result.status = 'unknown';
    result.statusReason = 'reading-history';
    result.latestTurn = null;
    delete result.pendingInput;
    delete result.observedActivity;
  } else if (
    (result.status === 'running' || result.status === 'waiting') &&
    (!state.executionAt ||
      now - Date.parse(state.executionAt) > staleAfterMs ||
      Date.parse(state.executionAt) > now + 60000)
  ) {
    result.status = 'unknown';
    result.statusReason = 'stale-execution-evidence';
  }
  if (
    result.pendingInput &&
    Date.parse(result.pendingInput.requestedAt) > now + 60000
  )
    delete result.pendingInput;
  return result;
}

/** Reduce the public classifier and independent statistical metadata in one read pass. */
export function applyRecord(
  state: SessionState,
  raw: unknown,
  position: number,
): TaskObservation | null {
  applySessionRecord(state, raw, position);
  const record = object(raw);
  const data = object(record.payload);
  // A start rejected by the public chronology must not supersede statistical tracking.
  if (
    record.type === 'event_msg' &&
    (data.type === 'task_started' || data.type === 'turn_started') &&
    typeof data.turn_id === 'string' &&
    data.turn_id !== state.session.latestTurn?.id
  )
    return null;
  return trackRecord(state.tracker, raw, state.session);
}
