import type {
  OperationCounts,
  TaskCheckpoint,
  TaskObservation,
} from '@codex-monitor/shared';

/** Coarse groups inferred from multiple operation counters, never from isolated prompt words. */
export type TaskCategory =
  'unknown' | 'code-change' | 'testing' | 'research' | 'tool-work' | 'mixed';

/** Classify only observed technical work; this is optional matching evidence. */
export function category(operations: OperationCounts): TaskCategory {
  const { command, test, edit, search, tool } = operations;
  if (edit > 0 && search === 0) return 'code-change';
  if (test > 0 && edit === 0 && search === 0 && command === 0) return 'testing';
  if (search > 0 && edit === 0 && test === 0) return 'research';
  if (command + test + edit + search === 0)
    return tool ? 'tool-work' : 'unknown';
  return 'mixed';
}

/** Active execution seconds; known matched human waits are removed from both clocks. */
export function activeSeconds(task: TaskObservation, now: number): number {
  const end = task.endedAt ? Date.parse(task.endedAt) : now;
  return Math.max(
    0,
    (end - Date.parse(task.startedAt)) / 1000 -
      task.waitSeconds -
      (task.waitingSince
        ? Math.max(0, (end - Date.parse(task.waitingSince)) / 1000)
        : 0),
  );
}

/** Reject missing boundaries and invalid numeric metadata before any arithmetic or persistence. */
export function validObservation(task: TaskObservation): boolean {
  const requestsValid = (count: number | undefined) =>
    count === undefined ||
    (Number.isSafeInteger(count) && count >= 0 && count <= 10000000);
  const counts = (value: OperationCounts) =>
    Object.values(value).every(
      (n) => Number.isSafeInteger(n) && n >= 0 && n <= 10000000,
    ) &&
    ['command', 'test', 'edit', 'search', 'tool'].every((key) => key in value);
  const plan = task.plan;
  const planValid = (p: typeof plan) =>
    p === null ||
    ([p.total, p.completed, p.inProgress, p.pending, p.revision].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
      p.total > 0 &&
      p.total <= 200 &&
      p.completed + p.inProgress + p.pending === p.total);
  if (
    !/^[a-f0-9]{24}$/.test(task.id) ||
    (task.projectId !== null && !/^[a-f0-9]{24}$/.test(task.projectId)) ||
    (task.model !== null && !/^[a-zA-Z0-9_.-]{1,80}$/.test(task.model))
  )
    return false;
  if (
    !Number.isFinite(Date.parse(task.startedAt)) ||
    !Number.isFinite(Date.parse(task.lastEventAt)) ||
    (task.endedAt !== null &&
      (!Number.isFinite(Date.parse(task.endedAt)) ||
        task.endedAt <= task.startedAt))
  )
    return false;
  if (
    !Number.isFinite(task.waitSeconds) ||
    !requestsValid(task.requestCount) ||
    task.waitSeconds < 0 ||
    !counts(task.operations) ||
    !planValid(plan)
  )
    return false;
  if (
    task.waitingSince &&
    (!Number.isFinite(Date.parse(task.waitingSince)) ||
      task.waitingSince < task.startedAt)
  )
    return false;
  if (
    !Number.isSafeInteger(task.eventCount) ||
    task.eventCount < 0 ||
    !Number.isSafeInteger(task.errors) ||
    task.errors < 0 ||
    task.checkpoints.length > 256
  )
    return false;
  let last = -1;
  let lastRequests = 0;
  for (const checkpoint of task.checkpoints) {
    if (
      !Number.isFinite(checkpoint.activeSeconds) ||
      checkpoint.activeSeconds < last ||
      !requestsValid(checkpoint.requestCount) ||
      (checkpoint.requestCount !== undefined &&
        (checkpoint.requestCount < lastRequests ||
          (task.requestCount !== undefined &&
            checkpoint.requestCount > task.requestCount))) ||
      !counts(checkpoint.operations) ||
      !Number.isSafeInteger(checkpoint.errors) ||
      checkpoint.errors < 0 ||
      !planValid(checkpoint.plan)
    )
      return false;
    last = checkpoint.activeSeconds;
    lastRequests = checkpoint.requestCount ?? lastRequests;
  }
  return (
    task.endedAt === null ||
    (activeSeconds(task, 0) > 0 && last <= activeSeconds(task, 0))
  );
}

/** Last landmark known at the same active age; future landmarks are never consulted. */
export function landmarkAt(
  task: TaskObservation,
  age: number,
): TaskCheckpoint | null {
  let low = 0,
    high = task.checkpoints.length - 1,
    found: TaskCheckpoint | null = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2),
      point = task.checkpoints[mid]!;
    if (point.activeSeconds <= age) {
      found = point;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}
