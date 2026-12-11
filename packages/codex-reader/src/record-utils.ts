import { createHash } from 'node:crypto';

/** Derive an identifier without exposing its source text. */
export function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

/** Narrow untrusted JSON without assuming a Codex version. */
export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Normalize ISO dates or epoch seconds/milliseconds to UTC. */
export function timestamp(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && !/^\d{4}-\d\d-\d\dT/.test(value))
    return null;
  const number =
    typeof value === 'number' && value < 1e12 ? value * 1000 : value;
  const date = new Date(number);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
