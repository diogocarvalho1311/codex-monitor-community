import assert from 'node:assert/strict';
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { TestContext } from 'node:test';
import { SessionMonitor, resolveSessionsDirectory } from './index.js';
import type { MonitorOptions } from './index.js';
import { sanitizeText } from './parser.js';

/** Generate entirely synthetic records; no original transcript is used in tests. */
function record(
  type: string,
  payload: object,
  at = new Date().toISOString(),
): string {
  return JSON.stringify({ timestamp: at, type, payload }) + '\n';
}

/** Synthetic lifecycle event in the current persisted wire format. */
function event(type: string, payload: object = {}, at?: string): string {
  return record('event_msg', { type, ...payload }, at);
}

/** Metadata uses a fictional non-personal project path. */
function metadata(
  id = 'synthetic-session',
  cwd: string | null = '/synthetic/projects/demo',
): string {
  return record('session_meta', { id, cwd, source: 'vscode' });
}

/** Each test owns a temporary store, automatically removed after stopping reads. */
async function fixture(
  context: TestContext,
  content = '',
  options: MonitorOptions = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'codex-monitor-test-'));
  const path = join(directory, 'rollout-synthetic.jsonl');
  if (content) await writeFile(path, content);
  const monitor = new SessionMonitor({
    sessionsDir: directory,
    watch: false,
    pollIntervalMs: 60000,
    ...options,
  });
  context.after(async () => {
    await monitor.stop();
    await rm(directory, { recursive: true, force: true });
  });
  await monitor.start();
  return { monitor, directory, path };
}

/** Wait for native/polling delivery without forcing manual reconciliation. */
async function eventually(check: () => boolean): Promise<void> {
  const limit = Date.now() + 5000;
  while (!check()) {
    assert.ok(Date.now() < limit, 'Automatic monitoring did not converge');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('valid VS Code session: metadata, prompt, start and read-only original', async (context) => {
  const content =
    metadata() +
    event('task_started', { turn_id: 'turn-1' }) +
    event('user_message', {
      message: 'Synthetic task: validate a small module.',
    });
  const { monitor, path } = await fixture(context, content);
  const session = monitor.snapshot().sessions[0]!;
  assert.equal(session.id, 'synthetic-session');
  assert.equal(session.status, 'running');
  assert.equal(session.project?.name, 'demo');
  assert.equal(session.project?.directory, '…/demo');
  assert.equal(
    session.latestTurn?.prompt,
    'Synthetic task: validate a small module.',
  );
  assert.equal(await readFile(path, 'utf8'), content);
  const read = monitor.snapshot().health.bytesRead;
  await monitor.refresh();
  assert.equal(
    monitor.snapshot().health.bytesRead,
    read,
    'Unchanged files must not be reread',
  );
});

test('partially written JSONL and UTF-8 are buffered until newline without duplicates', async (context) => {
  const start = event('task_started', { turn_id: 'turn-partial' });
  const user = Buffer.from(
    event('user_message', { message: 'Synthetic café task.' }),
  );
  const split = user.indexOf(Buffer.from('é')) + 1;
  const { monitor, path } = await fixture(context, metadata());
  await appendFile(path, start.slice(0, -2));
  await monitor.refresh();
  assert.equal(monitor.snapshot().sessions[0]!.status, 'idle');
  await appendFile(path, start.slice(-2));
  await appendFile(path, user.subarray(0, split));
  await monitor.refresh();
  assert.equal(monitor.snapshot().sessions[0]!.latestTurn?.prompt, null);
  await appendFile(path, user.subarray(split));
  await monitor.refresh();
  assert.equal(
    monitor.snapshot().sessions[0]!.latestTurn?.prompt,
    'Synthetic café task.',
  );
  const count = monitor.detail('synthetic-session')!.events.length;
  await monitor.refresh();
  assert.equal(monitor.detail('synthetic-session')!.events.length, count);
});

test('malformed complete records are skipped and reported without hiding valid records', async (context) => {
  const { monitor } = await fixture(
    context,
    metadata() +
      '{broken json}\n' +
      event('task_complete', { turn_id: 'turn-1' }),
  );
  assert.equal(monitor.snapshot().health.invalidLines, 1);
  assert.equal(monitor.snapshot().health.state, 'degraded');
  assert.equal(monitor.snapshot().sessions[0]!.status, 'completed');
});

test('a missing project stays unidentified; a filename is never treated as cwd', async (context) => {
  const { monitor } = await fixture(context, metadata('no-project', null));
  assert.equal(monitor.snapshot().sessions[0]!.project, null);
  assert.equal(monitor.snapshot().sessions[0]!.status, 'idle');
});

test('a corrupt record after completion cannot leave a falsely confirmed terminal state', async (context) => {
  const { monitor, path } = await fixture(
    context,
    metadata() + event('task_complete', { turn_id: 'turn-1' }),
  );
  await appendFile(path, '{unreadable record}\n');
  await monitor.refresh();
  assert.equal(monitor.snapshot().sessions[0]!.status, 'unknown');
  assert.equal(
    monitor.snapshot().sessions[0]!.statusReason,
    'unreadable-record',
  );
});

test('multiple sessions preserve stable identity and distinguish same-name projects', async (context) => {
  const { monitor, directory } = await fixture(
    context,
    metadata('session-one', '/synthetic/one/demo'),
  );
  await writeFile(
    join(directory, 'second.jsonl'),
    metadata('session-two', '/synthetic/two/demo'),
  );
  await monitor.refresh();
  const sessions = monitor.snapshot().sessions;
  assert.equal(sessions.length, 2);
  assert.notEqual(sessions[0]!.project!.id, sessions[1]!.project!.id);
  assert.equal(sessions[0]!.project!.name, sessions[1]!.project!.name);
});

test('old starts become unknown; silence is neither completion nor approval', async (context) => {
  const old = new Date(Date.now() - 600000).toISOString();
  const { monitor } = await fixture(
    context,
    metadata() + event('task_started', { turn_id: 'old-turn' }, old),
  );
  assert.equal(monitor.snapshot().sessions[0]!.status, 'unknown');
  assert.equal(
    monitor.snapshot().sessions[0]!.statusReason,
    'stale-execution-evidence',
  );
});

test('explicit completion persists and freezes the latest task end timestamp', async (context) => {
  const { monitor } = await fixture(
    context,
    metadata() +
      event('task_started', { turn_id: 'turn-1' }) +
      event('task_complete', { turn_id: 'turn-1', completed_at: Date.now() }),
  );
  assert.equal(monitor.snapshot().sessions[0]!.status, 'completed');
  assert.ok(monitor.snapshot().sessions[0]!.latestTurn?.endedAt);
});

test('explicit task error is error; a failing tool and retryable stream error are not', async (context) => {
  const { monitor, path } = await fixture(
    context,
    metadata() +
      event('task_started', { turn_id: 'turn-1' }) +
      event('item_completed', {
        item: { type: 'CommandExecution', exit_code: 1 },
      }) +
      event('stream_error', { message: 'Synthetic transient failure.' }),
  );
  assert.equal(monitor.snapshot().sessions[0]!.status, 'running');
  assert.equal(
    monitor.detail('synthetic-session')!.events.at(-1)?.kind,
    'tool-error',
  );
  await appendFile(
    path,
    event('error', { message: 'Synthetic task failure.' }),
  );
  await monitor.refresh();
  assert.equal(monitor.snapshot().sessions[0]!.status, 'error');
  assert.ok(
    !JSON.stringify(monitor.snapshot()).includes('Synthetic task failure.'),
  );
});

test('explicit input request, matching response and a new task cause conservative transitions', async (context) => {
  const { monitor, path } = await fixture(
    context,
    metadata() +
      event('task_started', { turn_id: 'turn-1' }) +
      record('response_item', {
        type: 'function_call',
        name: 'request_user_input',
        call_id: 'input-1',
      }),
  );
  assert.equal(monitor.snapshot().sessions[0]!.status, 'waiting');
  await appendFile(
    path,
    record('response_item', {
      type: 'function_call_output',
      call_id: 'other-call',
    }),
  );
  await monitor.refresh();
  assert.equal(monitor.snapshot().sessions[0]!.status, 'waiting');
  await appendFile(
    path,
    record('response_item', {
      type: 'function_call_output',
      call_id: 'input-1',
    }),
  );
  await monitor.refresh();
  assert.equal(monitor.snapshot().sessions[0]!.status, 'running');
  await appendFile(
    path,
    event('task_complete', { turn_id: 'turn-1' }) +
      event('task_started', { turn_id: 'turn-2' }) +
      event('task_complete', { turn_id: 'turn-1' }),
  );
  await monitor.refresh();
  assert.equal(monitor.snapshot().sessions[0]!.status, 'running');
});

test('new sessions and appended events arrive automatically with native watch and reconciliation', async (context) => {
  const { monitor, directory } = await fixture(context, '', {
    watch: true,
    pollIntervalMs: 30,
    reconcileIntervalMs: 60,
  });
  const nested = join(directory, 'synthetic-date');
  await mkdir(nested);
  const path = join(nested, 'new.jsonl');
  await writeFile(path, metadata('new-session'));
  await eventually(() =>
    monitor.snapshot().sessions.some((s) => s.id === 'new-session'),
  );
  await appendFile(path, event('task_started', { turn_id: 'new-turn' }));
  await eventually(() => monitor.snapshot().sessions[0]?.status === 'running');
});

test(
  'stopping during initial discovery permits the host process to exit',
  { timeout: 10000 },
  async (context) => {
    const { directory } = await fixture(context);
    const script = `
    import { SessionMonitor } from ${JSON.stringify(new URL('./index.ts', import.meta.url).href)};
    const monitor = new SessionMonitor({ sessionsDir: ${JSON.stringify(directory)} });
    const starting = monitor.start();
    await monitor.stop();
    await starting;
    if (monitor.snapshot().health.state !== 'stopped') throw new Error('Not stopped');
    console.log('stopped');
  `;
    const result = await promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', script],
      { timeout: 5000 },
    );
    assert.equal(result.stdout.trim(), 'stopped');
  },
);

test('restarting reconstructs the same IDs and evidence without disk cache', async (context) => {
  const { monitor, directory } = await fixture(
    context,
    metadata() +
      event('task_started', { turn_id: 'restart-turn' }) +
      event('task_complete', { turn_id: 'restart-turn' }),
  );
  const before = monitor.detail('synthetic-session');
  await monitor.stop();
  const restarted = new SessionMonitor({
    sessionsDir: directory,
    watch: false,
  });
  context.after(() => restarted.stop());
  await restarted.start();
  assert.deepEqual(restarted.detail('synthetic-session'), before);
});

test('large files catch up within byte budgets; appends read only the added bytes', async (context) => {
  const noise = record('unknown_record', { synthetic: 'x'.repeat(4000) });
  const content =
    metadata() +
    noise.repeat(512) +
    event('task_complete', { turn_id: 'large-turn' });
  const { monitor, path } = await fixture(context, content, {
    maxBytesPerPass: 32768,
  });
  assert.equal(monitor.snapshot().sessions[0]!.statusReason, 'reading-history');
  await eventually(
    () => monitor.snapshot().sessions[0]?.historyComplete === true,
  );
  assert.equal(monitor.snapshot().sessions[0]!.status, 'completed');
  const bytes = monitor.snapshot().health.bytesRead;
  const extra = event('task_started', { turn_id: 'large-next' });
  await appendFile(path, extra);
  await monitor.refresh();
  assert.equal(
    monitor.snapshot().health.bytesRead - bytes,
    Buffer.byteLength(extra),
  );
});

test('oversized lines are bounded, reported and do not hide the following task event', async (context) => {
  const { monitor } = await fixture(
    context,
    metadata() +
      record('unknown', { data: 'x'.repeat(5000) }) +
      event('task_complete', { turn_id: 'bounded-turn' }),
    { maxLineBytes: 1024 },
  );
  assert.equal(monitor.snapshot().health.oversizedLines, 1);
  assert.equal(monitor.snapshot().sessions[0]!.status, 'completed');
});

test('truncation resets offsets without duplicate events; vanished files disappear', async (context) => {
  const { monitor, path } = await fixture(
    context,
    metadata() + event('task_started', { turn_id: 'turn-1' }),
  );
  await writeFile(path, metadata('replaced-session'));
  await monitor.refresh();
  assert.equal(monitor.snapshot().sessions[0]!.id, 'replaced-session');
  assert.equal(monitor.detail('replaced-session')!.events.length, 0);
  await rm(path);
  await monitor.refresh();
  assert.equal(monitor.snapshot().sessions.length, 0);
});

test('symlinks outside the authorized root are ignored', async (context) => {
  const { monitor, directory } = await fixture(context, metadata());
  const outside = await mkdtemp(join(tmpdir(), 'codex-monitor-outside-'));
  context.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'outside.jsonl'), metadata('must-not-read'));
  await symlink(join(outside, 'outside.jsonl'), join(directory, 'link.jsonl'));
  await symlink(
    outside,
    join(directory, 'linked-directory'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await monitor.refresh();
  assert.equal(monitor.snapshot().sessions.length, 1);
});

test('missing directories report unavailability and recover after creation', async (context) => {
  const { directory } = await fixture(context);
  const nested = join(directory, 'not-created');
  const monitor = new SessionMonitor({
    sessionsDir: nested,
    watch: false,
    pollIntervalMs: 30,
  });
  context.after(() => monitor.stop());
  await monitor.start();
  assert.equal(monitor.snapshot().health.state, 'unavailable');
  await mkdir(nested);
  await writeFile(join(nested, 'new.jsonl'), metadata('recovered'));
  await eventually(() => monitor.snapshot().sessions[0]?.id === 'recovered');
});

test('both persisted UserMessage variants work and context scaffolding is excluded', async (context) => {
  const { monitor } = await fixture(
    context,
    metadata() +
      event('task_started', { turn_id: 'turn-1' }) +
      record('response_item', {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: '<environment_context>synthetic context</environment_context>',
          },
        ],
      }) +
      event('item_completed', {
        item: {
          type: 'UserMessage',
          content: [
            {
              type: 'text',
              text: '<environment_context>synthetic context</environment_context>',
            },
            { type: 'text', text: 'Synthetic item prompt.' },
          ],
        },
      }),
  );
  assert.equal(
    monitor.snapshot().sessions[0]!.latestTurn?.prompt,
    'Synthetic item prompt.',
  );
});

test('text is bounded and common private paths and assignments are redacted', () => {
  const privatePath = ['', 'home', 'synthetic-person', 'project'].join('/');
  assert.equal(
    sanitizeText(`Open ${privatePath} password=synthetic-value`),
    'Open [caminho local] password=[omitido]',
  );
  assert.equal(sanitizeText('x'.repeat(3000)).length, 2000);
  // Directory discovery returns a native absolute path, including on Windows.
  const codexHome = join(tmpdir(), 'synthetic-codex');
  assert.equal(
    resolveSessionsDirectory({ codexHome }),
    join(codexHome, 'sessions'),
  );
});

test('metadata prefixes expose every known session before a large historical file finishes, within the same byte budget', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-prefix-test-'));
  const large =
    metadata('synthetic-large') +
    record('synthetic_padding', { text: 'x'.repeat(200000) });
  const small =
    metadata('synthetic-small') +
    event('task_started', { turn_id: 'small-turn' });
  await writeFile(join(directory, 'a-large.jsonl'), large);
  await writeFile(join(directory, 'z-small.jsonl'), small);
  const monitor = new SessionMonitor({
    sessionsDir: directory,
    watch: false,
    maxBytesPerPass: 65536,
    pollIntervalMs: 60000,
  });
  context.after(async () => {
    await monitor.stop();
    await rm(directory, { recursive: true, force: true });
  });
  let early = false;
  monitor.subscribe(() => {
    const snapshot = monitor.snapshot();
    if (snapshot.health.lastScanAt !== null || snapshot.sessions.length !== 2)
      return;
    assert.equal(
      snapshot.sessions.find((s) => s.id === 'synthetic-large')!
        .historyComplete,
      false,
    );
    assert.equal(
      snapshot.sessions.find((s) => s.id === 'synthetic-small')!.status,
      'running',
    );
    assert(snapshot.health.bytesRead <= 65536 + Buffer.byteLength(small));
    early = true;
  });
  await monitor.start();
  assert(early);
  assert.equal(await readFile(join(directory, 'a-large.jsonl'), 'utf8'), large);
});
