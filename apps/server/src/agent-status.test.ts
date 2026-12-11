import assert from 'node:assert/strict';
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { CodexSession } from '@codex-monitor/shared';
import { AgentStatusReader } from './agent-status.js';

const now = Date.parse('2026-11-17T12:00:00Z');
const iso = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const session: CodexSession = {
  id: 'synthetic-session',
  project: null,
  source: 'vscode',
  createdAt: iso(-3600),
  lastActivityAt: iso(0),
  latestTurn: {
    id: 'current-turn',
    prompt: 'Synthetic request',
    requestedAt: iso(-120),
    startedAt: iso(-119),
    endedAt: null,
  },
  status: 'running',
  statusReason: 'explicit-start',
  historyComplete: true,
};
const report = {
  session: session.id,
  state: 'working',
  updated: iso(-10),
  task: 'Synthetic current work',
  items: ['Check synthetic result', 'Review changes'],
  items_left: 2,
  eta: '5–10 min',
  notes: ['Synthetic note'],
};

test('reports are matched by exact ID, sanitized, detached and read without modifying files', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-report-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, `${session.id}.json`),
    privatePath = ['', 'home', 'synthetic-person', 'project'].join('/');
  const text = JSON.stringify({
    ...report,
    task: `Review ${privatePath} password=synthetic-value`,
    items: Array<string>(20).fill('Synthetic item'),
    notes: ['name: /root', 'Synthetic note'],
    cwd: privatePath,
    unknown: 'discarded',
  });
  writeFileSync(path, text);
  const reader = new AgentStatusReader(directory),
    activity = reader.read(session, now)!;
  assert.equal(activity.freshness, 'current');
  assert.equal(activity.items.length, 8);
  assert(activity.task!.includes('[caminho local]'));
  assert(!JSON.stringify(activity).includes(privatePath));
  assert(!JSON.stringify(activity).includes('synthetic-value'));
  assert.deepEqual(activity.notes, ['Synthetic note']);
  assert.equal('cwd' in activity, false);
  activity.items.length = 0;
  assert.equal(reader.read(session, now + 1000)!.items.length, 8);
  assert.equal(readFileSync(path, 'utf8'), text);
  assert.equal(session.status, 'running');
});

test('old reports cannot describe the current task and newer events or age mark reports stale', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-time-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, `${session.id}.json`), JSON.stringify(report));
  const reader = new AgentStatusReader(directory);
  const next = {
    ...session,
    latestTurn: {
      ...session.latestTurn!,
      startedAt: iso(-5),
      requestedAt: iso(-6),
    },
  };
  const previous = reader.read(next, now)!;
  assert.equal(previous.freshness, 'previous-task');
  assert.equal(previous.task, report.task);
  assert.deepEqual(previous.items, report.items);
  assert.equal(previous.eta, report.eta);
  assert.equal(
    reader.read({ ...session, lastActivityAt: iso(60) }, now + 60000)!
      .freshness,
    'stale',
  );
  assert.equal(reader.read(session, now + 301000)!.freshness, 'stale');
  assert.equal(
    reader.read(
      {
        ...session,
        status: 'completed',
        latestTurn: { ...session.latestTurn!, endedAt: iso(-5) },
      },
      now,
    )!.freshness,
    'stale',
  );
});

test('missing, disabled, malformed, oversized, symlinked and mismatched reports are harmless', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-invalid-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, `${session.id}.json`);
  assert.equal(new AgentStatusReader(null).read(session, now), null);
  assert.equal(new AgentStatusReader(directory).read(session, now), null);
  for (const value of [
    '{broken',
    'x'.repeat(65537),
    JSON.stringify({ ...report, session: 'other' }),
    JSON.stringify({ ...report, updated: iso(61) }),
    JSON.stringify({ ...report, state: 'unsupported' }),
  ]) {
    writeFileSync(path, value);
    assert.equal(new AgentStatusReader(directory).read(session, now), null);
  }
  rmSync(path);
  const target = join(directory, 'target.json');
  writeFileSync(target, JSON.stringify(report));
  symlinkSync(target, path);
  assert.equal(new AgentStatusReader(directory).read(session, now), null);
  rmSync(path);
  mkdirSync(path);
  assert.equal(new AgentStatusReader(directory).read(session, now), null);
  assert.equal(
    new AgentStatusReader(directory).read({ ...session, id: '../target' }, now),
    null,
  );
});

test('five-second cache discovers replacement/deletion and rejects reports while session history is incomplete', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-refresh-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const reader = new AgentStatusReader(directory),
    path = join(directory, `${session.id}.json`);
  assert.equal(reader.read(session, now), null);
  writeFileSync(path, JSON.stringify(report));
  assert.equal(reader.read(session, now + 1000), null);
  assert.equal(reader.read(session, now + 5000)!.task, report.task);
  assert.equal(
    reader.read({ ...session, historyComplete: false }, now + 6000),
    null,
  );
  rmSync(path);
  assert.equal(reader.read(session, now + 10000), null);
});
