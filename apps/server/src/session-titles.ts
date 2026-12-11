import { constants, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sanitizeText } from '@codex-monitor/codex-reader';

/** Optional, incremental read-only chat index; no prompts or Codex database are accessed. */
export class SessionTitleReader {
  private offset = 0;
  private identity = '';
  private pending = '';
  private skipping = false;
  private readonly titles = new Map<
    string,
    { title: string; updated: number }
  >();

  /** Trusted configuration only; HTTP requests never provide this path. */
  constructor(
    private readonly path = join(
      process.env.CODEX_HOME ?? join(homedir(), '.codex'),
      'session_index.jsonl',
    ),
  ) {}

  /** Process at most 256 KiB per refresh, keep at most 5,000 sanitized names and tolerate partial lines. */
  refresh(): void {
    let fd: number | undefined;
    try {
      fd = openSync(
        this.path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const info = fstatSync(fd);
      if (!info.isFile()) return;
      const identity = `${info.dev}:${info.ino}`;
      if (identity !== this.identity || info.size < this.offset) {
        this.offset = 0;
        this.pending = '';
        this.skipping = false;
        this.titles.clear();
        this.identity = identity;
      }
      const bytes = Buffer.alloc(
        Math.min(262144, Math.max(0, info.size - this.offset)),
      );
      const count = readSync(fd, bytes, 0, bytes.length, this.offset);
      this.offset += count;
      // Latin1 preserves byte boundaries across reads; decode UTF-8 only after a complete line.
      for (const part of bytes
        .subarray(0, count)
        .toString('latin1')
        .split(/(?<=\n)/)) {
        const complete = part.endsWith('\n');
        if (!this.skipping && this.pending.length + part.length <= 16384)
          this.pending += part;
        else this.skipping = true;
        if (complete) {
          if (!this.skipping)
            this.accept(Buffer.from(this.pending, 'latin1').toString('utf8'));
          this.pending = '';
          this.skipping = false;
        }
      }
    } catch {
      // A missing/unreadable optional index must not hide sessions or retain unavailable names.
      this.titles.clear();
      this.identity = '';
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  /** Exact identity lookup; absence never invents a chat name from a user request. */
  read(id: string): string | undefined {
    return this.titles.get(id)?.title;
  }

  /** Whitelist the upstream metadata shape; records and referenced paths remain untrusted. */
  private accept(line: string): void {
    try {
      const value = JSON.parse(line) as Record<string, unknown>;
      if (
        !value ||
        typeof value !== 'object' ||
        typeof value.id !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(value.id) ||
        typeof value.thread_name !== 'string' ||
        typeof value.updated_at !== 'string'
      )
        return;
      const updated = Date.parse(value.updated_at);
      if (!Number.isFinite(updated) || updated > Date.now() + 60000) return;
      if ((this.titles.get(value.id)?.updated ?? -Infinity) > updated) return;
      const title = sanitizeText(value.thread_name)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160);
      if (!title) {
        this.titles.delete(value.id);
        return;
      }
      this.titles.delete(value.id);
      this.titles.set(value.id, { title, updated });
      if (this.titles.size > 5000)
        this.titles.delete(this.titles.keys().next().value!);
    } catch {
      // Skip malformed complete lines without delaying the remaining index.
    }
  }
}
