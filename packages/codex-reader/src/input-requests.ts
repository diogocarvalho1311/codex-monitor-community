import type { PendingInput } from '@codex-monitor/shared';
import { digest, object, timestamp } from './record-utils.js';

interface RequestEntry {
  at: string;
  asynchronous: boolean;
  accepted: boolean;
  kind: 'question' | 'approval';
  remaining: Set<number>;
}

/** Bounded private identities; no question text, answers or tool output is retained. */
export interface InputTracker {
  /** At most 32 current requests, indexed by hashed upstream call identity. */
  requests: Map<string, RequestEntry>;
  /** Bounded deduplication prevents a replayed question from reappearing. */
  seen: Set<string>;
}

/** Initialize a separate attention reducer without changing execution or ETA state. */
export function createInputTracker(): InputTracker {
  return { requests: new Map(), seen: new Set() };
}

/** Discard requests superseded by a confirmed new task or interruption. */
export function clearInputRequests(tracker: InputTracker): void {
  tracker.requests.clear();
  tracker.seen.clear();
}

/** Decode only small protocol objects, discarding their contents after inspection. */
function decoded(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (value.length > 65536) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Recognize the exact standalone UI reply envelope, never instructions inside ordinary prose. */
function replyItems(value: unknown): unknown[] {
  const parts =
    typeof value === 'string'
      ? [value]
      : Array.isArray(value)
        ? value.map((part) => object(part).text)
        : [];
  for (const text of parts) {
    if (typeof text !== 'string' || text.length > 65536) continue;
    const match =
      /^\s*<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>\s*$/.exec(
        text,
      );
    if (!match) continue;
    const entries = decoded(match[1]);
    if (Array.isArray(entries) && entries.length <= 32) return entries;
  }
  return [];
}

/** Identify a bounded protocol reply so it cannot replace the last readable request. */
export function isInputReply(value: unknown): boolean {
  return replyItems(value).length > 0;
}

/** Match explicit calls, accepted async publications and their exact answer identities. */
export function trackInputRequests(tracker: InputTracker, raw: unknown): void {
  const record = object(raw),
    data = object(record.payload),
    at = timestamp(record.timestamp);
  if (!at) return;
  const kind = record.type === 'event_msg' ? data.type : null;
  if (
    ['turn_aborted', 'shutdown_complete', 'session_end'].includes(
      String(kind),
    ) ||
    (kind === 'error' && data.will_retry !== true)
  ) {
    clearInputRequests(tracker);
    return;
  }
  if (kind === 'task_complete' || kind === 'turn_complete') {
    for (const [key, request] of tracker.requests)
      if (!request.asynchronous) tracker.requests.delete(key);
    return;
  }
  const item = kind === 'item_completed' ? object(data.item) : {};
  const content =
    kind === 'user_message'
      ? data.message
      : item.type === 'UserMessage' || item.type === 'user_message'
        ? item.content
        : record.type === 'response_item' &&
            data.type === 'message' &&
            data.role === 'user'
          ? data.content
          : null;
  for (const value of replyItems(content)) {
    const row = object(value),
      identity = decoded(row.questionItemId);
    if (
      !Array.isArray(identity) ||
      identity.length !== 3 ||
      ![
        'request_user_input_async',
        'functions.request_user_input_async',
      ].includes(String(identity[0])) ||
      typeof identity[1] !== 'string' ||
      !Number.isInteger(identity[2]) ||
      !Object.hasOwn(row, 'answer')
    )
      continue;
    const key = digest(identity[1]),
      request = tracker.requests.get(key);
    if (!request?.asynchronous || at < request.at) continue;
    request.remaining.delete(identity[2] as number);
    if (!request.remaining.size) tracker.requests.delete(key);
  }
  const id =
    typeof data.call_id === 'string'
      ? data.call_id
      : typeof data.id === 'string'
        ? data.id
        : null;
  if (!id || !/^[A-Za-z0-9_-]{1,256}$/.test(id)) return;
  const key = digest(id);
  const output =
    record.type === 'response_item' &&
    ['function_call_output', 'custom_tool_call_output'].includes(
      String(data.type),
    );
  const existing = tracker.requests.get(key);
  if (
    existing &&
    at >= existing.at &&
    (output ||
      ['exec_command_begin', 'patch_apply_begin'].includes(String(kind)))
  ) {
    if (existing.asynchronous) {
      if (output && object(decoded(data.output)).accepted === true)
        existing.accepted = true;
      else if (output) tracker.requests.delete(key);
    } else tracker.requests.delete(key);
    return;
  }
  const call =
    record.type === 'response_item' &&
    ['function_call', 'custom_tool_call'].includes(String(data.type));
  const tool =
    typeof data.name === 'string' ? data.name.replace(/^functions\./, '') : '';
  const asynchronous = call && tool === 'request_user_input_async';
  const synchronous = call && tool === 'request_user_input';
  const eventRequest = [
    'exec_approval_request',
    'apply_patch_approval_request',
    'request_user_input',
    'request_permissions',
  ].includes(String(kind));
  if (!asynchronous && !synchronous && !eventRequest) return;
  if (tracker.requests.size >= 32 || tracker.seen.has(key)) return;
  let count = 1;
  if (asynchronous) {
    const questions = object(decoded(data.arguments)).questions;
    if (!Array.isArray(questions) || !questions.length || questions.length > 32)
      return;
    count = questions.length;
  }
  tracker.seen.add(key);
  if (tracker.seen.size > 8192)
    tracker.seen.delete(tracker.seen.values().next().value!);
  tracker.requests.set(key, {
    at,
    asynchronous,
    accepted: !asynchronous,
    kind:
      String(kind).includes('approval') || kind === 'request_permissions'
        ? 'approval'
        : 'question',
    remaining: new Set(Array.from({ length: count }, (_, i) => i)),
  });
}

/** Publish only the number, kind and time of confirmed unanswered inputs. */
export function pendingInput(tracker: InputTracker): PendingInput | undefined {
  const active = [...tracker.requests.values()].filter(
    (request) => request.accepted,
  );
  if (!active.length) return undefined;
  return {
    count: active.reduce((sum, request) => sum + request.remaining.size, 0),
    kind: active.some((request) => request.kind === 'approval')
      ? 'approval'
      : 'question',
    requestedAt: active.map((request) => request.at).sort()[0]!,
  };
}
