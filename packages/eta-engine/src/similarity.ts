import type { TaskObservation } from '@codex-monitor/shared';
import { activeSeconds, category, landmarkAt } from './features.js';

/** Comparable, uncensored completed runs surviving this active age. */
export interface ComparableHistory {
  /** Eligible same-model/source runs known at prediction time, including shorter runs. */
  comparableTasks: number;
  /** Remaining active seconds for each distinct historical task. */
  residuals: number[];
  /** Whether the narrow project cohort had enough survivors. */
  sameProject: boolean;
  /** Which observed features had enough support to refine the cohort. */
  refinements: string[];
}

/** Filter comparable executions before subtraction; never clamp an exhausted mean to zero. */
export function comparableHistory(
  task: TaskObservation,
  history: TaskObservation[],
  age: number,
  now: number,
): ComparableHistory {
  let cohort = history.filter(
    (run) =>
      run.id !== task.id &&
      run.reliable &&
      run.outcome === 'completed' &&
      run.endedAt !== null &&
      Date.parse(run.endedAt) <= now &&
      Date.parse(run.lastEventAt) <= now &&
      run.source === task.source &&
      run.model === task.model,
  );
  const refinements: string[] = [];
  const requestCount = task.requestCount ?? 0;
  const sameRequests = cohort.filter(
    (run) => landmarkAt(run, age)?.requestCount === requestCount,
  );
  if (requestCount > 1 || (requestCount === 1 && sameRequests.length >= 8)) {
    // Mandatory matching: a final count or a later message must never stand in for an earlier landmark.
    cohort = sameRequests;
    refinements.push('request-scope');
  }
  const comparableTasks = cohort.length;
  cohort = cohort.filter((run) => activeSeconds(run, 0) > age);
  const narrow = (
    predicate: (run: TaskObservation) => boolean,
    label: string,
  ) => {
    const subset = cohort.filter(predicate);
    if (subset.length >= 8) {
      cohort = subset;
      refinements.push(label);
      return true;
    }
    return false;
  };
  const sameProject =
    task.projectId !== null &&
    narrow((run) => run.projectId === task.projectId, 'project');
  const currentCategory = category(task.operations);
  if (currentCategory !== 'unknown')
    narrow((run) => {
      const point = landmarkAt(run, age);
      return point !== null && category(point.operations) === currentCategory;
    }, 'operations');
  if (task.errors > 0)
    narrow((run) => (landmarkAt(run, age)?.errors ?? 0) > 0, 'errors');
  if (task.plan) {
    const plan = task.plan;
    narrow((run) => {
      const observed = landmarkAt(run, age)?.plan;
      return (
        observed !== null &&
        observed !== undefined &&
        observed.total === plan.total &&
        observed.completed === plan.completed &&
        observed.pending === plan.pending &&
        observed.inProgress === plan.inProgress
      );
    }, 'plan-landmarks');
  }
  return {
    comparableTasks,
    residuals: cohort
      .map((run) => activeSeconds(run, 0) - age)
      .sort((a, b) => a - b),
    sameProject,
    refinements,
  };
}
