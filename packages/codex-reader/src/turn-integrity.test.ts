import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRecord, createState } from './parser.js';

/** Small synthetic replay used to test duplicate and delayed turn evidence. */
function fixture() {
  const state = createState('synthetic-integrity');
  let offset = 0;
  const send = (type: string, payload: object, seconds: number) =>
    applyRecord(
      state,
      {
        type,
        payload,
        timestamp: new Date(
          Date.parse('2026-08-01T00:00:00Z') + seconds * 1000,
        ).toISOString(),
      },
      offset++,
    );
  const event = (
    type: string,
    turn_id: string,
    seconds: number,
    extra: object = {},
  ) => send('event_msg', { type, turn_id, ...extra }, seconds);
  send(
    'session_meta',
    { id: 'synthetic-session', cwd: '/synthetic/project', source: 'vscode' },
    0,
  );
  return { state, send, event };
}

test('duplicate start cannot revive an explicitly completed turn', () => {
  const { state, event } = fixture();
  event('task_started', 'first', 0);
  event('task_complete', 'first', 30);
  event('task_started', 'first', 31);
  assert.equal(state.session.status, 'completed');
  assert(state.session.latestTurn?.endedAt);
});

test('late start from an older turn cannot replace the current task', () => {
  const { state, event } = fixture();
  event('task_started', 'first', 0);
  event('task_complete', 'first', 30);
  event('task_started', 'second', 40);
  event('task_started', 'first', 0);
  assert.equal(state.session.latestTurn?.id, 'second');
  assert.equal(state.tracker.current?.turnId, 'second');
});

test('tagged messages and context from an older turn cannot replace current prompt or project', () => {
  const { state, send, event } = fixture();
  event('task_started', 'first', 0);
  event('task_complete', 'first', 30);
  event('task_started', 'second', 40);
  event('user_message', 'second', 41, { message: 'Synthetic current task' });
  event('user_message', 'first', 42, { message: 'Synthetic old task' });
  send(
    'turn_context',
    { turn_id: 'first', cwd: '/synthetic/older-project' },
    43,
  );
  assert.equal(state.session.latestTurn?.prompt, 'Synthetic current task');
  assert.equal(state.session.project?.name, 'project');
});

test('rounded next start is compared with the explicit prior end, not delayed emission time', () => {
  const { state, event } = fixture();
  event('task_started', 'first', 0);
  event('task_complete', 'first', 30.7, {
    completed_at: '2026-08-01T00:00:30Z',
  });
  event('task_started', 'second', 31, { started_at: '2026-08-01T00:00:30Z' });
  assert.equal(state.session.latestTurn?.id, 'second');
  assert.equal(state.tracker.current?.turnId, 'second');
});

test('a new tagged request before its start preserves its own prompt and project', () => {
  const { state, send, event } = fixture();
  event('task_started', 'first', 0);
  event('task_complete', 'first', 30);
  event('user_message', 'first', 31, { message: 'Synthetic replay' });
  assert.equal(state.session.status, 'completed');
  send(
    'turn_context',
    { turn_id: 'second', cwd: '/synthetic/new-project' },
    39,
  );
  event('user_message', 'second', 40, { message: 'Synthetic next request' });
  event('task_started', 'second', 41);
  assert.equal(state.session.latestTurn?.id, 'second');
  assert.equal(state.session.latestTurn?.prompt, 'Synthetic next request');
  assert.equal(state.session.project?.name, 'new-project');
});

test('a delayed duplicate start cannot supersede statistical tracking of a newer turn', () => {
  const { state, event } = fixture();
  event('task_started', 'first', 0);
  event('task_complete', 'first', 30);
  event('task_started', 'second', 40);
  event('task_started', 'first', 45);
  assert.equal(state.session.latestTurn?.id, 'second');
  assert.equal(state.tracker.current?.turnId, 'second');
});
