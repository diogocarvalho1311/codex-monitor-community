import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskObservation } from '@codex-monitor/shared';
import { applyRecord, createState } from './parser.js';

/** A deterministic private reducer using only synthetic records and identifiers. */
function fixture() {
  const state = createState('synthetic-file');
  let offset = 0;
  const closed: TaskObservation[] = [];
  const send = (type: string, payload: object, seconds = 0) => {
    const result = applyRecord(
      state,
      {
        timestamp: new Date(
          Date.parse('2026-08-01T00:00:00Z') + seconds * 1000,
        ).toISOString(),
        type,
        payload,
      },
      offset++,
    );
    if (result) closed.push(result);
    return state.tracker.current;
  };
  send('session_meta', {
    id: 'synthetic-session',
    cwd: '/synthetic/project',
    source: 'vscode',
  });
  const event = (type: string, payload: object = {}, seconds = 0) =>
    send('event_msg', { type, turn_id: 'turn-one', ...payload }, seconds);
  return { state, send, event, closed };
}

test('all turns are emitted separately with model and technical indicators, without prompt or command text', () => {
  const { send, event, closed } = fixture();
  event('task_started', {}, 0);
  send('turn_context', { turn_id: 'turn-one', model: 'synthetic-model' }, 1);
  event('user_message', { message: 'Synthetic private prompt text.' }, 2);
  event(
    'item_completed',
    {
      item: {
        type: 'CommandExecution',
        id: 'command-one',
        command: 'pnpm test',
        exit_code: 1,
      },
    },
    10,
  );
  event(
    'item_completed',
    {
      item: {
        type: 'FileChange',
        id: 'edit-one',
        changes: { 'synthetic-file': {} },
      },
    },
    20,
  );
  event('task_complete', {}, 60);
  event('task_started', { turn_id: 'turn-two' }, 70);
  event('task_complete', { turn_id: 'turn-two' }, 90);
  assert.equal(closed.length, 2);
  assert.notEqual(closed[0]!.id, closed[1]!.id);
  assert.equal(closed[0]!.model, 'synthetic-model');
  assert.equal(closed[0]!.operations.test, 1);
  assert.equal(closed[0]!.operations.edit, 1);
  assert.equal(closed[0]!.errors, 1);
  assert(!JSON.stringify(closed).includes('private prompt'));
  assert(!JSON.stringify(closed).includes('pnpm test'));
  assert(!JSON.stringify(closed).includes('synthetic-file'));
});

test('duplicate starts/items/completions do not double-count historical tasks or operations', () => {
  const { event, closed } = fixture();
  event('task_started', {}, 0);
  event('task_started', {}, 0);
  event(
    'item_completed',
    {
      item: {
        type: 'CommandExecution',
        id: 'same-command',
        command: 'echo synthetic',
      },
    },
    10,
  );
  event(
    'item_completed',
    {
      item: {
        type: 'CommandExecution',
        id: 'same-command',
        command: 'echo synthetic',
      },
    },
    10,
  );
  event('task_complete', {}, 60);
  event('task_complete', {}, 60);
  assert.equal(closed.length, 1);
  assert.equal(closed[0]!.operations.command, 1);
  assert.equal(closed[0]!.reliable, true);
});

test('out-of-order evidence within a turn invalidates numerical training, while late older turns are ignored', () => {
  const { state, event, closed } = fixture();
  event('task_started', {}, 0);
  event('agent_message', {}, 30);
  event('agent_message', {}, 10);
  event('task_complete', {}, 60);
  assert.equal(closed[0]!.reliable, false);
  event('task_started', { turn_id: 'turn-two' }, 70);
  event('task_complete', { turn_id: 'turn-one' }, 80);
  assert.equal(state.tracker.current?.turnId, 'turn-two');
  assert.equal(state.tracker.current?.outcome, 'running');
});

test('plan updates retain only counters and revise scope without assuming equal-duration steps', () => {
  const { event, send, state } = fixture();
  event('task_started');
  send(
    'response_item',
    {
      type: 'function_call',
      name: 'update_plan',
      call_id: 'plan-one',
      arguments: JSON.stringify({
        plan: [
          { step: 'Synthetic private description', status: 'in_progress' },
          { step: 'Synthetic second step', status: 'pending' },
        ],
      }),
    },
    10,
  );
  assert.equal(state.tracker.current?.plan?.pending, 1);
  send(
    'response_item',
    {
      type: 'function_call',
      name: 'update_plan',
      call_id: 'plan-two',
      arguments: JSON.stringify({
        plan: [
          { step: 'Synthetic private description', status: 'completed' },
          { step: 'Synthetic second step', status: 'in_progress' },
          { step: 'Expanded scope', status: 'pending' },
        ],
      }),
    },
    20,
  );
  assert.equal(state.tracker.current?.plan?.revision, 2);
  assert.equal(state.tracker.current?.plan?.total, 3);
  assert(
    !JSON.stringify(state.tracker.current).includes('private description'),
  );
});

test('approval waits require matching response IDs and human time is subtracted once', () => {
  const { event, send, closed, state } = fixture();
  event('task_started');
  send(
    'response_item',
    { type: 'function_call', name: 'request_user_input', call_id: 'input-one' },
    30,
  );
  send(
    'response_item',
    { type: 'function_call_output', call_id: 'unrelated' },
    80,
  );
  assert(state.tracker.current?.waitingSince);
  send(
    'response_item',
    { type: 'function_call_output', call_id: 'input-one' },
    130,
  );
  send(
    'response_item',
    { type: 'function_call_output', call_id: 'input-one' },
    130,
  );
  event('task_complete', {}, 200);
  assert.equal(closed[0]!.waitSeconds, 100);
  assert.equal(closed[0]!.waitingSince, null);
  assert.equal(closed[0]!.reliable, true);
});

test('unmatched waits, interruptions and superseded tasks cannot become training completions', () => {
  const { event, send, closed } = fixture();
  event('task_started');
  send(
    'response_item',
    { type: 'function_call', name: 'request_user_input', call_id: 'pending' },
    10,
  );
  event('task_complete', {}, 60);
  assert.equal(closed[0]!.reliable, false);
  event('task_started', { turn_id: 'turn-two' }, 70);
  event('turn_aborted', { turn_id: 'turn-two' }, 80);
  assert.equal(closed[1]!.outcome, 'interrupted');
  event('task_started', { turn_id: 'turn-three' }, 90);
  event('task_started', { turn_id: 'turn-four' }, 100);
  assert.equal(closed[2]!.outcome, 'superseded');
  assert.equal(closed[2]!.reliable, false);
});

test('new turn at the previous completion timestamp is still a separate execution', () => {
  const { event, closed } = fixture();
  event('task_started');
  event('task_complete', {}, 10);
  event('task_started', { turn_id: 'turn-two' }, 10);
  event('task_complete', { turn_id: 'turn-two' }, 20);
  assert.equal(closed.length, 2);
});

test('completion payload time is independent from delayed record emission and second rounding', () => {
  const { event, closed } = fixture();
  event('task_started');
  event('agent_message', {}, 59.8);
  event('task_complete', { completed_at: '2026-08-01T00:00:59Z' }, 61);
  assert.equal(closed[0]!.reliable, true);
  assert.equal(closed[0]!.endedAt, '2026-08-01T00:00:59.000Z');
  const delayed = fixture();
  delayed.event('task_started');
  delayed.event('agent_message', {}, 50);
  delayed.event(
    'task_complete',
    { completed_at: '2026-08-01T00:01:00Z' },
    4000,
  );
  assert.equal(delayed.closed[0]!.reliable, true);
});

test('a delayed duplicate item is ignored before chronology validation', () => {
  const { event, closed } = fixture();
  event('task_started');
  const item = {
    type: 'CommandExecution',
    id: 'synthetic-duplicate',
    command: 'echo synthetic',
  };
  event('item_completed', { item }, 10);
  event('agent_message', {}, 20);
  event('item_completed', { item }, 10);
  event('task_complete', {}, 60);
  assert.equal(closed[0]!.reliable, true);
  assert.equal(closed[0]!.operations.command, 1);
});

test('command argv arrays from real item schemas classify tests without retaining the command', () => {
  const { event, closed } = fixture();
  event('task_started');
  event(
    'item_completed',
    {
      item: {
        type: 'CommandExecution',
        id: 'array-command',
        command: ['/bin/zsh', '-c', 'pnpm test'],
      },
    },
    10,
  );
  event('task_complete', {}, 60);
  assert.equal(closed[0]!.operations.test, 1);
  assert(!JSON.stringify(closed[0]).includes('/bin/zsh'));
});

test('model switches within a task prevent misleading single-model historical matching', () => {
  const { event, send, closed } = fixture();
  event('task_started');
  send('turn_context', { model: 'synthetic-first', turn_id: 'turn-one' }, 1);
  send('turn_context', { model: 'synthetic-second', turn_id: 'turn-one' }, 10);
  event('task_complete', {}, 60);
  assert.equal(closed[0]!.reliable, false);
});

test('additional user requests create immediate numeric scope landmarks without resetting the execution clock', () => {
  const { event, send, state, closed } = fixture();
  event('user_message', { message: 'Synthetic initial request' }, 0);
  // The second persisted schema is the same initial request, not additional work.
  send(
    'response_item',
    {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: 'Synthetic initial request' }],
    },
    0.5,
  );
  assert.equal(state.session.latestTurn!.requestCount, 1);
  event('task_started', {}, 1);
  const originalStart = state.tracker.current!.startedAt;
  const originalId = state.tracker.current!.id;
  assert.equal(state.tracker.current!.requestCount, 1);
  event(
    'user_message',
    { message: '# Context from my IDE setup:\n## Open tabs:\n- synthetic.ts' },
    20,
  );
  event(
    'user_message',
    {
      message:
        '<send_user_message_question_reply>synthetic answer</send_user_message_question_reply>',
    },
    30,
  );
  assert.equal(state.session.latestTurn!.requestCount, 1);
  event('user_message', { message: 'Synthetic additional task' }, 60);
  assert.equal(state.tracker.current!.requestCount, 2);
  assert.equal(state.tracker.current!.startedAt, originalStart);
  assert.equal(state.tracker.current!.id, originalId);
  assert.equal(state.session.status, 'running');
  assert.equal(state.tracker.current!.checkpoints.at(-1)!.requestCount, 2);
  assert.equal(state.tracker.current!.checkpoints.at(-1)!.activeSeconds, 59);
  event('task_complete', {}, 120);
  assert.equal(closed[0]!.requestCount, 2);
  assert(closed[0]!.reliable);
  assert(!JSON.stringify(closed).includes('Synthetic additional task'));
});
