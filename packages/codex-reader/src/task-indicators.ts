import type {
  CodexSession,
  OperationCounts,
  OperationKind,
  TaskObservation,
  TaskPlan,
} from '@codex-monitor/shared';
import { digest, object, timestamp } from './record-utils.js';

/** Private bounded state; no prompt, command, tool output or plan text is retained. */
export interface TaskTracker {
  /** Current or most recently ended execution. */
  current: TaskObservation | null;
  /** Deduplication keys for operations and events within the current turn. */
  seen: Set<string>;
  /** Matched pending human input/approval call. */
  pending: string | null;
  /** Hash used only to detect structural/content plan revisions. */
  planSignature: string | null;
}

/** Initialize an independent statistical reducer. */
export function createTaskTracker(): TaskTracker {
  return {
    current: null,
    seen: new Set(),
    pending: null,
    planSignature: null,
  };
}

/** Empty technical counters, with no textual classification dependency. */
export function emptyOperations(): OperationCounts {
  return { command: 0, test: 0, edit: 0, search: 0, tool: 0 };
}

/** Record active age and features available at that instant, capped to 256 landmarks. */
function checkpoint(task: TaskObservation, at: string, force = false): void {
  const activeSeconds = Math.max(
    0,
    (Date.parse(at) - Date.parse(task.startedAt)) / 1000 -
      task.waitSeconds -
      (task.waitingSince
        ? Math.max(0, (Date.parse(at) - Date.parse(task.waitingSince)) / 1000)
        : 0),
  );
  const previous = task.checkpoints.at(-1);
  if (!force && previous && activeSeconds - previous.activeSeconds < 30) return;
  if (previous && activeSeconds === previous.activeSeconds)
    task.checkpoints.pop();
  task.checkpoints.push({
    ...(task.requestCount === undefined
      ? {}
      : { requestCount: task.requestCount }),
    activeSeconds,
    operations: { ...task.operations },
    errors: task.errors,
    plan: task.plan ? { ...task.plan } : null,
  });
  if (task.checkpoints.length > 256)
    task.checkpoints = task.checkpoints.filter(
      (_, i) => i === 0 || i % 2 === 0 || i === task.checkpoints.length - 1,
    );
}

/** Accept only known technical categories; command text is inspected locally then discarded. */
function operation(
  item: Record<string, unknown>,
  toolName: string,
): OperationKind | null {
  const type = String(item.type ?? '').toLowerCase();
  if (
    type === 'commandexecution' ||
    /(?:^|\.)(?:exec_command|write_stdin)$/.test(toolName)
  ) {
    const command =
      typeof item.command === 'string'
        ? item.command
        : Array.isArray(item.command)
          ? item.command
              .filter((part): part is string => typeof part === 'string')
              .join(' ')
          : '';
    return /(?:^|[\s;&|])(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:test|check)(?:[\s:]|$)|(?:^|[\s;&|])(?:pytest|vitest|jest)(?:\s|$)|\bnode\s+[^;\n]*--test\b/.test(
      command,
    )
      ? 'test'
      : 'command';
  }
  if (type === 'filechange' || /(?:^|\.)apply_patch$/.test(toolName))
    return 'edit';
  if (
    type === 'websearch' ||
    /(?:^|\.)(?:search_query|web_search)$/.test(toolName)
  )
    return 'search';
  if (
    [
      'mcptoolcall',
      'dynamictoolcall',
      'collabagenttoolcall',
      'extension',
    ].includes(type) ||
    toolName
  )
    return 'tool';
  return null;
}

/** Count structured statuses and hash scope; equal steps are never treated as equal effort. */
function readPlan(
  value: unknown,
): { plan: TaskPlan; signature: string } | null {
  if (!Array.isArray(value) || !value.length || value.length > 200) return null;
  const plan: TaskPlan = {
    total: value.length,
    completed: 0,
    inProgress: 0,
    pending: 0,
    revision: 0,
  };
  const signatures: string[] = [];
  for (const entry of value) {
    const row = object(entry);
    if (typeof row.step !== 'string' || row.step.length > 2000) return null;
    if (row.status === 'completed') plan.completed++;
    else if (row.status === 'in_progress' || row.status === 'inProgress')
      plan.inProgress++;
    else if (row.status === 'pending') plan.pending++;
    else return null;
    signatures.push(digest(row.step + ':' + String(row.status)));
  }
  return { plan, signature: digest(signatures.join(':')) };
}

/** Reduce observed local records into task-scoped metadata; returns newly closed tasks only. */
export function trackRecord(
  tracker: TaskTracker,
  raw: unknown,
  session: CodexSession,
): TaskObservation | null {
  const record = object(raw),
    data = object(record.payload);
  const at = timestamp(record.timestamp);
  if (record.type === 'turn_context') {
    if (
      typeof data.model === 'string' &&
      /^[a-zA-Z0-9_.-]{1,80}$/.test(data.model)
    ) {
      if (
        tracker.current?.outcome === 'running' &&
        (!data.turn_id || data.turn_id === tracker.current.turnId)
      ) {
        if (
          tracker.current.model !== null &&
          tracker.current.model !== data.model
        )
          tracker.current.reliable = false;
        tracker.current.model = data.model;
      }
    }
  }
  const kind = record.type === 'event_msg' ? String(data.type) : '';
  const turn = typeof data.turn_id === 'string' ? data.turn_id : null;
  if (kind === 'task_started' || kind === 'turn_started') {
    const start = timestamp(data.started_at) ?? at;
    if (!start) return null;
    const old = tracker.current;
    const id = turn ?? session.latestTurn?.id;
    // Completion emission can lag behind its explicit end; use the execution boundary.
    const boundary = old?.endedAt ?? old?.lastEventAt;
    if (
      !id ||
      (old &&
        (old.turnId === id || (boundary !== undefined && start < boundary)))
    )
      return null;
    const closed =
      old?.outcome === 'running'
        ? structuredClone({
            ...old,
            outcome: 'superseded' as const,
            endedAt: start,
            reliable: false,
          })
        : null;
    tracker.current = {
      requestCount: session.latestTurn?.requestCount ?? 0,
      id: digest(`${session.id}:${id}:${start}`),
      turnId: id,
      projectId: session.project?.id ?? null,
      model: null,
      source: session.source,
      startedAt: start,
      endedAt: null,
      lastEventAt: start,
      outcome: 'running',
      reliable: turn !== null,
      eventCount: 1,
      operations: emptyOperations(),
      errors: 0,
      plan: null,
      waitSeconds: 0,
      waitingSince: null,
      checkpoints: [],
    };
    tracker.seen.clear();
    tracker.pending = null;
    tracker.planSignature = null;
    checkpoint(tracker.current, start, true);
    return closed;
  }
  const task = tracker.current;
  if (!task || task.outcome !== 'running' || (turn && turn !== task.turnId))
    return null;
  if (record.type === 'session_meta' || record.type === 'turn_context') {
    if (
      task.projectId !== null &&
      session.project?.id &&
      task.projectId !== session.project.id
    )
      task.reliable = false;
    task.projectId = session.project?.id ?? task.projectId;
    task.source = session.source;
    return null;
  }
  if (
    !['event_msg', 'response_item', 'token_usage_record'].includes(
      String(record.type),
    )
  )
    return null;
  if (!at) {
    task.reliable = false;
    return null;
  }
  const item =
    kind === 'item_completed' || kind === 'item_started'
      ? object(data.item)
      : {};
  const itemId = typeof item.id === 'string' ? item.id : null;
  const callId = typeof data.call_id === 'string' ? data.call_id : null;
  const key = itemId
    ? `${kind}:${digest(itemId)}`
    : callId
      ? `${record.type}:${data.type}:${digest(callId)}`
      : digest(`${record.type}:${kind}:${data.type}:${data.id ?? ''}:${at}`);
  if (tracker.seen.has(key)) return null;
  // Reject reordered events rather than silently manufacturing a plausible chronology.
  if (at < task.lastEventAt) {
    task.reliable = false;
    return null;
  }

  if (tracker.seen.size >= 8192) {
    task.reliable = false;
    return null;
  }
  tracker.seen.add(key);
  task.eventCount++;
  const previousEventAt = task.lastEventAt;
  task.lastEventAt = at;
  // The public reducer already excludes duplicate records, context wrappers and structured answers.
  const requestCount = session.latestTurn?.requestCount ?? 0;
  const requestChanged = requestCount > (task.requestCount ?? 0);
  if (requestChanged) task.requestCount = requestCount;
  if (
    kind === 'task_complete' ||
    kind === 'turn_complete' ||
    kind === 'turn_aborted' ||
    kind === 'shutdown_complete' ||
    kind === 'session_end' ||
    (kind === 'error' && data.will_retry !== true)
  ) {
    if (!turn) task.reliable = false;
    task.endedAt = timestamp(data.completed_at) ?? at;
    task.outcome =
      kind === 'error'
        ? 'error'
        : kind === 'task_complete' || kind === 'turn_complete'
          ? 'completed'
          : 'interrupted';
    if (
      task.waitingSince ||
      Date.parse(task.endedAt) <= Date.parse(task.startedAt) ||
      Date.parse(task.endedAt) < Date.parse(previousEventAt) - 1000
    )
      task.reliable = false;
    // Some payload times have second precision and may be emitted much later.
    // Permit only their 1-second rounding relative to prior evidence, not arbitrary reordering.
    const finalAge = Math.max(
      0,
      (Date.parse(task.endedAt) - Date.parse(task.startedAt)) / 1000 -
        task.waitSeconds,
    );
    task.checkpoints = task.checkpoints.filter(
      (point) => point.activeSeconds <= finalAge,
    );
    // Completion features are never inserted as a pre-completion landmark.
    return structuredClone(task);
  }
  const name = typeof data.name === 'string' ? data.name : '';
  const isCall =
    record.type === 'response_item' &&
    ['function_call', 'custom_tool_call'].includes(String(data.type));
  const isOutput =
    record.type === 'response_item' &&
    ['function_call_output', 'custom_tool_call_output'].includes(
      String(data.type),
    );
  const wait =
    [
      'exec_approval_request',
      'apply_patch_approval_request',
      'request_user_input',
      'request_permissions',
    ].includes(kind) ||
    (isCall && /^(?:functions\.)?request_user_input$/.test(name));
  if (wait) {
    if (!task.waitingSince) task.waitingSince = at;
    tracker.pending = callId ?? (typeof data.id === 'string' ? data.id : null);
    checkpoint(task, at, true);
    return null;
  }
  if (
    (isOutput || ['exec_command_begin', 'patch_apply_begin'].includes(kind)) &&
    tracker.pending &&
    callId === tracker.pending
  ) {
    if (task.waitingSince)
      task.waitSeconds += Math.max(
        0,
        (Date.parse(at) - Date.parse(task.waitingSince)) / 1000,
      );
    task.waitingSince = null;
    tracker.pending = null;
  }
  const group =
    kind === 'item_completed'
      ? operation(item, '')
      : isCall
        ? operation({}, name)
        : null;
  // Item IDs deduplicate persisted summaries. Calls lacking a linked item remain coarse tools.
  if (group) task.operations[group]++;
  if (
    (item.type === 'CommandExecution' &&
      typeof item.exit_code === 'number' &&
      item.exit_code !== 0) ||
    item.status === 'failed' ||
    (kind === 'patch_apply_end' && data.success === false) ||
    (kind === 'error' && data.will_retry === true) ||
    kind === 'stream_error'
  )
    task.errors++;
  let structured = kind === 'plan_update' ? readPlan(data.plan) : null;
  if (isCall && /(?:^|\.)update_plan$/.test(name)) {
    let args: unknown = data.arguments;
    if (typeof args === 'string' && args.length < 65536) {
      try {
        args = JSON.parse(args);
      } catch {
        args = null;
      }
    }
    structured = readPlan(object(args).plan);
  }
  let changed = false;
  if (structured && structured.signature !== tracker.planSignature) {
    task.plan = {
      ...structured.plan,
      revision: (task.plan?.revision ?? 0) + 1,
    };
    tracker.planSignature = structured.signature;
    changed = true;
  }
  checkpoint(task, at, changed || requestChanged);
  return null;
}
