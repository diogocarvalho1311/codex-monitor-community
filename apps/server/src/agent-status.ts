import { constants, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sanitizeText } from '@codex-monitor/codex-reader';
import type { AgentActivity, CodexSession } from '@codex-monitor/shared';

/** Read only reports for known session IDs; bounded IO and cache never retain board paths/text wholesale. */
export class AgentStatusReader {
  private readonly cache = new Map<
    string,
    { at: number; value: Omit<AgentActivity, 'freshness'> | null }
  >();

  /** Use the local board by default; null disables integration without touching any files. */
  constructor(
    private readonly directory: string | null = process.env
      .CODEX_MONITOR_AGENT_STATUS === '0'
      ? null
      : (process.env.CODEX_MONITOR_AGENT_STATUS_DIR ??
        join(homedir(), '.agent-behaviors', 'status')),
  ) {}

  /** Return a detached, time-qualified report; malformed/missing files simply omit the optional feature. */
  read(session: CodexSession, now = Date.now()): AgentActivity | null {
    if (
      !this.directory ||
      !session.historyComplete ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(session.id)
    )
      return null;
    let cached = this.cache.get(session.id);
    if (!cached || now < cached.at || now - cached.at >= 5000) {
      cached = { at: now, value: this.load(session.id, now) };
      this.cache.set(session.id, cached);
      if (this.cache.size > 512)
        this.cache.delete(this.cache.keys().next().value!);
    }
    if (!cached.value) return null;
    const report = structuredClone(cached.value),
      updated = Date.parse(report.updatedAt);
    const boundary = Math.max(
      Date.parse(session.latestTurn?.startedAt ?? '') || 0,
      Date.parse(session.latestTurn?.requestedAt ?? '') || 0,
    );
    const freshness =
      updated < boundary
        ? 'previous-task'
        : now - updated > 300000 ||
            (Date.parse(session.lastActivityAt ?? '') || 0) > updated + 60000 ||
            ((Date.parse(session.latestTurn?.endedAt ?? '') || 0) > updated &&
              report.reportedState !== 'done')
          ? 'stale'
          : 'current';
    return { ...report, freshness };
  }

  /** Never follow file symlinks or read more than 64 KiB; ignore all unrecognized fields. */
  private load(
    id: string,
    now: number,
  ): Omit<AgentActivity, 'freshness'> | null {
    let descriptor: number | undefined;
    try {
      descriptor = openSync(
        join(this.directory!, `${id}.json`),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const info = fstatSync(descriptor);
      if (!info.isFile() || info.size > 65536) return null;
      const bytes = Buffer.alloc(Math.min(65537, info.size + 1));
      const count = readSync(descriptor, bytes, 0, bytes.length, 0);
      if (count > 65536) return null;
      const raw: unknown = JSON.parse(
        bytes.subarray(0, count).toString('utf8'),
      );
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const data = raw as Record<string, unknown>;
      const updated =
        typeof data.updated === 'string' ? Date.parse(data.updated) : NaN;
      if (
        data.session !== id ||
        !['working', 'idle', 'waiting', 'done'].includes(String(data.state)) ||
        !Number.isFinite(updated) ||
        updated > now + 60000
      )
        return null;
      const text = (value: unknown, max: number) =>
        typeof value === 'string' && value.trim()
          ? sanitizeText(value.trim()).slice(0, max)
          : null;
      const list = (value: unknown, max: number, length: number) =>
        Array.isArray(value)
          ? value.slice(0, length).flatMap((item) => {
              const clean = text(item, max);
              return clean ? [clean] : [];
            })
          : [];
      return {
        source: 'agent-status',
        updatedAt: new Date(updated).toISOString(),
        reportedState: data.state as AgentActivity['reportedState'],
        task: text(data.task, 600),
        items: list(data.items, 240, 8),
        itemsLeft:
          Number.isSafeInteger(data.items_left) &&
          Number(data.items_left) >= 0 &&
          Number(data.items_left) <= 10000
            ? Number(data.items_left)
            : null,
        eta: text(data.eta, 80),
        blocker: text(data.blocker, 300),
        notes: list(data.notes, 300, 3).filter((note) => !/^name:/i.test(note)),
      };
    } catch {
      return null;
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }
  }
}
